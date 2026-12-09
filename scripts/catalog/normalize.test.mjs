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
import { collectSynthetic } from "./collect-raw.mjs";
import { digest, readRawRun } from "./normalize-raw.mjs";
import { normalizeSynthetic } from "./normalize-rules.mjs";
import { fixtureTransport } from "./raw-fixture.mjs";
import { createTourApiClient } from "./tourapi-client.mjs";

const fixture = (contentId, code = "11110", extra = {}) => ({
  provider: "synthetic-fixture",
  contentId,
  name: "Same name",
  description: "Synthetic description",
  address: `Synthetic street ${contentId}`,
  checkInTime: "15:00",
  checkOutTime: "11:00",
  location: { provinceCode: code.slice(0, 2), districtCode: code.slice(2) },
  ...extra,
});
const room = (contentId, roomId, extra = {}) => ({
  provider: "synthetic-fixture",
  contentId,
  roomId,
  name: "Suite",
  capacity: "3",
  nightlyPrice: {
    amount: "20000.5",
    currency: "KRW",
    kind: "simulated",
    evidence: "demo-price-receipt",
  },
  metadata: {
    areaSquareMeters: "28.5",
    view: "Synthetic view",
    bedConfiguration: "Synthetic twin",
  },
  ...extra,
});
const normalize = (accommodations, rooms = []) =>
  normalizeSynthetic({ accommodations, rooms });
const issue = (row, code) => row.issues.some((item) => item.code === code);
const boundaries = [
  ["11110", "seoul", "서울특별시", "종로구"],
  ["26350", "busan", "부산광역시", "해운대구"],
  ["28185", "incheon", "인천광역시", "연수구"],
  ["50130", "jeju", "제주특별자치도", "서귀포시"],
  ["51150", "gangneung", "강원특별자치도", "강릉시"],
  ["47130", "gyeongju", "경상북도", "경주시"],
];

test("six pilot boundaries yield canonical tuples, with unverified or out-of-scope codes distinguished", () => {
  const inputs = boundaries.map(([code], index) =>
    fixture(String(index + 1), code),
  );
  const result = normalize([
    ...inputs,
    fixture("7", "50110"),
    fixture("8", "51110"),
    fixture("9", "42150"),
    fixture("10", "11110", { location: {} }),
    fixture("11", "11110", {
      location: { provinceCode: 11, districtCode: "110" },
    }),
  ]);
  assert.equal(result.publishable, false);
  assert.equal(result.classification, "synthetic");
  for (const [[, bucket, city, region], row] of boundaries.map(
    (boundary, i) => [boundary, result.accommodations[i]],
  )) {
    assert.deepEqual(
      [
        row.bucket,
        row.status,
        row.fields.country,
        row.fields.city,
        row.fields.region,
        row.fields.timeZone,
      ],
      [bucket, "valid", "대한민국", city, region, "Asia/Seoul"],
    );
    assert.equal(row.fieldStates.timeZone, "derived-from-region");
  }
  assert.deepEqual(result.report.total.accommodations, {
    valid: 7,
    held: 2,
    excluded: 2,
  });
  assert.deepEqual(result.report.regions.jeju.accommodations, {
    valid: 2,
    held: 0,
    excluded: 0,
  });
  assert.deepEqual(result.report.regions["out-of-scope"].accommodations, {
    valid: 0,
    held: 0,
    excluded: 2,
  });
  assert.equal(result.accommodations[9].fieldStates.location, "missing");
  assert.equal(result.accommodations[10].fieldStates.location, "invalid");
});

test("aliases verify code-backed facts; text alone or conflicting query scope does not produce a location", () => {
  const loc = {
    provinceCode: "11",
    districtCode: "110",
    cityLabel: " 서울 ",
    regionLabel: "종로",
  };
  const [alias, conflict, wrongScope, textOnly, wrongCountry] = normalize([
    fixture("1", "11110", { location: loc }),
    fixture("2", "11110", { location: { ...loc, cityLabel: "부산" } }),
    fixture("3", "11110", { location: { ...loc, requestedProvince: "26" } }),
    fixture("4", "11110", { location: { cityLabel: "서울" } }),
    fixture("5", "11110", { location: { ...loc, countryLabel: "외국" } }),
  ]).accommodations;
  assert.equal(alias.fields.city, "서울특별시");
  assert.equal(alias.fields.region, "종로구");
  assert.ok(issue(conflict, "region-name-conflict"));
  assert.ok(issue(wrongScope, "source-region-conflict"));
  assert.ok(issue(wrongCountry, "region-name-conflict"));
  for (const row of [conflict, wrongScope, textOnly, wrongCountry]) {
    assert.equal(row.status, "held");
    assert.equal(row.fields.city, undefined);
  }
});

