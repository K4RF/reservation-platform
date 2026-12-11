import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { collectLive, withLiveQuota } from "./catalog-live.mjs";
import {
  readCommittedPage,
  verifySyntheticCheckpoint,
} from "./collect-raw.mjs";
import { fixtureTransport } from "./raw-fixture.mjs";
import { createTourApiClient } from "./tourapi-client.mjs";

function fixture(t, transport) {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "catalog-live-"));
  t.after(() => rmSync(directory, { recursive: true }));
  let time = Date.UTC(2026, 11, 12);
  const client = createTourApiClient({
    serviceKey: "synthetic-live-test-key",
    skipMissingRoomIds: true,
    transport,
    now: () => time,
  });
  return {
    directory,
    advance: (ms) => {
      time += ms;
    },
    run: (runId = "core", invocationLimit = 20) =>
      collectLive({
        directory,
        runId,
        client,
        invocationLimit,
        now: () => time,
        sleep: (ms) => {
          time += ms;
        },
      }),
  };
}

test("bounded live pilot preserves checkpoint and skips only unidentified room rows", async (t) => {
  let calls = 0;
  const live = fixture(t, async (url) => {
    calls++;
    const payload = await fixtureTransport(url).json();
    const rows = payload.response.body.items?.item ?? [];
    for (const row of rows) {
      row.tel = "not-projected";
      row.firstimage = "https://example.test/not-projected.png";
    }
    if (
      url.pathname.endsWith("/detailInfo2") &&
      url.searchParams.get("pageNo") === "1" &&
      rows.length
    )
      rows[0].roomcode = "";
    return Response.json(payload);
  });
  const paused = await live.run("core", 3);
  assert.equal(paused.status, "paused");
  assert.equal(paused.pages.length, 3);
  const completed = await live.run();
  assert.equal(completed.status, "complete");
  assert.equal(completed.publishable, false);
  assert.equal(completed.summary.missingRoomIds, 1);
  assert.equal(completed.summary.truncatedStreams, 1);
  assert.deepEqual(completed.pages.slice(0, 3), paused.pages);
  const room = completed.pages.find((page) => page.endpoint === "detailInfo2");
  const projected = readCommittedPage(
    join(live.directory, "core", "raw"),
    room,
  );
  assert.deepEqual(room.omissions, [
    { position: 1, reason: "room-identity-missing" },
  ]);
  assert.deepEqual(
    JSON.parse(projected).items.map((row) => row.roomcode),
    ["120"],
  );
  assert.equal(room.scannedCount, 2);
  for (const page of completed.pages)
    assert.doesNotMatch(
      readCommittedPage(join(live.directory, "core", "raw"), page).toString(),
      /synthetic-live-test-key|not-projected/,
    );
  const saved = readFileSync(join(live.directory, "core", "manifest.json"));
  assert.throws(() => verifySyntheticCheckpoint(saved), /checkpoint-invalid/);
  await live.run();
  assert.equal(calls, completed.summary.attempts);
  writeFileSync(join(live.directory, "core", room.raw), "tampered");
  await assert.rejects(() => live.run(), /raw-digest-mismatch/);
  assert.equal(calls, completed.summary.attempts);
});

test("provider throttling blocks other live run IDs before another request", async (t) => {
  let calls = 0;
  const live = fixture(t, (url) =>
    ++calls === 1
      ? new Response(null, { status: 429, headers: { "Retry-After": "30" } })
      : fixtureTransport(url),
  );
  assert.equal((await live.run("first")).lastError.code, "provider-quota");
  const other = await live.run("second", 1);
  assert.equal(other.lastError.code, "waiting-for-provider");
  assert.equal(other.summary.attempts, 0);
  assert.equal(calls, 1);
  live.advance(30000);
  assert.equal((await live.run("second", 1)).status, "paused");
  assert.equal(calls, 2);
});

test("shared limiter completes an early timer without reserving before the deadline", async (t) => {
  const { directory } = fixture(t, fixtureTransport);
  let now = 10_000;
  const waits = [];
  await withLiveQuota(
    {
      directory,
      now: () => now,
      sleep: (ms) => {
        waits.push(ms);
        now += ms - Number(waits.length === 1);
      },
    },
    async (_root, reserve) => {
      await reserve();
      await reserve();
    },
  );
  assert.deepEqual(waits, [1250, 1]);
  assert.deepEqual(
    JSON.parse(readFileSync(join(directory, "budget.json"))).attempts,
    [10_000, 11_250],
  );
});

test("live runs share a rolling workspace limit and a corrupted ledger fails closed", async (t) => {
  let calls = 0;
  const live = fixture(t, (url) => {
    calls++;
    return fixtureTransport(url);
  });
  for (let i = 0; i < 40; i++)
    assert.equal((await live.run(`limited-${i}`, 1)).summary.attempts, 1);
  const paused = await live.run("extra", 1);
  assert.equal(paused.lastError.code, "live-workspace-budget");
  assert.equal(paused.summary.attempts, 0);
  assert.equal(calls, 40);
  live.advance(86_400_000);
  assert.equal((await live.run("extra", 1)).summary.attempts, 1);
  assert.equal(calls, 41);
  writeFileSync(join(live.directory, "budget.json"), "{}");
  await assert.rejects(() => live.run("not-reset"), /live-budget-invalid/);
  assert.equal(calls, 41);
});
