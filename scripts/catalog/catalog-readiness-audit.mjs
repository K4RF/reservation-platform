import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { exactLocalTime } from "./liteapi-text-pilot.mjs";

const classification = "liteapi-isolated-text-pilot";
const digest = (value) => createHash("sha256").update(value).digest("hex");
const id = (value) =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value);
const positive = (value) => Number.isSafeInteger(value) && value > 0;
const count = (value) => Number.isSafeInteger(value) && value >= 0;
const shape = (obj, keys) =>
  obj !== null &&
  typeof obj === "object" &&
  !Array.isArray(obj) &&
  Object.keys(obj).length === keys.length &&
  keys.every((key) => Object.hasOwn(obj, key));
const isPilot = (obj) =>
  obj?.classification === classification && obj?.publishable === false;
const safeText = (value, limit) =>
  typeof value === "string" &&
  value.length <= limit &&
  value.trim() === value &&
  value.length > 0 &&
  !/[<>]|https?:\/\/|\b\S+@\S+\b/i.test(value);
const blockers = new Set([
  "unusable-stay-name",
  "unusable-stay-description",
  "unusable-stay-address",
  "district-not-unambiguous",
  "unusable-operating-times",
  "no-pilot-rooms",
]);
const endpointNames = [
  "https://api.liteapi.travel/v3.0/data/hotels",
  "https://api.liteapi.travel/v3.0/data/hotel",
];
class AuditError extends Error {}
function check(ok, code) {
  if (!ok) throw new AuditError(code);
}

