import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  auditPilotReproductions,
  auditTextPilot,
} from "./catalog-readiness-audit.mjs";

const digest = (value) => createHash("sha256").update(value).digest("hex");
const type = {
  classification: "liteapi-isolated-text-pilot",
  publishable: false,
};
function fixture() {
  const raw = {
    ...type,
    source: "liteapi",
    hotel: {
      id: "fixture-hotel",
      name: "fixture-stay",
      description: "Fixture only.",
      address: "Jung-gu, Seoul",
      country: "KR",
      city: "Seoul",
      checkin_start: "03:00 PM",
      checkout: "12:00 PM",
    },
    rooms: [{ id: "fixture-room", name: "fixture-bedroom", capacity: 2 }],
  };
  const normalized = {
    ...type,
    source: "liteapi",
    scope: "isolated-text-review-only",
    accommodations: [
      {
        key: ["liteapi", "fixture-hotel"],
        status: "reviewable",
        fields: {
          name: "fixture-stay",
          description: "Fixture only.",
          address: "Jung-gu, Seoul",
          country: "대한민국",
          city: "서울",
          region: "중구",
          timeZone: "Asia/Seoul",
          checkInTime: "15:00:00",
          checkOutTime: "12:00:00",
        },
      },
    ],
    rooms: [
      {
        key: ["liteapi", "fixture-hotel", "fixture-room"],
        status: "reviewable",
        fields: {
          name: "fixture-bedroom",
          capacity: 2,
        },
      },
    ],
  };
  const manifest = {
    ...type,
    version: 1,
    approvalBasis: "project-owner-reported-provider-email",
    collectedAt: "2026-12-14T00:00:00.000Z",
    sourceContract: "liteapi-v3.0",
    sourceEndpoints: [
      "https://api.liteapi.travel/v3.0/data/hotels",
      "https://api.liteapi.travel/v3.0/data/hotel",
    ],
    scope: { country: "KR", city: "Seoul", sample: 1, detailReads: 3 },
    counts: { roomsObserved: 2, roomsRetained: 1 },
    blockers: [],
  };
  return { raw, normalized, manifest };
}
function seal({ raw, normalized, manifest }) {
  const r = JSON.stringify(raw);
  const n = JSON.stringify(normalized);
  const m = { ...manifest, rawSha256: digest(r), normalizedSha256: digest(n) };
  return [
    JSON.stringify({ checkpointSha256: digest(JSON.stringify(m)), ...m }),
    r,
    n,
  ];
}

test("pilot produces aggregate quality evidence and never clears the release gate", () => {
  const result = auditTextPilot(...seal(fixture()));
  assert.equal(result.pilotAudit, "passed");
  assert.equal(result.releaseReadiness, "blocked");
  assert.deepEqual(result.counts, {
    stays: 1,
    roomsObserved: 2,
    roomsChecked: 1,
    roomsNotRetained: 1,
    imageRecords: 0,
  });
  assert.doesNotMatch(JSON.stringify(result), /fixture|Jung-gu/);
});

test("changed bytes, publishable flags and unknown payload fields are refused", () => {
  const f = fixture();
  const [m, r, n] = seal(f);
  assert.throws(
    () => auditTextPilot(m, r + "\n", n),
    /artifact-digest-mismatch/,
  );
  f.normalized.publishable = true;
  assert.throws(() => auditTextPilot(...seal(f)), /unsupported-pilot-contract/);
  f.normalized.publishable = false;
  f.normalized.media = [];
  assert.throws(() => auditTextPilot(...seal(f)), /unexpected-payload-fields/);
});

test("bad parent, duplicate identities, and changed capacity fail even after updating checksums", () => {
  const f = fixture();
  f.normalized.rooms[0].key[1] = "another-hotel";
  assert.throws(() => auditTextPilot(...seal(f)), /invalid-room-projection/);
  f.normalized.rooms[0].key[1] = "fixture-hotel";
  f.normalized.rooms[0].fields.capacity++;
  assert.throws(() => auditTextPilot(...seal(f)), /room-fields-inconsistent/);
  f.normalized.rooms[0].fields.capacity--;
  f.raw.rooms.push({ ...f.raw.rooms[0] });
  f.normalized.rooms.push({ ...f.normalized.rooms[0] });
  f.manifest.counts.roomsRetained++;
  assert.throws(() => auditTextPilot(...seal(f)), /duplicate-raw-room/);
});

test("held values stay held and source operating times must agree", () => {
  const f = fixture();
  f.normalized.accommodations[0].fields.checkOutTime = "13:00:00";
  assert.throws(() => auditTextPilot(...seal(f)), /stay-fields-inconsistent/);
  f.normalized.accommodations[0].fields.checkOutTime = "12:00:00";
  f.manifest.blockers = ["unusable-stay-description"];
  f.raw.hotel.description = null;
  f.normalized.accommodations[0].fields.description = null;
  f.normalized.accommodations[0].status = "held";
  f.normalized.rooms[0].status = "held";
  const result = auditTextPilot(...seal(f));
  assert.equal(result.pilotAudit, "held");
  assert.equal(result.releaseReadiness, "blocked");
});

test("compares the same Dataset with two separately sealed restore receipts", () => {
  const datasetSha256 = digest("normalized");
  const bundle = (purpose) => {
    const database = Buffer.from("local SQL " + purpose);
    const media = Buffer.from("[]\n");
    const sqlSha256 = digest(database);
    return {
      database,
      media,
      backup: JSON.stringify({
        ...type,
        version: 1,
        schema: 6,
        datasetSha256,
        sqlSha256,
        mediaSha256: digest(media),
      }),
      verification: JSON.stringify({
        version: 1,
        purpose,
        datasetSha256,
        backupSha256: sqlSha256,
        schema: 6,
        stays: 1,
        rooms: 16,
        dryRunWrites: 0,
        duplicateWrites: 0,
        pausedAndResumed: true,
        independentRestore: true,
        restoredReplayWrites: 0,
        mediaFiles: 0,
        productionReady: false,
      }),
    };
  };
  const original = bundle("pilot-import-and-restore");
  const independent = bundle("independent-reproduction");
  const result = auditPilotReproductions(
    datasetSha256,
    16,
    original,
    independent,
  );
  assert.equal(result.restoresChecked, 2);
  assert.throws(
    () =>
      auditPilotReproductions(digest("different"), 16, original, independent),
    /dataset-mismatch/,
  );
  assert.throws(
    () => auditPilotReproductions(datasetSha256, 16, original, original),
    /receipt-incomplete/,
  );
  independent.database = Buffer.from("tampered");
  assert.throws(
    () => auditPilotReproductions(datasetSha256, 16, original, independent),
    /backup-mismatch/,
  );
});
