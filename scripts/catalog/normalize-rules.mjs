// Deliberately bounded mapping, not an administrative gazetteer or an alias search engine.
export const rulesVersion = "catalog-kr-preview-v1";
export const regions = {
  11110: ["seoul", "서울특별시", "종로구", ["서울"], ["종로"]],
  11680: ["seoul", "서울특별시", "강남구", ["서울"], ["강남"]],
  26350: ["busan", "부산광역시", "해운대구", ["부산"], ["해운대"]],
  28185: ["incheon", "인천광역시", "연수구", ["인천"], ["연수"]],
  50110: ["jeju", "제주특별자치도", "제주시", ["제주", "제주도"], []],
  50130: ["jeju", "제주특별자치도", "서귀포시", ["제주", "제주도"], ["서귀포"]],
  51150: ["gangneung", "강원특별자치도", "강릉시", ["강원"], ["강릉"]],
  47130: ["gyeongju", "경상북도", "경주시", ["경북"], ["경주"]],
};
const buckets = [
  "seoul",
  "busan",
  "jeju",
  "incheon",
  "gangneung",
  "gyeongju",
  "out-of-scope",
  "unresolved",
];
const statuses = ["valid", "held", "excluded"];
const accommodationAmenities = [
  "PARKING",
  "BREAKFAST",
  "POOL",
  "GYM",
  "PET_FRIENDLY",
];
const roomAmenities = ["WIFI", "AIR_CONDITIONER"];
const absent = (x) =>
  x === null || x === undefined || (typeof x === "string" && !x.trim());
const opaque = (x) =>
  typeof x === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(x);
const str = (x) => (typeof x === "string" ? x.trim().normalize("NFC") : null);
const validText = (x, max) =>
  x &&
  x.length <= max &&
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]|<\s*[/!?a-z]/iu.test(x);
const uniq = (items) => [...new Set(items)];
const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function reason(row, field, code) {
  row.issues.push({ field, code });
}

function hold(row, field, code) {
  if (row.status !== "excluded") row.status = "held";
  reason(row, field, code);
}

function invalid(row, field, code, required = false) {
  row.fieldStates[field] = code;
  if (required || code === "invalid") hold(row, field, code);
  else if (code === "unsupported") reason(row, field, code);
}

function text(row, output, field, input, max, required = false) {
  const value = str(input);
  if (absent(input)) return invalid(row, field, "missing", required);
  if (!validText(value, max)) return invalid(row, field, "invalid", required);
  output[field] = value;
  row.fieldStates[field] = "provided";
}

function clock(input) {
  if (typeof input !== "string") return null;
  const match = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(input.trim());
  return match ? `${match[1]}:${match[2]}:${match[3] ?? "00"}` : null;
}

function decimal(input, digits) {
  const value =
    typeof input === "number" && Number.isSafeInteger(input)
      ? String(input)
      : str(input);
  const match = value && /^(0|[1-9]\d*)(?:\.(\d{1,2}))?$/.exec(value);
  if (!match || match[1].length > digits || Number(value) <= 0) return null;
  return `${match[1]}.${(match[2] ?? "").padEnd(2, "0")}`;
}

function stable(fields) {
  if (!fields || typeof fields !== "object") return JSON.stringify(fields);
  if (Array.isArray(fields)) return "[" + fields.map(stable).join(",") + "]";
  return (
    "{" +
    Object.keys(fields)
      .sort()
      .map((key) => JSON.stringify(key) + ":" + stable(fields[key]))
      .join(",") +
    "}"
  );
}

