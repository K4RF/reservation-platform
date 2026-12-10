import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { seal } from "../integration/backup-evidence.mjs";
import { parseInventory, stage } from "../media/relocate.mjs";
import { buildCleanupPlan, catalogDigest } from "./cleanup-plan.mjs";

const liveKey = "11111111-1111-4111-8111-111111111111.png";
const orphanKey = "22222222-2222-4222-8222-222222222222.png";
const pendingKey = "33333333-3333-4333-8333-333333333333.png";
const jsonl = (rows) => rows.map((row) => JSON.stringify(row)).join("\n");
const entry = (kind, id) => ({ kind, id });
const development = (kind, id) => ({
  ...entry(kind, id),
  classification: "development",
  evidence: "fixture-review-1",
});
const accommodation = (id) => ({
  kind: "accommodation",
  id,
  status: "ACTIVE",
  amenities: 1,
  bookingPolicies: 1,
  cancellationPolicies: 1,
  cancellationFeeRules: 2,
});

function fixture(t, schema = 4) {
  const root = mkdtempSync(join(tmpdir(), "catalog-plan-"));
  t.after(() => rmSync(root, { recursive: true }));
  const source = join(root, "source"),
    restored = join(root, "restored");
  mkdirSync(source);
  mkdirSync(restored);
  writeFileSync(join(source, liveKey), "live");
  writeFileSync(join(source, orphanKey), "orphan");
  const mediaInventory = jsonl([
    { kind: "inventory", version: 1, database: "fixture", live: 1, pending: 1 },
    { kind: "live", key: liveKey, bytes: 4, fingerprint: "a".repeat(64) },
    { kind: "pending", key: pendingKey, fingerprint: "b".repeat(64) },
  ]);
  const mediaPath = join(root, "media.json");
  stage(parseInventory(mediaInventory), source, restored, mediaPath);
  const media = readFileSync(mediaPath, "utf8");
  const rows = [
    {
      kind: "inventory",
      version: 1,
      database: "fixture",
      accommodations: 3,
      rooms: 1,
      reservations: 1,
      media: 1,
      unassignedClaims: 0,
      unmatchedOutbox: 0,
      unmatchedLedger: 0,
    },
    accommodation("1"),
    accommodation("2"),
    accommodation("9007199254740993"),
    {
      kind: "room",
      id: "10",
      accommodationId: "1",
      status: "ACTIVE",
      amenities: 1,
      inventories: 3,
      dailyPrices: 2,
    },
    {
      kind: "reservation",
      id: "20",
      roomId: "10",
      nights: 2,
      cancellationFeeSnapshots: 1,
      creationClaims: 1,
      outbox: 3,
      ledger: 3,
    },
    {
      kind: "media",
      id: "30",
      accommodationId: null,
      roomId: "10",
      key: liveKey,
    },
  ];
  const checkpoint = { schema };
  const backup = {
    ...seal("SQL bytes", media, "2026-12-09T00:00:00.000Z", checkpoint),
    checkpoint,
  };
  const review = {
    version: 1,
    environment: "synthetic",
    database: "fixture",
    owner: "team-1",
    sourceRef: "source-db-1",
    restoreRef: "restore-db-2",
    backupId: "snapshot-1",
    restoredSqlSha256: backup.sqlSha256,
    checkpointSha256: backup.checkpointSha256,
    provenance: [
      development("accommodation", "1"),
      development("room", "10"),
      development("accommodation", "9007199254740993"),
    ],
    targets: [
      entry("accommodation", "1"),
      entry("room", "10"),
      entry("accommodation", "2"),
      entry("accommodation", "9007199254740993"),
    ],
  };
  const run = ({
    catalog = jsonl(rows),
    approval = {},
    pair = backup,
    mediaText = media,
  } = {}) =>
    buildCleanupPlan(
      { ...review, catalogSha256: catalogDigest(jsonl(rows)), ...approval },
      pair,
      mediaText,
      catalog,
      mediaInventory,
      restored,
    );
  const catalog = jsonl(rows);
  const cliInputs = [
    join(root, "review.json"),
    join(root, "backup.json"),
    mediaPath,
    join(root, "catalog.jsonl"),
    join(root, "db-media.jsonl"),
    restored,
  ];
  writeFileSync(
    cliInputs[0],
    JSON.stringify({ ...review, catalogSha256: catalogDigest(catalog) }),
  );
  writeFileSync(cliInputs[1], JSON.stringify(backup));
  writeFileSync(cliInputs[3], catalog);
  writeFileSync(cliInputs[4], mediaInventory);
  return { run, rows, review, restored, source, cliInputs };
}

test("CLI requires explicit offline confirmation and emits a local dry-run without altering inputs", (t) => {
  const { run, cliInputs } = fixture(t);
  const command = fileURLToPath(new URL("./cleanup-plan.mjs", import.meta.url));
  const exec = (flag) =>
    spawnSync(process.execPath, [command, flag, ...cliInputs], {
      encoding: "utf8",
    });
  const before = cliInputs
    .slice(0, 5)
    .map((file) => readFileSync(file, "utf8"));
  const rejected = exec("--confirm=production");
  assert.equal(rejected.status, 1);
  assert.equal(rejected.stdout, "");
  const accepted = exec("--confirm=offline-restore");
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.deepEqual(JSON.parse(accepted.stdout), run());
  assert.deepEqual(
    cliInputs.slice(0, 5).map((file) => readFileSync(file, "utf8")),
    before,
  );
});