// Validates independent invariants, never recreates or promotes the supplier payload.
export function auditTextPilot(manifestBytes, rawBytes, normalizedBytes) {
  const { checkpointSha256, ...m } = JSON.parse(manifestBytes);
  check(
    typeof checkpointSha256 === "string" &&
      digest(JSON.stringify(m)) === checkpointSha256 &&
      digest(rawBytes) === m.rawSha256 &&
      digest(normalizedBytes) === m.normalizedSha256,
    "artifact-digest-mismatch",
  );
  const raw = JSON.parse(rawBytes),
    normal = JSON.parse(normalizedBytes);
  check(
    isPilot(m) &&
      isPilot(raw) &&
      isPilot(normal) &&
      m.version === 1 &&
      m.sourceContract === "liteapi-v3.0" &&
      m.approvalBasis === "project-owner-reported-provider-email" &&
      raw.source === "liteapi" &&
      normal.source === "liteapi" &&
      normal.scope === "isolated-text-review-only",
    "unsupported-pilot-contract",
  );
  check(
    JSON.stringify(m.sourceEndpoints) === JSON.stringify(endpointNames) &&
      m.scope?.country === "KR" &&
      m.scope.city === "Seoul" &&
      [1, 2, 3].includes(m.scope.sample) &&
      m.scope.detailReads === 3 &&
      typeof m.collectedAt === "string" &&
      Number.isFinite(Date.parse(m.collectedAt)) &&
      new Date(m.collectedAt).toISOString() === m.collectedAt,
    "invalid-source-evidence",
  );
  check(
    shape(raw, ["classification", "publishable", "source", "hotel", "rooms"]) &&
      shape(normal, [
        "classification",
        "publishable",
        "source",
        "scope",
        "accommodations",
        "rooms",
      ]),
    "unexpected-payload-fields",
  );
  check(
    Array.isArray(m.blockers) &&
      m.blockers.every((value) => blockers.has(value)) &&
      new Set(m.blockers).size === m.blockers.length,
    "invalid-blocker-evidence",
  );
  const limits = [
    ["name", 100],
    ["description", 1000],
    ["address", 255],
  ];
  const h = raw.hotel;
  check(
    shape(h, [
      "id",
      "country",
      "city",
      "name",
      "description",
      "address",
      "checkin_start",
      "checkout",
    ]) &&
      id(h.id) &&
      h.country === "KR" &&
      h.city === "Seoul",
    "invalid-raw-hotel",
  );
  check(
    Array.isArray(normal.accommodations) && normal.accommodations.length === 1,
    "unexpected-stay-count",
  );
  const a = normal.accommodations[0];
  const fields = a?.fields;
  const status = m.blockers.length ? "held" : "reviewable";
  check(
    shape(a, ["key", "status", "fields"]) &&
      Array.isArray(a.key) &&
      a.key.length === 2 &&
      a.key[0] === "liteapi" &&
      a.key[1] === h.id &&
      a.status === status &&
      shape(fields, [
        "name",
        "description",
        "address",
        "region",
        "checkInTime",
        "checkOutTime",
        "country",
        "city",
        "timeZone",
      ]) &&
      fields.country === "대한민국" &&
      fields.city === "서울" &&
      fields.timeZone === "Asia/Seoul",
    "invalid-stay-projection",
  );
  check(
    limits.every(
      ([k, limit]) =>
        fields[k] === h[k] &&
        (safeText(fields[k], limit) ||
          (fields[k] === null && m.blockers.includes("unusable-stay-" + k))),
    ) &&
      ((typeof fields.region === "string" &&
        /^[가-힣]{1,8}구$/.test(fields.region)) ||
        (fields.region === null &&
          m.blockers.includes("district-not-unambiguous"))) &&
      fields.checkInTime === exactLocalTime(h.checkin_start) &&
      fields.checkOutTime === exactLocalTime(h.checkout) &&
      ((fields.checkInTime !== null &&
        fields.checkOutTime !== null &&
        fields.checkInTime !== fields.checkOutTime) ||
        m.blockers.includes("unusable-operating-times")),
    "stay-fields-inconsistent",
  );
  check(
    Array.isArray(raw.rooms) &&
      Array.isArray(normal.rooms) &&
      raw.rooms.length <= 20 &&
      raw.rooms.length === normal.rooms.length &&
      count(m.counts?.roomsObserved) &&
      m.counts.roomsObserved >= raw.rooms.length &&
      m.counts.roomsRetained === raw.rooms.length &&
      (raw.rooms.length > 0 || m.blockers.includes("no-pilot-rooms")),
    "room-count-inconsistent",
  );
  const byId = new Map();
  for (const room of raw.rooms) {
    check(
      shape(room, ["id", "name", "capacity"]) &&
        id(room.id) &&
        safeText(room.name, 100) &&
        positive(room.capacity) &&
        room.capacity <= 2147483647,
      "invalid-raw-room",
    );
    check(!byId.has(room.id), "duplicate-raw-room");
    byId.set(room.id, room);
  }
  const seen = new Set();
  for (const room of normal.rooms) {
    check(
      shape(room, ["key", "status", "fields"]) &&
        Array.isArray(room.key) &&
        room.key.length === 3 &&
        room.key[0] === "liteapi" &&
        room.key[1] === h.id &&
        shape(room.fields, ["name", "capacity"]) &&
        room.status === status,
      "invalid-room-projection",
    );
    const source = byId.get(room.key[2]);
    check(
      source &&
        source.name === room.fields.name &&
        source.capacity === room.fields.capacity,
      "room-fields-inconsistent",
    );
    check(!seen.has(room.key[2]), "duplicate-normalized-room");
    seen.add(room.key[2]);
  }
  return {
    scope: "isolated-text-pilot",
    city: "Seoul",
    publishable: false,
    pilotAudit: status === "held" ? "held" : "passed",
    releaseReadiness: "blocked",
    releaseBlocker:
      "approved-release-dataset-and-import-restore-receipts-required",
    counts: {
      stays: 1,
      roomsObserved: m.counts.roomsObserved,
      roomsChecked: seen.size,
      roomsNotRetained: m.counts.roomsObserved - seen.size,
      imageRecords: 0,
    },
    pilotBlockers: m.blockers,
  };
}

function readBounded(file, max) {
  const meta = lstatSync(file);
  check(
    meta.isFile() && meta.nlink === 1 && meta.size <= max,
    "unsafe-artifact",
  );
  const bytes = readFileSync(file);
  check(bytes.length <= max, "unsafe-artifact");
  return bytes;
}