function location(row, input) {
  const province = str(input.location?.provinceCode);
  const district = str(input.location?.districtCode);
  if (
    absent(input.location?.provinceCode) ||
    absent(input.location?.districtCode)
  ) {
    invalid(row, "location", "missing", true);
    return;
  }
  if (
    !province ||
    !district ||
    !/^\d{2}$/.test(province) ||
    !/^\d{3}$/.test(district)
  ) {
    invalid(row, "location", "invalid", true);
    return;
  }
  const code = province + district;
  const entry = regions[code];
  row.evidence.districtCode = code;
  row.bucket = entry?.[0] ?? "out-of-scope";
  if (
    input.location.requestedProvince !== undefined &&
    input.location.requestedProvince !== province
  ) {
    row.fieldStates.location = "invalid";
    hold(row, "location", "source-region-conflict");
    return;
  }
  if (!entry) {
    row.status = "excluded";
    invalid(row, "location", "unsupported");
    return;
  }
  const [, city, region, cityAliases, regionAliases] = entry;
  const disagrees = (labels, choices) =>
    labels.some((value) => !absent(value) && !choices.includes(str(value)));
  const conflicts =
    disagrees(
      [input.location.cityLabel, ...(input.location.cityLabels ?? [])],
      [city, ...cityAliases],
    ) ||
    disagrees(
      [input.location.regionLabel, ...(input.location.regionLabels ?? [])],
      [region, ...regionAliases],
    ) ||
    disagrees([input.location.countryLabel], ["대한민국", "KR"]);
  if (conflicts) {
    row.fieldStates.location = "invalid";
    hold(row, "location", "region-name-conflict");
    return;
  }
  Object.assign(row.fields, {
    country: "대한민국",
    city,
    region,
    timeZone: "Asia/Seoul",
  });
  row.fieldStates.location = "mapped";
  row.fieldStates.timeZone = "derived-from-region";
}

function amenities(row, claims, allow) {
  if (absent(claims)) return invalid(row, "amenities", "missing");
  if (
    !opaque(claims.evidence) ||
    !Array.isArray(claims.values) ||
    !claims.values.every(opaque) ||
    (!claims.values.length && claims.explicitNone !== true) ||
    (claims.values.length && claims.explicitNone === true)
  )
    return invalid(row, "amenities", "invalid");
  row.evidence.amenities = claims.evidence;
  if (!claims.values.length) {
    row.fields.amenities = [];
    row.fieldStates.amenities = "explicit-none";
    return;
  }
  const supported = uniq(
    claims.values.filter((value) => allow.includes(value)),
  ).sort();
  if (supported.length) row.fields.amenities = supported;
  const unknown = claims.values.some((value) => !allow.includes(value));
  row.fieldStates.amenities = unknown
    ? supported.length
      ? "partial-unsupported"
      : "unsupported"
    : "provided";
  if (unknown) reason(row, "amenities", "unsupported");
}

function optionalSourceFacts(row, source) {
  if (!absent(source.longitude) || !absent(source.latitude)) {
    const longitude = str(source.longitude),
      latitude = str(source.latitude);
    const numeric = (s, limit) =>
      s && /^-?\d{1,3}(\.\d{1,10})?$/.test(s) && Math.abs(Number(s)) <= limit;
    if (numeric(longitude, 180) && numeric(latitude, 90)) {
      row.evidence.coordinates = { longitude, latitude, datum: "WGS84" };
      row.fieldStates.coordinates = "provided";
    } else invalid(row, "coordinates", "invalid");
  } else invalid(row, "coordinates", "missing");
  if (absent(source.category)) invalid(row, "sourceCategory", "missing");
  else if (
    typeof source.category === "string" &&
    /^[A-Z0-9]{2,24}$/.test(source.category)
  ) {
    row.evidence.sourceCategory = source.category;
    row.fieldStates.sourceCategory = "provided";
  } else invalid(row, "sourceCategory", "invalid");
}

const keyOf = (provider, id, roomId) =>
  !opaque(provider) || !opaque(id) || (roomId !== undefined && !opaque(roomId))
    ? null
    : roomId === undefined
      ? [provider, id]
      : [provider, id, roomId];

// Check calendar components only. The vendor's source timezone is not known.
function validSourceTime(value) {
  if (typeof value !== "string" || !/^\d{14}$/.test(value)) return false;
  const timestamp = value.replace(
    /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)$/,
    "$1-$2-$3T$4:$5:$6.000Z",
  );
  return (
    Number.isFinite(Date.parse(timestamp)) &&
    new Date(timestamp).toISOString() === timestamp
  );
}

