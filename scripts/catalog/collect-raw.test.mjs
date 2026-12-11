import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { collectSynthetic } from "./collect-raw.mjs";
import {
  fixtureEnvelope,
  fixtureTransport,
  mockModifiedTime,
} from "./raw-fixture.mjs";
import {
  createTourApiClient,
  parsePage,
  sourceUrl,
} from "./tourapi-client.mjs";
import { probeTourApi } from "./probe-tourapi.mjs";

const credential = "fixture+/decoded=";
const search = { endpoint: "searchStay2", page: 1, region: "11" };
const row = (contentid) => ({
  contentid,
  contenttypeid: "32",
  modifiedtime: mockModifiedTime,
});

function setup(t, transport = fixtureTransport, options = {}) {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "catalog-raw-"));
  t.after(() => rmSync(directory, { recursive: true }));
  let time = Date.parse("2026-12-09T00:00:00Z");
  const sleeps = [],
    requests = [];
  const now = () => time;
  const client = createTourApiClient({
    transport: (url, init) => {
      requests.push([
        url.pathname.split("/").at(-1),
        url.searchParams.get("pageNo"),
        url.searchParams.get("contentId"),
        time,
      ]);
      return transport(url, init);
    },
    serviceKey: credential,
    now,
  });
  const manifest = join(directory, "manifest.json");
  return {
    directory,
    manifest,
    sleeps,
    requests,
    now,
    advance: (ms) => {
      time += ms;
    },
    run: (overrides = {}) =>
      collectSynthetic({
        directory,
        client,
        now,
        sleep: (ms) => {
          sleeps.push(ms);
          time += ms;
        },
        ...options,
        ...overrides,
      }),
  };
}

test("candidate endpoints are fixed, encode credentials once and do not follow redirects", async () => {
  const client = createTourApiClient({
    serviceKey: credential,
    transport: (url, init) => {
      assert.equal(url.origin, "https://apis.data.go.kr");
      assert.equal(url.searchParams.get("serviceKey"), credential);
      assert.match(url.search, /serviceKey=fixture%2B%2Fdecoded%3D$/);
      assert.equal(init.redirect, "manual");
      assert.ok(init.signal instanceof AbortSignal);
      if (url.pathname.endsWith("/detailInfo2")) {
        assert.equal(url.searchParams.get("contentTypeId"), "32");
        assert.equal(url.searchParams.get("contentId"), "9000001");
      }
      return fixtureTransport(url);
    },
  });
  const page = await client(search, 2);
  assert.equal(page.total, 3);
  assert.equal(page.source, sourceUrl(search, 2));
  assert.doesNotMatch(page.source, /serviceKey|fixture|decoded/iu);
  assert.equal(
    (
      await client(
        { endpoint: "detailInfo2", page: 1, contentId: "9000001" },
        2,
      )
    ).total,
    3,
  );
  await assert.rejects(
    () => client({ ...search, endpoint: "https://other.example/" }, 2),
    /request-contract/,
  );
  assert.throws(
    () => createTourApiClient({ serviceKey: "", transport: fixtureTransport }),
    /credentials/,
  );
});

test("parses observed 0000 responses whose short pages report returned count", () => {
  const reply = (rows, page, total, reported = rows.length, code = "0000") => {
    const payload = fixtureEnvelope(rows, page, reported, total);
    payload.response.header.resultCode = code;
    return JSON.stringify(payload);
  };
  assert.equal(
    parsePage(reply([row("111")], 2, 3), { ...search, page: 2 }, 2).rows.length,
    1,
  );
  assert.equal(parsePage(reply([], 1, 0), search, 2).rows.length, 0);
  assert.throws(
    () => parsePage(reply([row("111")], 1, 3), search, 2),
    /response-contract/,
  );
  assert.throws(
    () => parsePage(reply([row("111")], 1, 3, 2), search, 2),
    /page-incomplete/,
  );
  assert.throws(
    () => parsePage(reply([], 2, 0), { ...search, page: 2 }, 2),
    /page-incomplete/,
  );
  assert.throws(
    () => parsePage(reply([], 1, 0, 0, "9999"), search, 2),
    /provider-rejected/,
  );
});

test("bounded probe reports counts only and makes at most six sequential requests", async () => {
  const calls = [],
    sleeps = [];
  const client = createTourApiClient({
    serviceKey: credential,
    transport: async (url) => {
      calls.push([
        url.pathname.split("/").at(-1),
        url.searchParams.get("contentId"),
      ]);
      const reply = await fixtureTransport(url).json();
      const body = reply.response.body;
      reply.response.header.resultCode = "0000";
      const rows = body.items?.item ?? [];
      body.numOfRows = rows.length;
      if (calls.length === 2)
        rows[0].firstimage = "https://example.test/private-fixture";
      return Response.json(reply);
    },
  });
  const summary = await probeTourApi({
    client,
    sleep: (ms) => {
      sleeps.push(ms);
    },
  });
  assert.equal(summary.classification, "authenticated-sample");
  assert.equal(summary.publishable, false);
  assert.equal(summary.requestCount, 6);
  assert.equal(summary.sampledStays, 3);
  assert.equal(summary.detailSample, "first-with-image-hint");
  assert.equal(
    calls.slice(2).every(([, id]) => id === "9000003"),
    true,
  );
  assert.deepEqual(sleeps, Array(5).fill(1250));
  assert.doesNotMatch(
    JSON.stringify(summary),
    /900000[1-3]|private-fixture|https:|serviceKey/,
  );
});