test("required text and times are validated without truncation, defaults or range guessing", () => {
  const [invalid, equal, blank, exact] = normalize([
    fixture("1", "11110", {
      name: "가".repeat(101),
      description: "<p>Source markup</p>",
      address: "a".repeat(256),
      checkInTime: "15:00~23:00",
      checkOutTime: "24:00",
    }),
    fixture("2", "11110", { checkOutTime: "15:00:00" }),
    fixture("3", "11110", { name: " ", checkInTime: null }),
    fixture("4", "11110", {
      name: "가".repeat(100),
      description: "b".repeat(1000),
      address: "a".repeat(255),
    }),
  ]).accommodations;
  assert.equal(invalid.status, "held");
  for (const name of [
    "name",
    "description",
    "address",
    "checkInTime",
    "checkOutTime",
  ]) {
    assert.equal(invalid.fields[name], undefined);
    assert.equal(invalid.fieldStates[name], "invalid");
  }
  assert.ok(issue(equal, "indistinct-check-in-out"));
  assert.equal(blank.fieldStates.name, "missing");
  assert.equal(blank.fieldStates.checkInTime, "missing");
  assert.equal(exact.status, "valid");
});

test("distinguishes missing, explicit none, unsupported and supported across scopes", () => {
  const result = normalize(
    [
      fixture("1"),
      fixture("2", "11110", {
        amenities: {
          evidence: "verified-fixture",
          values: [],
          explicitNone: true,
        },
      }),
      fixture("3", "11110", {
        amenities: { evidence: "verified-fixture", values: ["SAUNA"] },
      }),
      fixture("4", "11110", {
        amenities: {
          evidence: "verified-fixture",
          values: ["WIFI", "PARKING"],
        },
      }),
      fixture("5", "11110", { amenities: { values: ["POOL"] } }),
    ],
    [
      room("1", "A", {
        amenities: { evidence: "verified-fixture", values: ["POOL", "WIFI"] },
      }),
    ],
  );
  assert.deepEqual(
    result.accommodations.map((row) => row.fieldStates.amenities),
    [
      "missing",
      "explicit-none",
      "unsupported",
      "partial-unsupported",
      "invalid",
    ],
  );
  assert.equal(result.accommodations[0].fields.amenities, undefined);
  assert.deepEqual(result.accommodations[1].fields.amenities, []);
  assert.equal(result.accommodations[2].fields.amenities, undefined);
  assert.deepEqual(result.accommodations[3].fields.amenities, ["PARKING"]);
  assert.deepEqual(result.rooms[0].fields.amenities, ["WIFI"]);
  assert.equal(result.accommodations[4].status, "held");
});

test("room facts preserve stable keys across renames and validate business bounds without inventing price", () => {
  const stay = [fixture("1")];
  const result = normalize(stay, [
    room("1", "R-1"),
    room("1", null),
    room("1", "R-3", { capacity: "2147483648", nightlyPrice: undefined }),
    room("1", "R-4", {
      capacity: 0,
      metadata: { areaSquareMeters: "28.555", view: "a".repeat(101) },
      nightlyPrice: {
        amount: "10000000000.00",
        currency: "KRW",
        kind: "verified",
        evidence: "rate-record",
      },
    }),
    room("1", "R-5", {
      nightlyPrice: {
        amount: "1000",
        currency: "USD",
        kind: "verified",
        evidence: "rate-record",
      },
    }),
    room("1", "R-6", {
      nightlyPrice: { amount: "1000", currency: "KRW", kind: "simulated" },
    }),
  ]);
  const [good, missingKey, unpriced, invalid, foreignCurrency, undocumented] =
    result.rooms;
  const changed = normalize(stay, [room("1", "R-1", { name: "Renamed suite" })])
    .rooms[0];
  assert.deepEqual(good.key, changed.key);
  assert.deepEqual(good.fields.metadata, {
    areaSquareMeters: "28.50",
    view: "Synthetic view",
    bedConfiguration: "Synthetic twin",
  });
  assert.equal(good.fieldStates.nightlyPrice, "simulated");
  assert.equal(good.fields.nightlyPrice, "20000.50");
  assert.equal(good.status, "valid");
  assert.equal(missingKey.key, null);
  assert.ok(issue(missingKey, "stable-room-id-required"));
  assert.equal(unpriced.fieldStates.nightlyPrice, "missing");
  assert.equal(invalid.fieldStates.areaSquareMeters, "invalid");
  for (const row of [
    missingKey,
    unpriced,
    invalid,
    foreignCurrency,
    undocumented,
  ])
    assert.equal(row.status, "held");
});