function makeRow(input, ref, room = false) {
  const key = keyOf(
    input.provider,
    input.contentId,
    room ? (input.roomId ?? null) : undefined,
  );
  const row = {
    ref,
    key,
    bucket: "unresolved",
    status: "valid",
    fields: {},
    fieldStates: {},
    issues: [],
    evidence: { pages: input.pages ?? [] },
  };
  if (!key)
    hold(
      row,
      "identity",
      room ? "stable-room-id-required" : "stable-source-id-required",
    );
  const times = row.evidence.pages
    .map((page) => page.sourceModifiedTime)
    .filter((time) => !absent(time));
  if (times.some((time) => !validSourceTime(time)))
    invalid(row, "sourceModifiedTime", "invalid");
  else
    row.fieldStates.sourceModifiedTime = times.length ? "provided" : "missing";
  return row;
}

function lodging(input, index) {
  const row = makeRow(input, "A" + (index + 1));
  location(row, input);
  text(row, row.fields, "name", input.name, 100, true);
  text(row, row.fields, "description", input.description, 1000, true);
  text(row, row.fields, "address", input.address, 255, true);
  for (const key of ["checkInTime", "checkOutTime"]) {
    const val = clock(input[key]);
    if (!val)
      invalid(row, key, absent(input[key]) ? "missing" : "invalid", true);
    else {
      row.fields[key] = val;
      row.fieldStates[key] = "provided";
    }
  }
  if (
    row.fields.checkInTime &&
    row.fields.checkInTime === row.fields.checkOutTime
  )
    hold(row, "operatingTime", "indistinct-check-in-out");
  amenities(row, input.amenities, accommodationAmenities);
  optionalSourceFacts(row, input);
  for (const field of input.conflicts ?? [])
    hold(row, field, "source-detail-conflict");
  return row;
}

function guestCapacity(input) {
  const value =
    typeof input === "string" && /^[1-9]\d{0,9}$/.test(input)
      ? Number(input)
      : input;
  return Number.isInteger(value) && value >= 1 && value <= 2147483647
    ? value
    : null;
}

function guestRoom(input, index) {
  const row = makeRow(input, "R" + (index + 1), true);
  text(row, row.fields, "name", input.name, 100, true);
  const capacity = guestCapacity(input.capacity);
  if (capacity === null)
    invalid(
      row,
      "capacity",
      absent(input.capacity) ? "missing" : "invalid",
      true,
    );
  else {
    row.fieldStates.capacity = "provided";
    row.fields.capacity = capacity;
  }
  const price = input.nightlyPrice;
  const amount = decimal(price?.amount, 10);
  if (price === undefined) invalid(row, "nightlyPrice", "missing", true);
  else if (
    amount === null ||
    price.currency !== "KRW" ||
    !["verified", "simulated"].includes(price.kind) ||
    !opaque(price.evidence)
  )
    invalid(row, "nightlyPrice", "invalid", true);
  else {
    row.fields.nightlyPrice = amount;
    row.fieldStates.nightlyPrice = price.kind;
    row.evidence.price = { currency: price.currency, ref: price.evidence };
  }
  amenities(row, input.amenities, roomAmenities);
  const metadata = {};
  for (const [name, limit] of [
    ["description", 1000],
    ["bedConfiguration", 100],
    ["view", 100],
  ])
    text(row, metadata, name, input.metadata?.[name], limit);
  const area = input.metadata?.areaSquareMeters;
  if (absent(area)) invalid(row, "areaSquareMeters", "missing");
  else {
    const areaValue = decimal(area, 4);
    if (areaValue === null) invalid(row, "areaSquareMeters", "invalid");
    else {
      metadata.areaSquareMeters = areaValue;
      row.fieldStates.areaSquareMeters = "provided";
    }
  }
  if (Object.keys(metadata).length) row.fields.metadata = metadata;
  for (const field of input.conflicts ?? [])
    hold(row, field, "source-detail-conflict");
  return row;
}

