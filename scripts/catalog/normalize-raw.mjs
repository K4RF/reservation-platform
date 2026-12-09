import { createHash } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";
import {
  nextJob,
  readCommittedPage,
  readRegular,
  verifySyntheticCheckpoint,
} from "./collect-raw.mjs";
import {
  CollectionError,
  parsePage,
  provider,
  sourceUrl,
} from "./tourapi-client.mjs";

export const digest = (data) => createHash("sha256").update(data).digest("hex");
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const supplied = (x) =>
  x !== undefined && x !== null && !(typeof x === "string" && !x.trim());
function require(ok, code) {
  if (!ok) throw new CollectionError(code);
}

export function reviewedDirectory(path) {
  require(lstatSync(path).isDirectory() &&
    realpathSync(path) === path, "unsafe-directory");
  return path;
}

const wireText = (x) => (typeof x === "string" ? x.trim().normalize("NFC") : x);
function detailJoin(joined) {
  const { list, common, intro } = joined;
  const conflicts = [];
  function shared(field) {
    const a = wireText(list.fields[field]),
      b = wireText(common?.fields[field]);
    if (supplied(a) && supplied(b) && a !== b) conflicts.push(field);
    return supplied(b) ? b : a;
  }
  const street = shared("addr1"),
    extra = shared("addr2");
  let address = street;
  if (supplied(street) && supplied(extra)) {
    if (typeof street === "string" && typeof extra === "string")
      address = street + " " + extra;
    else conflicts.push("address");
  }
  return {
    provider,
    contentId: list.ref.contentId,
    name: shared("title"),
    description: common?.fields.overview,
    address,
    location: {
      provinceCode: shared("lDongRegnCd"),
      districtCode: shared("lDongSignguCd"),
      cityLabels: [list.fields.lDongRegnNm, common?.fields.lDongRegnNm],
      regionLabels: [list.fields.lDongSignguNm, common?.fields.lDongSignguNm],
      requestedProvince: joined.requested,
    },
    checkInTime: intro?.fields.checkintime,
    checkOutTime: intro?.fields.checkouttime,
    longitude: shared("mapx"),
    latitude: shared("mapy"),
    category: shared("lclsSystm3"),
    conflicts,
    pages: [list.ref, common?.ref, intro?.ref].filter(Boolean),
  };
}

function fromRoom(item, ref) {
  return {
    provider,
    contentId: ref.contentId,
    roomId: ref.rowId,
    name: item.roomtitle,
    capacity: item.roommaxcount,
    metadata: { description: item.roomintro, areaSquareMeters: item.roomsize2 },
    pages: [ref],
  };
}

// Only consumes completed #395 synthetic snapshots. Verified images are never mapped or fetched.
export function readRawRun(directory, runId) {
  const root = reviewedDirectory(directory);
  const raw = reviewedDirectory(join(root, "raw"));
  const snapshot = readRegular(join(root, "manifest.json"));
  const state = verifySyntheticCheckpoint(snapshot);
  require(state.status === "complete", "raw-run-not-complete");
  require(typeof state.spec?.region === "string" &&
    /^\d{2}$/.test(state.spec.region) &&
    Number.isSafeInteger(state.spec.pageSize) &&
    state.spec.pageSize > 0 &&
    state.spec.pageSize <= 20, "raw-run-invalid");

  const stays = new Map(),
    rooms = [],
    accepted = [],
    streams = new Map();
  for (const entry of state.pages) {
    const job = nextJob(accepted, state.spec);
    require(job &&
      entry?.endpoint === job.endpoint &&
      entry.page === job.page &&
      entry.contentId === (job.contentId ?? null) &&
      entry.source === sourceUrl(job, state.spec.pageSize) &&
      typeof entry.collectedAt === "string" &&
      Number.isFinite(Date.parse(entry.collectedAt)) &&
      new Date(entry.collectedAt).toISOString() ===
        entry.collectedAt, "raw-page-order-or-scope");
    const bytes = readCommittedPage(raw, entry);
    const page = parsePage(bytes.toString("utf8"), job, state.spec.pageSize);
    require(page.total === entry.total &&
      page.rows.length === entry.count &&
      equal(page.rows, entry.rows), "raw-page-metadata-mismatch");
    const key = JSON.stringify([job.endpoint, job.contentId ?? null]);
    const stream = streams.get(key) ?? { total: page.total, ids: new Set() };
    require(stream.total === page.total, "raw-page-total-changed");
    streams.set(key, stream);
    for (const [n, item] of page.items.entries()) {
      const { rowId, contentId, sourceModifiedTime } = page.rows[n];
      require(!stream.ids.has(rowId), "raw-duplicate-row");
      stream.ids.add(rowId);
      if (job.endpoint === "detailImage2") continue;
      const ref = {
        runId,
        endpoint: job.endpoint,
        page: job.page,
        rowId,
        contentId,
        sourceModifiedTime,
        source: entry.source,
        rawSha256: entry.sha256,
        collectedAt: entry.collectedAt,
      };
      if (job.endpoint === "searchStay2") {
        stays.set(contentId, {
          requested: state.spec.region,
          list: { fields: item, ref },
        });
      } else if (job.endpoint === "detailInfo2")
        rooms.push(fromRoom(item, ref));
      else
        stays.get(contentId)[
          job.endpoint === "detailCommon2" ? "common" : "intro"
        ] = { fields: item, ref };
    }
    accepted.push(entry);
  }
  require(nextJob(accepted, state.spec) === null, "raw-run-incomplete-pages");
  return {
    input: {
      runId,
      manifestSha256: digest(snapshot),
      provider,
      contractVersion: state.contractVersion,
      region: state.spec.region,
      pages: accepted.length,
    },
    accommodations: [...stays.values()].map(detailJoin),
    rooms,
  };
}