test("same names alone do not merge; repeated identity and ambiguous cross-source address go to review", () => {
  const original = fixture("1");
  const result = normalize(
    [
      original,
      fixture("2"),
      fixture("3"),
      fixture("3"),
      fixture("4"),
      fixture("4", "11110", { address: "Conflicting street" }),
      fixture("B", "11110", {
        ...original,
        provider: "another-fixture",
        contentId: "B",
        name: "Different title",
      }),
      fixture("7", "99990"),
    ],
    [
      room("1", "r1"),
      room("2", "r1"),
      room("3", "r1"),
      room("7", "r1"),
      room("8", "r1"),
      room("2", "another"),
      room("2", "another", { name: "Different" }),
    ],
  );
  assert.deepEqual(
    result.accommodations.map((row) => row.status),
    ["held", "valid", "held", "held", "held", "held", "held", "excluded"],
  );
  assert.deepEqual(result.report.conflicts, [
    { code: "duplicate-source-id", records: ["A3", "A4"] },
    { code: "conflicting-source-id", records: ["A5", "A6"] },
    { code: "conflicting-source-id", records: ["R6", "R7"] },
    { code: "cross-source-address-review", records: ["A1", "A7"] },
  ]);
  assert.deepEqual(
    result.rooms.map((row) => row.status),
    ["held", "valid", "held", "excluded", "held", "held", "held"],
  );
  assert.equal(result.report.regions.seoul.rooms.held, 4);
  assert.equal(result.report.regions.unresolved.rooms.held, 1);
});

test("coordinates and source taxonomy are evidence, never part of the product fields", () => {
  const [ok, bad] = normalize([
    fixture("1", "11110", {
      longitude: "126.97200",
      latitude: "37.56200",
      category: "AC030101",
    }),
    fixture("2", "11110", {
      longitude: "181",
      latitude: "37.56",
      category: "<bad>",
    }),
  ]).accommodations;
  assert.deepEqual(ok.evidence.coordinates, {
    longitude: "126.97200",
    latitude: "37.56200",
    datum: "WGS84",
  });
  assert.equal(ok.evidence.sourceCategory, "AC030101");
  assert.equal(ok.fields.longitude, undefined);
  assert.equal(ok.fields.category, undefined);
  assert.equal(bad.status, "held");
  assert.equal(bad.fieldStates.coordinates, "invalid");
});

test("source modified time stays a vendor string; impossible dates are held rather than shifted", () => {
  const [leap, invalid, unknown] = normalize([
    fixture("1", "11110", {
      pages: [{ sourceModifiedTime: "20280229011500" }],
    }),
    fixture("2", "11110", {
      pages: [{ sourceModifiedTime: "20260229011500" }],
    }),
    fixture("3", "11110", { pages: [{ sourceModifiedTime: null }] }),
  ]).accommodations;
  assert.equal(leap.fieldStates.sourceModifiedTime, "provided");
  assert.equal(leap.evidence.pages[0].sourceModifiedTime, "20280229011500");
  assert.equal(leap.fields.sourceModifiedTime, undefined);
  assert.equal(invalid.fieldStates.sourceModifiedTime, "invalid");
  assert.equal(invalid.status, "held");
  assert.equal(unknown.fieldStates.sourceModifiedTime, "missing");
});