function grouped(rows, key) {
  const index = new Map();
  for (const row of rows) {
    const k = key(row);
    if (k !== null) index.set(k, [...(index.get(k) ?? []), row]);
  }
  return index;
}

const identity = (key) => (key ? JSON.stringify(key) : null);
const signature = (row) =>
  stable([
    row.bucket,
    row.fields,
    row.fieldStates,
    row.evidence.districtCode ?? null,
    row.evidence.coordinates ?? null,
    row.evidence.sourceCategory ?? null,
    row.issues,
  ]);

function sameSource(index, conflicts) {
  for (const candidates of index.values()) {
    if (candidates.length < 2) continue;
    const code =
      uniq(candidates.map(signature)).length === 1
        ? "duplicate-source-id"
        : "conflicting-source-id";
    for (const row of candidates) hold(row, "identity", code);
    conflicts.push({ code, records: candidates.map((row) => row.ref) });
  }
}

function tally(rows, bucket) {
  return Object.fromEntries(
    statuses.map((status) => [
      status,
      rows.filter(
        (row) =>
          row.status === status &&
          (bucket === undefined || bucket === row.bucket),
      ).length,
    ]),
  );
}

// Input adapters must establish provenance. This version produces review evidence only.
export function normalizeSynthetic({ accommodations, rooms }) {
  const stays = accommodations.map(lodging);
  const guestRooms = rooms.map(guestRoom);
  const conflicts = [];
  const owners = grouped(stays, (row) => identity(row.key));
  sameSource(owners, conflicts);
  sameSource(
    grouped(guestRooms, (row) => identity(row.key)),
    conflicts,
  );
  const byAddress = grouped(stays, (row) =>
    row.key &&
    row.fields.address &&
    row.evidence.districtCode &&
    row.status !== "excluded"
      ? JSON.stringify([
          row.evidence.districtCode,
          row.fields.address
            .normalize("NFKC")
            .replace(/\s+/gu, " ")
            .toLowerCase(),
        ])
      : null,
  );
  for (const candidates of byAddress.values()) {
    if (uniq(candidates.map((row) => row.key[0])).length < 2) continue;
    for (const row of candidates)
      hold(row, "identity", "cross-source-address-review");
    conflicts.push({
      code: "cross-source-address-review",
      records: candidates.map((row) => row.ref),
    });
  }
  for (const [index, row] of guestRooms.entries()) {
    const input = rooms[index];
    const parents =
      owners.get(identity(keyOf(input.provider, input.contentId))) ?? [];
    if (parents.length === 1) {
      row.bucket = parents[0].bucket;
      if (parents[0].status === "excluded") row.status = "excluded";
    } else if (
      parents.length &&
      uniq(parents.map((p) => p.bucket)).length === 1
    )
      row.bucket = parents[0].bucket;
    if (parents.length !== 1 || parents[0].status !== "valid")
      hold(
        row,
        "accommodation",
        parents.length === 0
          ? "parent-missing"
          : parents.length > 1
            ? "parent-ambiguous"
            : `parent-${parents[0].status}`,
      );
  }
  const issueCounts = {};
  for (const issue of [...stays, ...guestRooms].flatMap((row) => row.issues))
    issueCounts[issue.code] = (issueCounts[issue.code] ?? 0) + 1;
  return {
    version: 1,
    rulesVersion,
    classification: "synthetic",
    publishable: false,
    accommodations: stays,
    rooms: guestRooms,
    report: {
      total: { accommodations: tally(stays), rooms: tally(guestRooms) },
      regions: Object.fromEntries(
        buckets.map((bucket) => [
          bucket,
          {
            accommodations: tally(stays, bucket),
            rooms: tally(guestRooms, bucket),
          },
        ]),
      ),
      reasons: Object.fromEntries(
        Object.entries(issueCounts).sort(([a], [b]) => compareText(a, b)),
      ),
      conflicts,
    },
  };
}
