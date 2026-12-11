import { createHash } from "node:crypto";
import { closeSync, openSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  atomicManifest,
  collectLivePilot,
  localDirectory,
  readRegular,
} from "./collect-raw.mjs";
import { CollectionError } from "./tourapi-client.mjs";

const DAY_MS = 86_400_000;
const interval = 1250;
const workspaceAllowance = 40;
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const fields = {
  searchStay2: [
    "title",
    "addr1",
    "addr2",
    "lDongRegnCd",
    "lDongSignguCd",
    "lclsSystm3",
    "mapx",
    "mapy",
  ],
  detailCommon2: [
    "title",
    "overview",
    "addr1",
    "addr2",
    "lDongRegnCd",
    "lDongSignguCd",
    "lclsSystm3",
    "mapx",
    "mapy",
  ],
  detailIntro2: [
    "checkintime",
    "checkouttime",
    "parkinglodging",
    "subfacility",
  ],
  detailInfo2: [
    "roomcode",
    "roomtitle",
    "roommaxcount",
    "roomintro",
    "roomsize2",
  ],
  detailImage2: ["serialnum", "cpyrhtDivCd"],
};

function readBudget(file, root) {
  try {
    const { checkpointSha256, ...state } = JSON.parse(readRegular(file));
    if (
      state.version !== 1 ||
      checkpointSha256 !== hash(JSON.stringify(state)) ||
      !Array.isArray(state.attempts) ||
      state.attempts.length > workspaceAllowance ||
      !state.attempts.every(
        (x, i) => Number.isSafeInteger(x) && x >= (state.attempts[i - 1] ?? 0),
      ) ||
      !Number.isSafeInteger(state.blockedUntil) ||
      state.blockedUntil < 0
    )
      throw new CollectionError("live-budget-invalid");
    return state;
  } catch (error) {
    if (
      error.code === "ENOENT" &&
      readdirSync(root).every((name) => name === "workspace.lock")
    ) {
      const state = { version: 1, attempts: [], blockedUntil: 0 };
      atomicManifest(file, state);
      return state;
    }
    throw new CollectionError("live-budget-invalid");
  }
}

function project(job, result) {
  const names = [
    "contentid",
    "contenttypeid",
    "modifiedtime",
    ...fields[job.endpoint],
  ];
  const items = result.items.map((item) =>
    Object.fromEntries(
      names.flatMap((name) => {
        const value = item[name];
        return typeof value === "string" || typeof value === "number"
          ? [[name, value]]
          : [];
      }),
    ),
  );
  const upstreamSha256 = hash(result.bytes);
  return {
    total: result.total,
    rows: result.rows,
    omissions: result.omissions,
    upstreamSha256,
    bytes: Buffer.from(
      JSON.stringify({
        format: "korservice2-field-projection-v1",
        page: job.page,
        total: result.total,
        scannedCount: result.rows.length + result.omissions.length,
        omissions: result.omissions,
        items,
      }) + "\n",
    ),
  };
}

// Shared by every live Raw run in this workspace, irrespective of run ID. No provider reset assumption.
export async function collectLive({
  directory,
  runId,
  client,
  invocationLimit,
  now = Date.now,
  sleep = delay,
}) {
  if (
    typeof runId !== "string" ||
    !/^[a-z0-9][a-z0-9-]{0,39}$/.test(runId) ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(runId) ||
    typeof client !== "function" ||
    !Number.isInteger(invocationLimit) ||
    invocationLimit < 1 ||
    invocationLimit > 20
  )
    throw new CollectionError("invalid-live-pilot-spec");
  return withLiveQuota({ directory, now, sleep }, (root, reserve, guard) =>
    collectLivePilot({
      directory: join(root, runId),
      client: async (job, size) =>
        project(job, await guard(() => client(job, size))),
      invocationLimit,
      dailyLimit: workspaceAllowance,
      minIntervalMs: interval,
      beforeAttempt: reserve,
      now,
      sleep,
    }),
  );
}

// Also used by bounded read-only contract checks so they share the same allowance.
export async function withLiveQuota(
  { directory, now = Date.now, sleep = delay },
  action,
) {
  const root = localDirectory(directory);
  const lock = join(root, "workspace.lock");
  let descriptor;
  try {
    descriptor = openSync(lock, "wx", 0o600);
  } catch (error) {
    if (error.code === "EEXIST")
      throw new CollectionError("live-workspace-locked");
    throw error;
  }
  try {
    const budgetFile = join(root, "budget.json");
    const budget = readBudget(budgetFile, root);
    const reserve = async () => {
      const last = budget.attempts.at(-1);
      let timestamp = now();
      if (last !== undefined && timestamp < last)
        throw new CollectionError("clock-moved-backwards", { retryAt: last });
      if (timestamp < budget.blockedUntil)
        throw new CollectionError("waiting-for-provider", {
          retryAt: budget.blockedUntil,
        });
      // Timers can resolve just before the integer clock reaches a deadline.
      if (last !== undefined) {
        for (let tries = 0; timestamp - last < interval && tries < 3; tries++) {
          await sleep(interval - (timestamp - last));
          timestamp = now();
        }
      }
      if (last !== undefined && timestamp - last < interval)
        throw new CollectionError("live-interval-not-elapsed", {
          retryAt: last + interval,
        });
      budget.attempts = budget.attempts.filter(
        (time) => time > timestamp - DAY_MS,
      );
      if (budget.attempts.length >= workspaceAllowance)
        throw new CollectionError("live-workspace-budget", {
          retryAt: budget.attempts[0] + DAY_MS,
        });
      budget.attempts.push(timestamp);
      atomicManifest(budgetFile, budget);
    };
    const guard = async (request) => {
      try {
        return await request();
      } catch (error) {
        if (
          error instanceof CollectionError &&
          (error.code === "provider-quota" || error.retryAt !== null)
        ) {
          budget.blockedUntil = Math.max(
            now() + interval,
            error.retryAt ?? now() + DAY_MS,
          );
          atomicManifest(budgetFile, budget);
          throw new CollectionError(error.code, {
            retryAt: budget.blockedUntil,
          });
        }
        throw error;
      }
    };
    return await action(root, reserve, guard);
  } finally {
    closeSync(descriptor);
    unlinkSync(lock);
  }
}
