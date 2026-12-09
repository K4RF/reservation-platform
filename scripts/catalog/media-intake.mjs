import { join } from "node:path";
import { realpathSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readRegular } from "./collect-raw.mjs";
import { reviewedDirectory } from "./normalize-raw.mjs";
import {
  assetUrl,
  MediaIntakeError,
  requireMedia,
  sha256,
} from "./media-download.mjs";

const prefix = "media-credit-v1:";
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const ref = (value) =>
  typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,63}$/.test(value);
const text = (value, max) =>
  typeof value === "string" &&
  value.trim().length > 0 &&
  value.length <= max &&
  !/[\p{Cc}\p{Cf}]/u.test(value);
const hash = (value) =>
  typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const numericId = (value) => Number.isSafeInteger(value) && value > 0;

function validSource(source, license) {
  if (typeof source !== "string" || source.length > 500) return false;
  let url;
  try {
    url = new URL(source);
  } catch {
    return false;
  }
  if (
    url.protocol !== "https:" ||
    url.hostname !== url.host ||
    url.username ||
    url.password ||
    url.hash
  )
    return false;
  if (license === "KOGL_1")
    return (
      url.hostname === "korean.visitkorea.or.kr" &&
      url.pathname === "/detail/ms_detail.do" &&
      /^\?cotid=[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(url.search)
    );
  return (
    license === "CC_BY_4_0" &&
    url.hostname === "commons.wikimedia.org" &&
    !url.search &&
    /^\/wiki\/File:[^/]+$/.test(url.pathname)
  );
}

function fromReview(image, dataset) {
  requireMedia(image && ref(image.assetId), "asset-id");
  const { owner, rights, source, altText, assetId } = image;
  requireMedia(
    owner &&
      ["ACCOMMODATION", "ROOM"].includes(owner.type) &&
      numericId(owner.id) &&
      Array.isArray(owner.key) &&
      owner.key.length === (owner.type === "ROOM" ? 3 : 2) &&
      owner.key.every(ref),
    "owner-evidence",
  );
  const pool = owner.type === "ROOM" ? dataset.rooms : dataset.accommodations;
  const matches = pool.filter((row) => same(row.key, owner.key));
  requireMedia(
    matches.length === 1 && matches[0].status === "valid",
    "owner-unverified",
  );
  requireMedia(
    rights &&
      ["KOGL_1", "CC_BY_4_0"].includes(rights.license) &&
      text(altText, 300) &&
      text(rights.title, 120) &&
      text(rights.author, 100) &&
      ref(rights.evidenceRef) &&
      ref(rights.matchRef) &&
      hash(rights.sha256) &&
      typeof rights.checkedAt === "string" &&
      !Number.isNaN(Date.parse(rights.checkedAt)) &&
      new Date(rights.checkedAt).toISOString() === rights.checkedAt &&
      [
        "storageAllowed",
        "publishAllowed",
        "reencodeAllowed",
        "resizeAllowed",
        "cropAllowed",
      ].every((key) => rights[key] === true) &&
      validSource(source, rights.license),
    "rights-unverified",
  );
  const downloadUrl = assetUrl(image.downloadUrl, rights.license).href;
  const record = {
    title: rights.title,
    author: rights.author,
    license: rights.license,
    checkedAt: rights.checkedAt.replace(/\.000Z$/, "Z"),
    evidenceRef: rights.evidenceRef,
    matchRef: rights.matchRef,
    ownerType: owner.type,
    ownerId: owner.id,
    sha256: rights.sha256,
    storageAllowed: true,
    publishAllowed: true,
    reencodeAllowed: true,
    resizeAllowed: true,
    cropAllowed: true,
  };
  const rightsRecord = prefix + JSON.stringify(record);
  requireMedia(rightsRecord.length <= 1000, "rights-too-long");
  return {
    assetId,
    owner,
    license: record.license,
    sha256: record.sha256,
    downloadUrl,
    metadata: { altText, source, rightsRecord },
  };
}

export function planMedia(datasetText, manifest, review) {
  const datasetSha256 = sha256(datasetText);
  requireMedia(
    manifest?.version === 1 &&
      manifest.classification === "synthetic" &&
      manifest.publishable === false &&
      manifest.normalizedSha256 === datasetSha256 &&
      review?.version === 1 &&
      review.classification === "synthetic" &&
      review.datasetSha256 === datasetSha256 &&
      Array.isArray(review.images) &&
      review.images.length <= 400,
    "dataset-review-mismatch",
  );
  const dataset = JSON.parse(datasetText);
  requireMedia(
    dataset.version === 1 &&
      dataset.classification === "synthetic" &&
      dataset.publishable === false &&
      dataset.rulesVersion === manifest.rulesVersion &&
      Array.isArray(dataset.accommodations) &&
      Array.isArray(dataset.rooms),
    "dataset-contract",
  );
  const candidates = [],
    excluded = [];
  for (const [index, image] of review.images.entries()) {
    try {
      candidates.push({ ...fromReview(image, dataset), row: index + 1 });
    } catch (error) {
      if (!(error instanceof MediaIntakeError)) throw error;
      excluded.push({ row: index + 1, reason: error.message });
    }
  }
  const candidateOwners = new Map(),
    targetOwners = new Map(),
    originals = new Map(),
    assetIds = new Map();
  function add(index, key, value) {
    const entries = index.get(key) ?? new Set();
    entries.add(value);
    index.set(key, entries);
  }
  for (const row of candidates) {
    const sourceKey = JSON.stringify(row.owner.key),
      target = row.owner.type + ":" + row.owner.id;
    add(candidateOwners, sourceKey, target);
    add(targetOwners, target, sourceKey);
    add(originals, target + ":" + row.sha256, row.row);
    add(assetIds, target + ":" + row.assetId, row.row);
  }
  const ready = candidates.filter((row) => {
    const sourceKey = JSON.stringify(row.owner.key),
      target = row.owner.type + ":" + row.owner.id;
    const reason =
      candidateOwners.get(sourceKey).size > 1 ||
      targetOwners.get(target).size > 1
        ? "owner-mapping-conflict"
        : originals.get(target + ":" + row.sha256).size > 1 ||
            assetIds.get(target + ":" + row.assetId).size > 1
          ? "duplicate-original-or-id"
          : null;
    if (reason) excluded.push({ row: row.row, reason });
    return !reason;
  });
  return {
    version: 1,
    classification: "synthetic",
    publishable: false,
    datasetSha256,
    ready,
    excluded: excluded.sort((a, b) => a.row - b.row),
  };
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  try {
    const [command, datasetId, reviewId, ...rest] = process.argv.slice(2);
    const id = (value) =>
      typeof value === "string" &&
      /^[a-z0-9][a-z0-9-]{0,39}$/.test(value) &&
      !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(value);
    if (command === "live")
      throw new MediaIntakeError("live-disabled-pending-401");
    requireMedia(
      command === "plan" && id(datasetId) && id(reviewId) && !rest.length,
      "Usage: node scripts/catalog/media-intake.mjs plan <normalized-id> <review-id>",
    );
    const local = reviewedDirectory(
      join(
        realpathSync(fileURLToPath(new URL("../../", import.meta.url))),
        ".local",
      ),
    );
    const root = reviewedDirectory(
      join(reviewedDirectory(join(local, "catalog-normalized")), datasetId),
    );
    const reviews = reviewedDirectory(join(local, "catalog-media-reviews"));
    const manifest = JSON.parse(readRegular(join(root, "manifest.json")));
    const review = JSON.parse(readRegular(join(reviews, reviewId + ".json")));
    const result = planMedia(
      readRegular(join(root, "normalized.json")),
      manifest,
      review,
    );
    // Review output contains only row numbers/classifications, never approval data or URLs.
    console.log(
      JSON.stringify(
        {
          version: result.version,
          classification: result.classification,
          publishable: false,
          ready: result.ready.map((row) => row.row),
          excluded: result.excluded,
        },
        null,
        2,
      ),
    );
  } catch (error) {
    console.error(
      error instanceof MediaIntakeError
        ? error.message
        : "media-intake-local-failure",
    );
    process.exitCode = 1;
  }
}