test("bounded probe stops at an upstream failure without retrying", async () => {
  let requests = 0;
  const client = createTourApiClient({
    serviceKey: credential,
    transport: () => {
      requests++;
      return new Response(null, { status: 429 });
    },
  });
  await assert.rejects(() => probeTourApi({ client }), /provider-quota/);
  assert.equal(requests, 1);
});

test("probe rejects a missing room identity without inventing a key and still checks image metadata", async () => {
  const client = createTourApiClient({
    serviceKey: credential,
    transport: async (url) => {
      const reply = await fixtureTransport(url).json();
      if (url.pathname.endsWith("/detailInfo2"))
        reply.response.body.items.item[0].roomcode = "";
      return Response.json(reply);
    },
  });
  const report = await probeTourApi({
    client,
    detailIndex: 1,
    sleep: () => {},
  });
  assert.equal(report.status, "partial");
  assert.equal(report.requestCount, 6);
  assert.deepEqual(report.pages[4], {
    endpoint: "detailInfo2",
    page: 1,
    reason: "room-identity-missing",
  });
  assert.equal(report.pages[5].presentFields.serialnum, 2);
});

test("demo resumes next uncommitted page and records SHA-256, source, timestamps, exclusions and completeness", async (t) => {
  const state = setup(t);
  const paused = await state.run({ invocationLimit: 1 });
  assert.equal(paused.status, "paused");
  assert.equal(paused.lastError.code, "invocation-budget");
  const complete = await state.run();
  assert.equal(complete.status, "complete");
  assert.equal(complete.classification, "synthetic");
  assert.equal(complete.pages[0].sha256, paused.pages[0].sha256);
  assert.equal(complete.pages[0].collectedAt, "2026-12-09T00:00:00.000Z");
  assert.equal(complete.pages[0].rows[0].sourceModifiedTime, mockModifiedTime);
  assert.deepEqual(complete.summary, {
    attempts: 16,
    pages: 16,
    rows: 14,
    mediaExcluded: 2,
    emptyPages: 5,
  });
  assert.equal(
    new Set(state.requests.map((call) => call.slice(0, 3).join(":"))).size,
    16,
  );
  assert.equal(state.requests[1][1], "2");
  assert.ok(
    state.requests.every(
      (call, i) => i === 0 || call[3] - state.requests[i - 1][3] >= 50,
    ),
  );
  const persisted = readFileSync(state.manifest, "utf8");
  assert.doesNotMatch(persisted, /servicekey|fixture%2B|fixture\+|decoded/iu);
  assert.equal((await state.run()).summary.attempts, 16);
  assert.equal(readFileSync(state.manifest, "utf8"), persisted);
});

for (const [scenario, change, failure] of [
  [
    "missing page rows",
    (page) => {
      page.items.item = [];
    },
    "page-incomplete",
  ],
  [
    "wrong page number",
    (page) => {
      page.pageNo = 1;
    },
    "response-contract",
  ],
  [
    "changing total",
    (page) => {
      page.totalCount = 4;
      page.items.item.push(row("9000004"));
    },
    "page-total-changed",
  ],
  [
    "duplicated accommodation across pages",
    (page) => {
      page.items.item[0] = row("9000001");
    },
    "duplicate-row",
  ],
]) {
  test(`stops on ${scenario} without accepting the page`, async (t) => {
    const state = setup(t, async (url) => {
      const fixture = await fixtureTransport(url).json();
      if (
        url.pathname.endsWith("/searchStay2") &&
        url.searchParams.get("pageNo") === "2"
      )
        change(fixture.response.body);
      return Response.json(fixture);
    });
    const result = await state.run();
    assert.equal(result.status, "failed");
    assert.equal(result.lastError.code, failure);
    assert.equal(result.pages.length, 1);
    assert.equal(result.summary.attempts, 2);
  });
}

test("daily budget persists across invocations; only the next UTC fixture day resets it", async (t) => {
  const state = setup(t, fixtureTransport, { dailyLimit: 1 });
  const first = await state.run();
  assert.equal(first.lastError.code, "daily-budget");
  assert.equal(first.lastError.retryAfter, "2026-12-10T00:00:00.000Z");
  assert.equal((await state.run()).quota.used, 1);
  assert.equal(state.requests.length, 1);
  state.advance(86_400_000);
  const resumed = await state.run();
  assert.equal(resumed.summary.pages, 2);
  assert.equal(resumed.quota.used, 1);
  assert.equal(state.requests[1][1], "2");
});

