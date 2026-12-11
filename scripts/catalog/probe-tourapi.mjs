import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import {
  CollectionError,
  createTourApiClient,
  detailEndpoints,
  provider,
} from "./tourapi-client.mjs";

const pageSize = 2;
const region = "11";
const fieldsByEndpoint = {
  searchStay2: [
    "contentid",
    "lDongRegnCd",
    "lDongSignguCd",
    "modifiedtime",
    "firstimage",
  ],
  detailCommon2: [
    "contentid",
    "overview",
    "modifiedtime",
    "lDongRegnCd",
    "lDongSignguCd",
  ],
  detailIntro2: [
    "contentid",
    "checkintime",
    "checkouttime",
    "parkinglodging",
    "subfacility",
  ],
  detailInfo2: [
    "contentid",
    "roomcode",
    "roomtitle",
    "roommaxcount",
    "roomintro",
    "roomsize2",
  ],
  detailImage2: ["contentid", "serialnum", "cpyrhtDivCd"],
};
const supplied = (value) => value != null && String(value).trim() !== "";

export function localProbeClient(file, { skipMissingRoomIds = false } = {}) {
  let key;
  try {
    const info = lstatSync(file);
    if (!info.isFile() || info.size > 1024 || realpathSync(file) !== file)
      throw new Error();
    key = decodeURIComponent(readFileSync(file, "utf8").trim());
    if (!/^[A-Za-z0-9+/_=-]{16,256}$/.test(key)) throw new Error();
  } catch {
    throw new CollectionError("probe-key-file-missing-or-invalid");
  }
  return createTourApiClient({
    serviceKey: key,
    transport: fetch,
    skipMissingRoomIds,
  });
}

// One small, sequential check. No Raw checkpoint, retries, image fetching or writes.
export async function probeTourApi({ client, sleep = delay, detailIndex }) {
  const pages = [],
    list = new Map();
  async function take(job) {
    if (pages.length) await sleep(1250);
    const result = await client(job, pageSize);
    const ids = new Set(result.rows.map((row) => row.rowId));
    if (ids.size !== result.rows.length)
      throw new CollectionError("duplicate-row");
    pages.push({
      endpoint: job.endpoint,
      page: job.page,
      rows: result.rows.length,
      total: result.total,
      presentFields: Object.fromEntries(
        fieldsByEndpoint[job.endpoint].map((name) => [
          name,
          result.items.filter((row) => supplied(row[name])).length,
        ]),
      ),
    });
    return result;
  }
  let total;
  for (let page = 1; page <= 2; page++) {
    const result = await take({ endpoint: "searchStay2", region, page });
    if (total !== undefined && total !== result.total)
      throw new CollectionError("page-total-changed");
    total = result.total;
    for (const [index, row] of result.rows.entries()) {
      if (list.has(row.contentId)) throw new CollectionError("duplicate-row");
      list.set(row.contentId, supplied(result.items[index].firstimage));
    }
    if (page * pageSize >= total) break;
  }
  const preferred = [...list].find(([, image]) => image);
  const contentId =
    detailIndex === undefined
      ? (preferred?.[0] ?? list.keys().next().value)
      : [...list.keys()][detailIndex - 1];
  let partial = detailIndex !== undefined && !contentId;
  if (contentId) {
    for (const endpoint of detailEndpoints) {
      try {
        await take({ endpoint, contentId, page: 1 });
      } catch (error) {
        if (
          endpoint !== "detailInfo2" ||
          error?.code !== "room-identity-missing"
        )
          throw error;
        // Do not assign an identity from a row's title or position. Image metadata is a separate read.
        partial = true;
        pages.push({ endpoint, page: 1, reason: error.code });
      }
    }
  }
  return {
    provider,
    status: partial ? "partial" : "complete",
    classification: "authenticated-sample",
    publishable: false,
    region,
    requestCount: pages.length,
    sampledStays: list.size,
    detailSample: !contentId
      ? "none"
      : detailIndex !== undefined
        ? "selected-position"
        : preferred
          ? "first-with-image-hint"
          : "first-listed",
    pages,
  };
}
