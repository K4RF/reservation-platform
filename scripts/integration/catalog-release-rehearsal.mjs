import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { collectSynthetic } from "../catalog/collect-raw.mjs";
import { readRawRun } from "../catalog/normalize-raw.mjs";
import { normalizeSynthetic } from "../catalog/normalize-rules.mjs";
import { fixtureTransport } from "../catalog/raw-fixture.mjs";
import { createTourApiClient } from "../catalog/tourapi-client.mjs";
import { sha256 } from "../catalog/media-download.mjs";

// Called only by the disposable integration stack. This is not a release or live import command.
export async function verifyCatalogReleaseBoundaries({
  cli,
  sql,
  scratch,
  mediaRoot,
  protectedTables,
}) {
  const root = join(scratch, "release-rehearsal");
  mkdirSync(root);
  const raw = join(root, "raw-fixture");
  const client = createTourApiClient({
    transport: fixtureTransport,
    serviceKey: "synthetic-rehearsal-key",
  });
  const options = { directory: raw, client, minIntervalMs: 0 };
  assert.equal(
    (await collectSynthetic({ ...options, invocationLimit: 3 })).status,
    "paused",
  );
  assert.throws(
    () => readRawRun(raw, "release-rehearsal"),
    /raw-run-not-complete/,
  );
  assert.equal((await collectSynthetic(options)).status, "complete");

  function normalize() {
    const run = readRawRun(raw, "release-rehearsal");
    const { report, ...dataset } = normalizeSynthetic(run);
    const normalized = JSON.stringify(dataset);
    return {
      input: run.input,
      dataset,
      normalized,
      report,
      sha: sha256(normalized),
    };
  }
  const snapshot = normalize();
  assert.equal(
    snapshot.input.manifestSha256,
    sha256(readFileSync(join(raw, "manifest.json"))),
  );
  assert.deepEqual(
    normalize(),
    snapshot,
    "identical Raw input yields the same Normalized bytes and counts",
  );
  assert.equal(snapshot.dataset.classification, "synthetic");
  assert.equal(snapshot.dataset.publishable, false);
  assert.deepEqual(snapshot.report.total, {
    accommodations: { valid: 0, held: 3, excluded: 0 },
    rooms: { valid: 0, held: 3, excluded: 0 },
  });

  const checkpointed = () =>
    Number(sql("SELECT COUNT(*) FROM catalog_import_runs"));
  const durable = () =>
    sql(
      "CHECKSUM TABLE " +
        [
          "members",
          "social_accounts",
          "accommodations",
          "rooms",
          "catalog_import_mappings",
          "catalog_media",
          "media_file_cleanup",
          "catalog_demo_batches",
          ...protectedTables,
        ].join(",") +
        " EXTENDED;",
    );
  const media = () =>
    readdirSync(mediaRoot)
      .sort()
      .map((name) => [name, sha256(readFileSync(join(mediaRoot, name)))]);
  const baseline = { count: checkpointed(), rows: durable(), files: media() };

  function review(folder, normalized, fields = {}) {
    const target = join(root, folder);
    mkdirSync(target);
    writeFileSync(join(target, "normalized.json"), normalized, { flag: "wx" });
    const file = join(target, "review.json");
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        revision: 6,
        classification: "synthetic",
        normalizedSha256: sha256(normalized),
        ...fields,
      }),
      { flag: "wx" },
    );
    return file;
  }
  const unapproved = review("unapproved", snapshot.normalized, {
    classification: "release",
  });
  const relabeled = review(
    "relabeled",
    JSON.stringify({ ...snapshot.dataset, publishable: true }),
  );
  const mismatch = review("different-bytes", snapshot.normalized + "\n", {
    normalizedSha256: snapshot.sha,
  });
  for (const [path, reason] of [
    [unapproved, "review-version"],
    [relabeled, "dataset-version"],
    [mismatch, "dataset-hash"],
  ]) {
    const rejected = await cli(["plan", path]);
    assert.equal(rejected.code, 1);
    assert.equal(rejected.error, reason);
  }

  const held = review("held", snapshot.normalized);
  const plan = await cli(["plan", held]);
  assert.equal(plan.code, 0, plan.error);
  // The planner reports only actions present in this plan, not zero-valued keys.
  assert.deepEqual(plan.value.counts, { EXCLUDE: 6 });
  assert.equal(
    checkpointed(),
    baseline.count,
    "refusals and dry-run did not write an import receipt",
  );
  assert.equal(durable(), baseline.rows);
  assert.deepEqual(media(), baseline.files);

  const applied = await cli(["apply", held, plan.value.planHash]);
  assert.equal(applied.code, 0, applied.error);
  assert.equal(applied.value.excluded, 6);
  assert.equal(applied.value.datasetHash, snapshot.sha);
  const replayPlan = await cli(["plan", held]);
  assert.equal(replayPlan.code, 0, replayPlan.error);
  assert.equal(replayPlan.value.resumeAt, 6);
  const replayed = await cli(["apply", held, replayPlan.value.planHash]);
  assert.equal(replayed.code, 0, replayed.error);
  assert.deepEqual(replayed.value, applied.value);
  assert.equal(
    checkpointed(),
    baseline.count + 1,
    "only the isolated exclusion receipt was created",
  );
  assert.equal(durable(), baseline.rows);
  assert.deepEqual(media(), baseline.files);
  assert.equal(
    sha256(readFileSync(join(root, "held", "normalized.json"))),
    snapshot.sha,
    "the persisted normalized input is also unchanged",
  );
  assert.deepEqual(
    normalize(),
    snapshot,
    "the import never changes Raw input or its normalizable output",
  );
  console.log(
    "PASS #402 synthetic Raw/Normalized reproducibility, release refusal, held replay and untouched DB/Media",
  );
}