test("accepts sealed V5 and V6 restores but still rejects unknown backup schemas", (t) => {
  for (const schema of [5, 6]) {
    const { run } = fixture(t, schema);
    assert.equal(run().targets.length, 4);
  }
  const { run } = fixture(t, 7);
  assert.throws(() => run(), /Audit inputs do not match/);
});

test("keeps reservation descendants and exact BIGINT ID; only an explicit reviewed mock is a candidate", (t) => {
  const { run, restored, source } = fixture(t);
  const plan = run();
  const [accommodation, room, unknown, eligible] = plan.targets;
  assert.deepEqual(accommodation.reasons, ["reservation-history"]);
  assert.deepEqual(accommodation.references, {
    accommodationId: "1",
    roomIds: ["10"],
    reservationIds: ["20"],
    mediaIds: ["30"],
  });
  assert.deepEqual(accommodation.counts, {
    accommodations: 1,
    rooms: 1,
    bookingPolicies: 1,
    cancellationPolicies: 1,
    cancellationFeeRules: 2,
    accommodationAmenities: 1,
    roomAmenities: 1,
    inventories: 3,
    dailyPrices: 2,
    reservations: 1,
    nights: 2,
    cancellationFeeSnapshots: 1,
    creationClaims: 1,
    outbox: 3,
    ledger: 3,
    mediaRows: 1,
    pairedLiveFiles: 1,
    overlappingCleanupIntents: 0,
  });
  assert.equal(room.decision, "preserve");
  assert.equal(unknown.classification, "unknown");
  assert.equal(unknown.decision, "preserve");
  assert.equal(eligible.id, "9007199254740993");
  assert.equal(eligible.decision, "review-deactivate");
  assert.equal(plan.capturedAt, "2026-12-09T00:00:00.000Z");
  assert.equal(plan.media.absentPendingFiles, 1);
  assert.deepEqual(plan.media.sourceOrphans, [
    {
      key: orphanKey,
      decision: "review-isolate",
      reason: "no-live-or-pending-reference-at-backup",
    },
  ]);
  assert.equal(readFileSync(join(restored, liveKey), "utf8"), "live");
  assert.equal(readFileSync(join(source, orphanKey), "utf8"), "orphan");
});

test("holds for mixed child provenance or unresolved no-FK event references", (t) => {
  const { run, rows, review } = fixture(t);
  assert.ok(
    run({
      approval: {
        provenance: review.provenance.filter((r) => r.kind !== "room"),
      },
    }).targets[0].reasons.includes("descendant-provenance-not-development"),
  );
  rows[0].unmatchedLedger = 1;
  const plan = run();
  assert.equal(plan.conflicts.unmatchedLedger, 1);
  assert.deepEqual(plan.targets.at(-1).reasons, [
    "unresolved-global-references-or-files",
  ]);
});

test("keeps verified-real and test fixtures even when explicitly targeted", (t) => {
  const { run, review } = fixture(t);
  const plan = run({
    approval: {
      provenance: [
        {
          ...development("accommodation", "2"),
          classification: "test-fixture",
        },
        {
          ...development("accommodation", "9007199254740993"),
          classification: "verified-real",
        },
      ],
    },
  });
  assert.deepEqual(
    plan.targets.slice(2).map((row) => row.reasons[0]),
    ["provenance-test-fixture", "provenance-verified-real"],
  );
  assert.equal(plan.classifications["verified-real"].accommodations, 1);
});

test("rejects malformed scope, duplicates, stale provenance and incorrect backup pairing", (t) => {
  const { run, review } = fixture(t);
  assert.throws(
    () => run({ approval: { environment: "production" } }),
    /restore scope/,
  );
  assert.throws(
    () => run({ approval: { restoreRef: review.sourceRef } }),
    /restore scope/,
  );
  assert.throws(
    () => run({ approval: { database: "other" } }),
    /database differs/,
  );
  assert.throws(
    () => run({ approval: { restoredSqlSha256: "0".repeat(64) } }),
    /backup/,
  );
  assert.throws(
    () => run({ approval: { catalogSha256: "0".repeat(64) } }),
    /backup/,
  );
  assert.throws(
    () => run({ approval: { targets: [entry("room", 10)] } }),
    /explicit/,
  );
  assert.throws(
    () =>
      run({
        approval: { targets: [entry("room", "10"), entry("room", "10")] },
      }),
    /Duplicate/,
  );
  assert.throws(
    () => run({ approval: { provenance: [development("room", "999")] } }),
    /missing row/,
  );
  assert.deepEqual(
    run({ approval: { targets: [entry("room", "999")] } }).targets[0].reasons,
    ["target-not-found"],
  );
});

test("rejects counts, missing owners, changed restored Media and inconsistent catalog keys", (t) => {
  const { run, rows, restored } = fixture(t);
  rows[0].rooms++;
  assert.throws(() => run(), /Incomplete/);
  rows[0].rooms--;
  rows[4].accommodationId = "999";
  assert.throws(() => run(), /missing accommodation owner/);
  rows[4].accommodationId = "1";
  rows[6].key = orphanKey;
  assert.throws(() => run(), /Media key mismatch/);
  rows[6].key = liveKey;
  writeFileSync(join(restored, liveKey), "diff");
  assert.throws(() => run(), /file set or SHA-256/);
});