async function rawFixture(t, limit) {
  const directory = mkdtempSync(
    join(realpathSync(tmpdir()), "catalog-normalize-"),
  );
  t.after(() => rmSync(directory, { recursive: true }));
  const client = createTourApiClient({
    serviceKey: "normalizer-fixture-token",
    transport: async (url) => {
      const body = await fixtureTransport(url).json();
      const endpoint = url.pathname.split("/").at(-1);
      for (const row of body.response.body.items?.item ?? []) {
        if (row.contentid !== "9000001") continue;
        if (endpoint === "detailCommon2")
          Object.assign(row, {
            title: "Conflicting source title",
            overview: "Synthetic overview",
            lDongRegnNm: "서울특별시",
          });
        if (endpoint === "searchStay2")
          Object.assign(row, {
            lDongRegnCd: "11",
            lDongSignguCd: "110",
            lDongRegnNm: "서울",
            lDongSignguNm: "종로",
            addr1: "Synthetic street",
            addr2: "unit A",
          });
        if (endpoint === "detailIntro2") row.checkouttime = "11:30";
        if (endpoint === "detailInfo2")
          Object.assign(row, {
            roomtitle: "Synthetic room",
            roommaxcount: "2",
            roomsize2: "28.50",
            roomoffseasonminfee1: "20000",
            roomaircondition: "Y",
          });
      }
      return Response.json(body);
    },
  });
  await collectSynthetic({
    directory,
    client,
    minIntervalMs: 0,
    invocationLimit: limit ?? 100,
  });
  return directory;
}

test("reads completed #395 Raw pages, joins provenance, and never promotes unreviewed prices or amenities", async (t) => {
  const directory = await rawFixture(t);
  const raw = readRawRun(directory, "fixture-raw");
  assert.equal(raw.input.pages, 16);
  const result = normalizeSynthetic(raw);
  const first = result.accommodations[0];
  assert.equal(first.status, "held");
  assert.ok(issue(first, "source-detail-conflict"));
  assert.equal(first.fields.city, "서울특별시");
  assert.equal(first.fields.region, "종로구");
  assert.equal(first.fields.address, "Synthetic street unit A");
  assert.equal(first.fields.checkOutTime, "11:30:00");
  assert.equal(first.evidence.pages.length, 3);
  assert.match(first.evidence.pages[0].rawSha256, /^[0-9a-f]{64}$/);
  assert.match(first.evidence.pages[0].sourceModifiedTime, /^\d{14}$/);
  assert.doesNotMatch(
    JSON.stringify(result),
    /serviceKey|normalizer-fixture-token|roomoffseasonminfee1|roomaircondition/i,
  );
  assert.equal(result.rooms[0].fields.capacity, 2);
  assert.equal(result.rooms[0].fields.nightlyPrice, undefined);
  assert.equal(result.rooms[0].fields.amenities, undefined);
  assert.equal(result.rooms[0].fields.metadata.areaSquareMeters, "28.50");
});

test("rejects paused, truncated, credential-bearing source URL and altered Raw artifacts", async (t) => {
  const paused = await rawFixture(t, 3);
  assert.throws(() => readRawRun(paused, "paused"), /raw-run-not-complete/);
  const complete = await rawFixture(t);
  const manifest = join(complete, "manifest.json");
  const text = readFileSync(manifest);
  const reseal = (change) => {
    const { checkpointSha256: original, ...state } = JSON.parse(text);
    assert.equal(original, digest(JSON.stringify(state)));
    change(state);
    writeFileSync(
      manifest,
      JSON.stringify({
        checkpointSha256: digest(JSON.stringify(state)),
        ...state,
      }),
    );
  };
  reseal((state) => state.pages.pop());
  assert.throws(
    () => readRawRun(complete, "truncated"),
    /raw-run-incomplete-pages/,
  );
  reseal((state) => {
    state.pages[0].source += "&serviceKey=synthetic-token";
  });
  assert.throws(
    () => readRawRun(complete, "bad-source"),
    /raw-page-order-or-scope/,
  );
  writeFileSync(manifest, text);
  writeFileSync(join(complete, JSON.parse(text).pages[0].raw), "{}");
  assert.throws(() => readRawRun(complete, "corrupt"), /raw-digest-mismatch/);
});
