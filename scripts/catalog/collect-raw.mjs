import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  CollectionError,
  contractVersion,
  detailEndpoints,
  provider,
  sourceUrl,
} from "./tourapi-client.mjs";

const digest = (value) => createHash("sha256").update(value).digest("hex");
const iso = (unix) => new Date(unix).toISOString();
const day = (unix) => iso(unix).slice(0, 10);
const nextDay = (unix) => Date.parse(day(unix)) + 86400000;
const MAX_RETRIES = 2;

function failUnless(ok, code) {
  if (!ok) throw new CollectionError(code);
}

export function localDirectory(root) {
  try {
    mkdirSync(root, { mode: 0o700 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  failUnless(
    lstatSync(root).isDirectory() && realpathSync(root) === root,
    "unsafe-directory",
  );
  return root;
}

export function readRegular(path) {
  const metadata = lstatSync(path);
  failUnless(metadata.isFile() && metadata.nlink === 1, "unsafe-artifact");
  return readFileSync(path);
}

export function atomicManifest(path, snapshot) {
  const pending = path + "." + randomUUID() + ".tmp";
  writeFileSync(
    pending,
    JSON.stringify(
      {
        checkpointSha256: digest(JSON.stringify(snapshot)),
        ...snapshot,
      },
      null,
      2,
    ) + "\n",
    { flag: "wx", mode: 0o600, flush: true },
  );
  renameSync(pending, path);
}

function sameStream(page, job) {
  return (
    page.endpoint === job.endpoint && page.contentId === (job.contentId ?? null)
  );
}

function nextPage(pages, endpoint, pageSize, scope, limit = Infinity) {
  const job = { endpoint, ...scope };
  const committed = pages.filter((p) => sameStream(p, job));
  if (
    committed.length &&
    (committed.length >= limit ||
      committed.at(-1).page * pageSize >= committed[0].total)
  )
    return null;
  return { ...job, page: committed.length + 1 };
}

export function nextJob(pages, { region, pageSize, searchPages, detailPages }) {
  const search = nextPage(
    pages,
    "searchStay2",
    pageSize,
    { region },
    searchPages,
  );
  if (search) return search;
  const accommodationIds = pages
    .filter((p) => p.endpoint === "searchStay2")
    .flatMap((p) => p.rows.map((row) => row.contentId));
  for (const contentId of accommodationIds)
    for (const endpoint of detailEndpoints) {
      const job = nextPage(
        pages,
        endpoint,
        pageSize,
        { contentId },
        detailPages,
      );
      if (job) return job;
    }
  return null;
}

function recordPage(state, job, result, raw, now) {
  const stream = state.pages.filter((page) => sameStream(page, job));
  failUnless(
    !stream.length || stream[0].total === result.total,
    "page-total-changed",
  );
  const known = new Set(
    stream.flatMap((page) => page.rows.map((row) => row.rowId)),
  );
  for (const row of result.rows) {
    failUnless(!known.has(row.rowId), "duplicate-row");
    known.add(row.rowId);
  }
  const sha256 = digest(result.bytes);
  const file = join(raw, sha256 + ".json");
  try {
    writeFileSync(file, result.bytes, { flag: "wx", mode: 0o600, flush: true });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    failUnless(digest(readRegular(file)) === sha256, "raw-digest-mismatch");
  }
  state.pages.push({
    endpoint: job.endpoint,
    page: job.page,
    contentId: job.contentId ?? null,
    total: result.total,
    count: result.rows.length,
    collectedAt: iso(now()),
    source: sourceUrl(job, state.spec.pageSize),
    raw: "raw/" + sha256 + ".json",
    sha256,
    rows: result.rows,
    ...(state.classification !== "synthetic" && {
      scannedCount: result.rows.length + result.omissions.length,
      omissions: result.omissions,
      upstreamSha256: result.upstreamSha256,
    }),
  });
  state.summary.pages++;
  state.summary.rows += result.rows.length;
  state.summary.mediaExcluded += result.rows.filter(
    (row) => row.excludedFromMedia,
  ).length;
  if (!result.rows.length) state.summary.emptyPages++;
  if (state.classification !== "synthetic") {
    state.summary.missingRoomIds += result.omissions.length;
    if (!result.rows.length && result.omissions.length)
      state.summary.emptyPages--;
    const pageLimit =
      job.endpoint === "searchStay2"
        ? state.spec.searchPages
        : state.spec.detailPages;
    if (job.page === pageLimit && job.page * state.spec.pageSize < result.total)
      state.summary.truncatedStreams++;
  }
}

function loadState(manifest, raw, spec, now, classification) {
  let text;
  try {
    text = readRegular(manifest);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return {
      version: 1,
      provider,
      contractVersion,
      classification,
      ...(classification !== "synthetic" && { publishable: false }),
      spec,
      status: "in-progress",
      startedAt: iso(now()),
      lastError: null,
      quota: { day: day(now()), used: 0, lastAttempt: null, notBefore: null },
      summary: {
        attempts: 0,
        pages: 0,
        rows: 0,
        mediaExcluded: 0,
        emptyPages: 0,
        ...(classification !== "synthetic" && {
          missingRoomIds: 0,
          truncatedStreams: 0,
        }),
      },
      pages: [],
    };
  }
  const saved = verifyCheckpoint(text, spec, classification);
  for (const page of saved.pages) readCommittedPage(raw, page);
  return saved;
}

export function verifySyntheticCheckpoint(text, spec) {
  return verifyCheckpoint(text, spec, "synthetic");
}

function verifyCheckpoint(text, spec, classification) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new CollectionError("checkpoint-invalid");
  }
  const { checkpointSha256, ...saved } = parsed ?? {};
  failUnless(
    checkpointSha256 === digest(JSON.stringify(saved)) &&
      saved.version === 1 &&
      saved.classification === classification &&
      (classification === "synthetic" || saved.publishable === false) &&
      saved.provider === provider &&
      saved.contractVersion === contractVersion &&
      Array.isArray(saved.pages) &&
      (spec === undefined ||
        JSON.stringify(saved.spec) === JSON.stringify(spec)),
    "checkpoint-invalid-or-scope-changed",
  );
  return saved;
}

export function readCommittedPage(raw, page) {
  failUnless(
    typeof page?.sha256 === "string" &&
      /^[a-f0-9]{64}$/.test(page.sha256) &&
      page.raw === "raw/" + page.sha256 + ".json",
    "checkpoint-invalid",
  );
  try {
    const bytes = readRegular(join(raw, page.sha256 + ".json"));
    failUnless(digest(bytes) === page.sha256, "raw-digest-mismatch");
    return bytes;
  } catch (error) {
    if (error.code === "ENOENT") throw new CollectionError("raw-missing");
    throw error;
  }
}

export async function collectSynthetic(options) {
  return collectRaw(options);
}

export async function collectLivePilot(options) {
  return collectRaw(options, "live-pilot", {
    searchPages: 1,
    detailPages: 2,
    projectionVersion: 1,
  });
}

// A live caller must also hold the workspace-wide budget and lock in catalog-live.mjs.
async function collectRaw(
  {
    directory,
    client,
    region = "11",
    pageSize = 2,
    dailyLimit = 100,
    minIntervalMs = 50,
    invocationLimit = 100,
    beforeAttempt,
    now = Date.now,
    sleep = delay,
  },
  classification = "synthetic",
  limits = {},
) {
  failUnless(
    typeof client === "function" &&
      typeof region === "string" &&
      /^\d{2}$/.test(region) &&
      [pageSize, dailyLimit, invocationLimit, minIntervalMs].every(
        Number.isSafeInteger,
      ) &&
      pageSize > 0 &&
      pageSize <= 20 &&
      dailyLimit > 0 &&
      dailyLimit <= 1000 &&
      invocationLimit > 0 &&
      invocationLimit <= 1000 &&
      minIntervalMs >= 0 &&
      minIntervalMs <= 2000,
    "invalid-run-spec",
  );
  const root = localDirectory(resolve(directory));
  const lockPath = join(root, "run.lock");
  let lock;
  try {
    lock = openSync(lockPath, "wx", 0o600);
  } catch (error) {
    if (error.code === "EEXIST") throw new CollectionError("run-locked");
    throw error;
  }
  try {
    const raw = localDirectory(join(root, "raw"));
    const manifest = join(root, "manifest.json");
    const state = loadState(
      manifest,
      raw,
      { region, pageSize, dailyLimit, minIntervalMs, ...limits },
      now,
      classification,
    );
    const save = () => atomicManifest(manifest, state);
    let invocationAttempts = 0;
    function pauseOrFail(code, job, status, retryAt = null) {
      state.lastError = {
        code,
        endpoint: job.endpoint,
        page: job.page,
        contentId: job.contentId ?? null,
        at: iso(now()),
        retryAfter: retryAt === null ? null : iso(retryAt),
      };
      state.status = status;
      save();
      return state;
    }
    let job;
    while ((job = nextJob(state.pages, state.spec))) {
      let done = false;
      for (let attempt = 0; !done; attempt++) {
        const last = state.quota.lastAttempt;
        if (last !== null && now() < last)
          return pauseOrFail("clock-moved-backwards", job, "paused", last);
        if (state.quota.notBefore !== null && now() < state.quota.notBefore)
          return pauseOrFail(
            "waiting-for-provider",
            job,
            "paused",
            state.quota.notBefore,
          );
        if (invocationAttempts >= invocationLimit)
          return pauseOrFail("invocation-budget", job, "paused");
        if (last !== null && now() - last < minIntervalMs)
          await sleep(minIntervalMs - (now() - last));
        const timestamp = now();
        if (last !== null && timestamp < last)
          return pauseOrFail("clock-moved-backwards", job, "paused", last);
        if (day(timestamp) !== state.quota.day) {
          state.quota.day = day(timestamp);
          state.quota.used = 0;
        }
        if (state.quota.used >= dailyLimit)
          return pauseOrFail("daily-budget", job, "paused", nextDay(timestamp));
        try {
          await beforeAttempt?.();
        } catch (error) {
          if (error instanceof CollectionError && error.retryAt !== null)
            return pauseOrFail(error.code, job, "paused", error.retryAt);
          throw error;
        }
        state.quota.notBefore = null;
        state.quota.lastAttempt = now();
        state.quota.used++;
        state.summary.attempts++;
        invocationAttempts++;
        state.status = "in-progress";
        state.lastError = null;
        save(); // Charge attempts even if the process stops before getting a response.
        try {
          const result = await client(job, pageSize);
          recordPage(state, job, result, raw, now);
          save(); // Commit page only after bytes are safely written; an orphan blob is not a checkpoint.
          done = true;
        } catch (error) {
          if (!(error instanceof CollectionError)) throw error;
          if (error.code === "provider-quota" || error.retryAt !== null) {
            state.quota.notBefore = Math.max(
              now() + minIntervalMs,
              error.retryAt ??
                (classification === "synthetic"
                  ? nextDay(now())
                  : now() + 86400000),
            );
            return pauseOrFail(
              error.code,
              job,
              "paused",
              state.quota.notBefore,
            );
          }
          if (!error.retryable || attempt >= MAX_RETRIES)
            return pauseOrFail(error.code, job, "failed");
          await sleep(250 * 2 ** attempt);
        }
      }
    }
    if (state.status !== "complete") {
      state.status = "complete";
      state.completedAt = iso(now());
      state.lastError = null;
      save();
    }
    return state;
  } finally {
    closeSync(lock);
    unlinkSync(lockPath);
  }
}
