import { realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { withLiveQuota } from "./catalog-live.mjs";
import { localProbeClient } from "./probe-tourapi.mjs";
import {
  CollectionError,
  detailEndpoints,
  provider,
} from "./tourapi-client.mjs";

// Seoul has an independent #395 pilot. Sample one unfiltered first-listed
// stay in each of the five remaining target regions, not the population.
const regions = ["26", "50", "28", "51", "47"];
const targetCities = [
  { region: "51", district: "150" },
  { region: "47", district: "130" },
];
const fields = {
  searchStay2: [
    "title",
    "addr1",
    "lDongRegnCd",
    "lDongSignguCd",
    "modifiedtime",
    "firstimage",
  ],
  detailCommon2: [
    "overview",
    "addr1",
    "lDongRegnCd",
    "lDongSignguCd",
    "modifiedtime",
  ],
  detailIntro2: [
    "checkintime",
    "checkouttime",
    "parkinglodging",
    "subfacility",
  ],
  detailInfo2: ["roomtitle", "roommaxcount", "roomintro", "roomsize2"],
  detailImage2: ["serialnum", "originimgurl", "cpyrhtDivCd"],
};
const supplied = (value) =>
  (typeof value === "string" && value.trim() !== "") ||
  (typeof value === "number" && Number.isFinite(value));

function summarize({ endpoint, region, district }, size, result) {
  if (new Set(result.rows.map((row) => row.rowId)).size !== result.rows.length)
    throw new CollectionError("duplicate-row");
  return {
    endpoint,
    rows: result.rows.length,
    omissions: result.omissions.length,
    truncated: result.total > size,
    present: Object.fromEntries(
      fields[endpoint].map((field) => [
        field,
        result.items.filter((item) => supplied(item[field])).length,
      ]),
    ),
    ...(endpoint === "searchStay2" && {
      regionMatches: result.items.filter(
        (item) =>
          String(item.lDongRegnCd) === region &&
          (district === undefined || String(item.lDongSignguCd) === district),
      ).length,
    }),
    ...(endpoint === "detailImage2" && {
      type1: result.items.filter((item) => item.cpyrhtDivCd === "Type1").length,
      type3: result.items.filter((item) => item.cpyrhtDivCd === "Type3").length,
    }),
  };
}

// Only counts and allowlisted error codes leave this read-only process.
// No retries, pagination, raw writes, image requests or alternate stay selection.
export async function reviewRegionalSample(
  client,
  { fromRegion = regions[0], checkCityRooms = false } = {},
) {
  const first = regions.indexOf(fromRegion);
  if (first < 0) throw new CollectionError("regional-review-invalid-region");
  const samples = [];
  let stepsTried = 0;
  const take = async (job, size, pages) => {
    stepsTried++;
    const result = await client({ ...job, page: 1 }, size);
    pages.push(summarize(job, size, result));
    return result.rows[0]?.contentId;
  };
  const targets = checkCityRooms
    ? targetCities
    : regions.slice(first).map((region) => ({ region }));
  for (const target of targets) {
    const sample = { ...target, pages: [] };
    samples.push(sample);
    try {
      const contentId = await take(
        { endpoint: "searchStay2", ...target },
        1,
        sample.pages,
      );
      if (!contentId) continue;
      if (sample.pages[0].regionMatches !== 1)
        throw new CollectionError("region-mismatch");
      for (const endpoint of checkCityRooms ? ["detailInfo2"] : detailEndpoints)
        await take({ endpoint, contentId }, 2, sample.pages);
    } catch (error) {
      return {
        classification: "authenticated-sample",
        publishable: false,
        provider,
        status: "partial",
        reason:
          error instanceof CollectionError
            ? error.code
            : "review-local-failure",
        stepsTried,
        samples,
      };
    }
  }
  return {
    classification: "authenticated-sample",
    publishable: false,
    provider,
    status: "complete",
    stepsTried,
    samples,
  };
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  try {
    const args = process.argv.slice(2);
    const from = /^--from-region=(\d{2})$/.exec(args[1] ?? "");
    const checkCityRooms = args[1] === "--check-city-rooms";
    if (
      args[0] !== "--confirm=aggregate-only" ||
      args.length > 2 ||
      (args.length === 2 &&
        !checkCityRooms &&
        (!from || !regions.includes(from[1])))
    )
      throw new CollectionError(
        "regional-review-explicit-confirmation-required",
      );
    const root = realpathSync(
      fileURLToPath(new URL("../../", import.meta.url)),
    );
    const client = localProbeClient(
      join(root, ".local", "catalog-credentials", "tourapi.key"),
      { skipMissingRoomIds: true },
    );
    const report = await withLiveQuota(
      { directory: join(root, ".local", "catalog-live") },
      (_root, reserve, guard) =>
        reviewRegionalSample(
          async (job, size) => {
            await reserve();
            return guard(() => client(job, size));
          },
          { fromRegion: from?.[1], checkCityRooms },
        ),
    );
    console.log(JSON.stringify(report));
    if (report.status === "partial") process.exitCode = 2;
  } catch (error) {
    console.error(
      error instanceof CollectionError ? error.code : "review-local-failure",
    );
    process.exitCode = 1;
  }
}