test("HTTP Retry-After pauses without retrying or calling after restart before the deadline", async (t) => {
  let attempts = 0;
  const state = setup(t, (url) =>
    attempts++ === 0
      ? new Response("do not persist body", {
          status: 429,
          headers: { "Retry-After": "30" },
        })
      : fixtureTransport(url),
  );
  const first = await state.run();
  assert.equal(first.lastError.code, "provider-quota");
  assert.equal(first.quota.notBefore, state.now() + 30_000);
  assert.equal((await state.run()).lastError.code, "waiting-for-provider");
  assert.equal(attempts, 1);
  state.advance(30_000);
  assert.equal((await state.run()).status, "complete");
  assert.doesNotMatch(readFileSync(state.manifest, "utf8"), /do not persist/);
});

test("transient failures retry only twice with exponential backoff and charge all attempts", async (t) => {
  const state = setup(
    t,
    () => new Response("not a safe error log", { status: 503 }),
  );
  const result = await state.run();
  assert.equal(result.lastError.code, "http-transient");
  assert.equal(result.status, "failed");
  assert.deepEqual(state.sleeps, [250, 500]);
  assert.equal(result.quota.used, 3);
  assert.equal(result.pages.length, 0);
  assert.doesNotMatch(readFileSync(state.manifest, "utf8"), /safe error log/);
});

test("classifies provider errors, redirects, schema drift, mismatched content and credential echoes safely", async () => {
  const asyncClient = (response) =>
    createTourApiClient({ transport: () => response, serviceKey: credential });
  const gateway = (code) =>
    new Response(
      `<OpenAPI_ServiceResponse><cmmMsgHeader><returnReasonCode>${code}</returnReasonCode></cmmMsgHeader></OpenAPI_ServiceResponse>`,
    );
  await assert.rejects(
    () => asyncClient(gateway("30"))(search, 2),
    /provider-auth/,
  );
  await assert.rejects(
    () =>
      asyncClient(
        Response.json({ response: { header: { resultCode: "22" } } }),
      )(search, 2),
    /provider-quota/,
  );
  await assert.rejects(
    () => asyncClient(Response.redirect("https://example.invalid/"))(search, 2),
    /http-rejected/,
  );
  await assert.rejects(
    () => asyncClient(Response.json({ changed: true }))(search, 2),
    /response-contract/,
  );
  await assert.rejects(
    () => asyncClient(Response.json({ reflected: credential }))(search, 2),
    /credential-in-response/,
  );
  await assert.rejects(
    () =>
      asyncClient(Response.json(fixtureEnvelope([row("111")], 1, 2)))(
        { endpoint: "detailCommon2", contentId: "222", page: 1 },
        2,
      ),
    /content-mismatch/,
  );
});

test("request time and response size are bounded, and transport details never escape", async () => {
  const timed = createTourApiClient({
    transport: async (_, { signal }) => {
      await delay(100, null, { signal });
      throw new Error("unexpected");
    },
    serviceKey: credential,
    timeoutMs: 10,
  });
  await assert.rejects(() => timed(search, 2), { message: "timeout" });
  const large = createTourApiClient({
    transport: () => new Response("x".repeat(1024 * 1024 + 1)),
    serviceKey: credential,
  });
  await assert.rejects(() => large(search, 2), {
    message: "response-too-large",
  });
  const thrown = createTourApiClient({
    transport: (url) => {
      throw new Error("secret request " + url);
    },
    serviceKey: credential,
  });
  await assert.rejects(() => thrown(search, 2), { message: "transport" });
});

test("resuming rejects changed scope, changed raw payload, altered checkpoint and a second writer", async (t) => {
  const state = setup(t);
  const partial = await state.run({ invocationLimit: 1 });
  await assert.rejects(() => state.run({ region: "26" }), /scope-changed/);
  await assert.rejects(() => state.run({ dailyLimit: 1 }), /scope-changed/);
  const lock = join(state.directory, "run.lock");
  writeFileSync(lock, "occupied", { flag: "wx" });
  await assert.rejects(() => state.run(), /run-locked/);
  rmSync(lock);
  const manifest = readFileSync(state.manifest, "utf8");
  writeFileSync(state.manifest, manifest.replace('"paused"', '"complete"'));
  await assert.rejects(() => state.run(), /checkpoint-invalid/);
  writeFileSync(state.manifest, manifest);
  writeFileSync(join(state.directory, partial.pages[0].raw), "{}");
  await assert.rejects(() => state.run(), /raw-digest-mismatch/);
  assert.equal(state.requests.length, 1);
});

test("the CLI keeps live collection disabled even when a key appears in the environment", () => {
  const cli = fileURLToPath(new URL("./collect.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [cli, "live"], {
    encoding: "utf8",
    env: { ...process.env, TOURAPI_SERVICE_KEY: credential },
  });
  assert.equal(result.status, 1);
  assert.equal(result.stderr.trim(), "live-disabled-pending-401");
  assert.equal(result.stdout, "");
});
