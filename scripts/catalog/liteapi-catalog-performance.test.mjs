import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  readDemoBenchmarkBackup,
  sqlKind,
} from "../integration/liteapi-catalog-performance.mjs";

const hash = (value) => createHash("sha256").update(value).digest("hex");
const datasetSha256 = hash("fixture");
const id = "liteapi-backup-Test00";
function fixture(t) {
  const local = mkdtempSync(join(realpathSync(tmpdir()), "liteapi-perf-"));
  const folder = join(local, id);
  mkdirSync(folder);
  const database = "fake backup";
  const media = "[]\n";
  const files = {
    "database.sql": database,
    "media.json": media,
    "backup.json": JSON.stringify({
      version: 1,
      schema: 6,
      classification: "liteapi-isolated-text-pilot",
      publishable: false,
      datasetSha256,
      sqlSha256: hash(database),
      mediaSha256: hash(media),
    }),
    "verification.json": JSON.stringify({
      version: 1,
      purpose: "pilot-import-and-restore",
      schema: 6,
      datasetSha256,
      backupSha256: hash(database),
      independentRestore: true,
      productionReady: false,
      stays: 1,
      dryRunWrites: 0,
      duplicateWrites: 0,
      restoredReplayWrites: 0,
      rooms: 16,
      mediaFiles: 0,
      demo: {
        daysPerRoom: 180,
        replayWrites: 0,
        restored: true,
        priceRows: 2880,
        inventoryRows: 2880,
        firstNight: "2026-12-14",
        endExclusive: "2027-06-12",
      },
    }),
  };
  for (const [name, contents] of Object.entries(files))
    writeFileSync(join(folder, name), contents);
  t.after(() => {
    for (const name of Object.keys(files)) unlinkSync(join(folder, name));
    rmdirSync(folder);
    rmdirSync(local);
  });
  return { local, folder, files };
}
test("uses only a sealed restored 180-day demo from a fixed local backup", (t) => {
  const { local } = fixture(t);
  const backup = readDemoBenchmarkBackup(local, id);
  assert.equal(backup.proof.rooms, 16);
  assert.equal(backup.night(180), "2027-06-12");
  assert.throws(
    () => readDemoBenchmarkBackup(local, "../other"),
    /invalid backup ID/,
  );
});

test("rejects changed SQL or a demo without restore proof before opening a database", (t) => {
  const { local, folder, files } = fixture(t);
  writeFileSync(join(folder, "database.sql"), "changed SQL");
  assert.throws(
    () => readDemoBenchmarkBackup(local, id),
    /backup binding invalid/,
  );
  writeFileSync(join(folder, "database.sql"), files["database.sql"]);
  const proof = JSON.parse(files["verification.json"]);
  proof.demo.restored = false;
  writeFileSync(join(folder, "verification.json"), JSON.stringify(proof));
  assert.throws(
    () => readDemoBenchmarkBackup(local, id),
    /missing 180-day restore receipt/,
  );
});

test("normalizes MySQL digest punctuation and separates timezone, count and content", () => {
  assert.equal(
    sqlKind("SELECT DISTINCTROW `a` . `time_zone` FROM `accommodations` `a`"),
    "accommodations-time-zone",
  );
  assert.equal(
    sqlKind("SELECT COUNT ( `r` . `id` ) FROM `rooms` `r`"),
    "rooms-count",
  );
  assert.equal(
    sqlKind(
      "\n  WITH active_locations AS (SELECT 1) SELECT * FROM active_locations",
    ),
    "suggestion",
  );
});