export function auditPilotReproductions(
  datasetSha,
  roomCount,
  original,
  independent,
) {
  const expectedPurposes = [
    "pilot-import-and-restore",
    "independent-reproduction",
  ];
  for (const [i, bundle] of [original, independent].entries()) {
    const backup = JSON.parse(bundle.backup);
    const proof = JSON.parse(bundle.verification);
    check(
      /^[a-f0-9]{64}$/.test(datasetSha) &&
        backup.datasetSha256 === datasetSha &&
        proof.datasetSha256 === datasetSha,
      "reproduction-dataset-mismatch",
    );
    check(
      isPilot(backup) &&
        backup.version === 1 &&
        backup.schema === 6 &&
        backup.sqlSha256 === digest(bundle.database) &&
        backup.mediaSha256 === digest(bundle.media) &&
        bundle.media.toString() === "[]\n" &&
        proof.backupSha256 === backup.sqlSha256,
      "reproduction-backup-mismatch",
    );
    check(
      proof.version === 1 &&
        proof.purpose === expectedPurposes[i] &&
        proof.schema === 6 &&
        proof.stays === 1 &&
        proof.rooms === roomCount &&
        proof.dryRunWrites === 0 &&
        proof.duplicateWrites === 0 &&
        proof.pausedAndResumed === true &&
        proof.independentRestore === true &&
        proof.restoredReplayWrites === 0 &&
        proof.mediaFiles === 0 &&
        proof.productionReady === false,
      "reproduction-receipt-incomplete",
    );
  }
  return {
    datasetMatched: true,
    isolatedRuns: 2,
    schema: 6,
    restoresChecked: 2,
    duplicateWrites: 0,
    mediaFiles: 0,
  };
}

function readBundle(local, id) {
  check(/^liteapi-backup-[A-Za-z0-9]{6}$/.test(id), "backup-id-required");
  const folder = join(local, id);
  check(
    realpathSync(folder) === folder && lstatSync(folder).isDirectory(),
    "unsafe-backup-directory",
  );
  return {
    backup: readBounded(join(folder, "backup.json"), 16 * 1024),
    verification: readBounded(join(folder, "verification.json"), 16 * 1024),
    database: readBounded(join(folder, "database.sql"), 4 * 1024 * 1024),
    media: readBounded(join(folder, "media.json"), 16 * 1024),
  };
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  try {
    const [, , pilot, original, independent] = process.argv;
    check(
      [3, 5].includes(process.argv.length) &&
        /^pilot-[A-Za-z0-9]{6}$/.test(pilot),
      "pilot-id-required",
    );
    const root = realpathSync(
      fileURLToPath(new URL("../../", import.meta.url)),
    );
    const folder = join(root, ".local", "catalog-liteapi-pilot", pilot);
    check(
      realpathSync(folder) === folder && lstatSync(folder).isDirectory(),
      "unsafe-pilot-directory",
    );
    const raw = readBounded(join(folder, "raw.json"), 128 * 1024);
    const normalized = readBounded(join(folder, "normalized.json"), 128 * 1024);
    const result = auditTextPilot(
      readBounded(join(folder, "manifest.json"), 16 * 1024),
      raw,
      normalized,
    );
    if (original && independent) {
      check(
        original !== independent && result.pilotAudit === "passed",
        "independent-reproduction-required",
      );
      const local = join(root, ".local");
      result.isolatedReproduction = auditPilotReproductions(
        digest(normalized),
        result.counts.roomsChecked,
        readBundle(local, original),
        readBundle(local, independent),
      );
      result.releaseBlocker =
        "pilot-reproduced-but-release-dataset-and-deployment-evidence-required";
    }
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = 2; // Report produced. No pilot can pass a release gate.
  } catch (error) {
    console.error(
      error instanceof AuditError ? error.message : "pilot-audit-refused",
    );
    process.exitCode = 1;
  }
}
