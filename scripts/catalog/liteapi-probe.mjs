import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const base = "https://api.liteapi.travel/v3.0/data/";
const sandboxKey = /^sand_[A-Za-z0-9-]{24,128}$/;
const responseLimit = 4 * 1024 * 1024;
const textPresent = (value) => typeof value === "string" && value.trim() !== "";
const identifier = (value) =>
  Number.isSafeInteger(value) && value > 0
    ? String(value)
    : typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value)
      ? value
      : null;
const fail = (code, status) => {
  throw new ProbeError(code, status);
};

class ProbeError extends Error {
  constructor(code, status = null) {
    super(code);
    this.status = status;
  }
}

function checkedKey(value) {
  if (typeof value !== "string" || !sandboxKey.test(value.trim()))
    fail("sandbox-key-required");
  return value.trim();
}

export function loadSandboxKey(keyFile, envValue) {
  if (envValue !== undefined) return checkedKey(envValue);
  let value;
  try {
    const stat = lstatSync(keyFile);
    if (!stat.isFile() || stat.size > 256 || realpathSync(keyFile) !== keyFile)
      fail("invalid-key-file");
    value = readFileSync(keyFile, "utf8");
  } catch {
    fail("invalid-key-file");
  }
  return checkedKey(value);
}

async function readData(transport, key, endpoint, params) {
  const url = new URL(endpoint, base);
  url.search = new URLSearchParams(params);
  try {
    const response = await transport(url, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
      headers: { "X-API-Key": key, Accept: "application/json" },
    });
    const status = response.status;
    if (status !== 200) {
      await response.body?.cancel();
      fail(
        {
          401: "authentication-rejected",
          403: "access-denied",
          429: "rate-limited",
        }[status] ?? "http-rejected",
        status,
      );
    }
    if (!response.body) fail("body-missing", status);
    const chunks = [];
    let length = 0;
    for await (const chunk of response.body) {
      length += chunk.length;
      if (length > responseLimit) fail("body-too-large", status);
      chunks.push(Buffer.from(chunk));
    }
    const body = Buffer.concat(chunks).toString("utf8");
    if (body.includes(key)) fail("credential-reflected", status);
    try {
      return JSON.parse(body).data;
    } catch {
      fail("invalid-json", status);
    }
  } catch (error) {
    if (error instanceof ProbeError) throw error;
    fail("transport-failure");
  }
}

const isSeoul = (item) =>
  typeof item?.country === "string" &&
  item.country.trim().toUpperCase() === "KR" &&
  typeof item.city === "string" &&
  item.city.trim().toLowerCase() === "seoul";

function inspectDetail(data, hotel) {
  if (
    !isSeoul(data) ||
    identifier(data.id) !== hotel.id ||
    data.name !== hotel.name ||
    !textPresent(data.address)
  )
    fail("hotel-detail-mismatch", 200);
  if (!Array.isArray(data.rooms) || !data.rooms.length)
    fail("rooms-not-provided", 200);
  const seen = new Set();
  const rooms = data.rooms.map((room) => {
    const id = identifier(room?.id);
    if (
      !id ||
      identifier(room.hotelId) !== hotel.id ||
      !textPresent(room.roomName) ||
      !Number.isSafeInteger(room.maxOccupancy) ||
      room.maxOccupancy < 1
    )
      fail("required-room-fields-invalid", 200);
    if (seen.has(id)) fail("duplicate-room-id", 200);
    seen.add(id);
    return [id, room.roomName, room.maxOccupancy];
  });
  const nonemptyArray = (value) => Array.isArray(value) && value.length > 0;
  const optional = Object.fromEntries(
    Object.entries({
      description: (x) => textPresent(x.description),
      beds: (x) => nonemptyArray(x.bedTypes),
      area: (x) =>
        Number.isFinite(x.roomSizeSquare) &&
        x.roomSizeSquare > 0 &&
        textPresent(x.roomSizeUnit),
      view: (x) => textPresent(x.roomView),
      amenities: (x) => nonemptyArray(x.roomAmenities),
      photos: (x) => nonemptyArray(x.photos),
    }).map(([name, matches]) => [name, data.rooms.filter(matches).length]),
  );
  return {
    roomCount: rooms.length,
    orderedIds: JSON.stringify(rooms.map(([id]) => id)),
    roomsById: JSON.stringify(
      rooms.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    ),
    optional,
    hotelPhotoHints: Array.isArray(data.hotelImages)
      ? data.hotelImages.length
      : 0,
  };
}

export async function probeLiteApi({
  key,
  transport = fetch,
  sleep = delay,
  onVerified,
  sample = 1,
}) {
  const secret = checkedKey(key);
  if (!Number.isInteger(sample) || sample < 1 || sample > 3)
    fail("invalid-sample");
  let requests = 0;
  const take = async (endpoint, params) => {
    if (requests > 0) await sleep(1250);
    requests++;
    return readData(transport, secret, endpoint, params);
  };
  const report = {
    provider: "liteapi",
    environment: "sandbox",
    publishable: false,
  };
  try {
    const hotels = await take("hotels", {
      countryCode: "KR",
      cityName: "Seoul",
      limit: "3",
    });
    report.authHttpStatus = 200;
    if (!Array.isArray(hotels) || hotels.length > 3)
      fail("hotel-list-invalid", 200);
    report.hotelListRows = hotels.length;
    const valid = hotels.filter(
      (x) => isSeoul(x) && identifier(x.id) && textPresent(x.name),
    );
    if (new Set(valid.map((x) => identifier(x.id))).size !== valid.length)
      fail("duplicate-hotel-id", 200);
    report.seoulHotels = valid.length;
    if (valid.length < sample) fail("no-verified-seoul-hotel", 200);
    const selected = valid[sample - 1];
    const hotel = { id: identifier(selected.id), name: selected.name };
    const snapshots = [];
    let source;
    for (let n = 0; n < 3; n++) {
      const detail = await take("hotel", { hotelId: hotel.id });
      snapshots.push(inspectDetail(detail, hotel));
      if (n === 0 && onVerified) source = detail;
    }
    const [first, ...repeats] = snapshots;
    Object.assign(report, {
      detailReads: snapshots.length,
      rooms: first.roomCount,
      optionalRoomFields: first.optional,
      hotelPhotoHints: first.hotelPhotoHints,
      stableRoomIdsNamesAndOccupancy: repeats.every(
        (x) => x.roomsById === first.roomsById,
      ),
      unchangedRoomOrder: repeats.every(
        (x) => x.orderedIds === first.orderedIds,
      ),
    });
    if (!report.stableRoomIdsNamesAndOccupancy)
      fail("room-contract-changed", 200);
    if (onVerified) await onVerified(source);
    return { ...report, requests, status: "passed" };
  } catch (error) {
    return {
      ...report,
      requests,
      status: "blocked",
      reason: error instanceof ProbeError ? error.message : "probe-failure",
      httpStatus: error instanceof ProbeError ? error.status : null,
    };
  }
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  try {
    if (
      process.argv.length !== 3 ||
      process.argv[2] !== "--confirm=sandbox-read-only"
    )
      fail("confirm-sandbox-read-only-required");
    const root = realpathSync(
      fileURLToPath(new URL("../../", import.meta.url)),
    );
    const key = loadSandboxKey(
      join(root, ".local", "catalog-credentials", "liteapi.key"),
      process.env.LITEAPI_API_KEY,
    );
    const report = await probeLiteApi({ key });
    console.log(JSON.stringify(report, null, 2));
    if (report.status !== "passed") process.exitCode = 1;
  } catch (error) {
    console.error(
      error instanceof ProbeError ? error.message : "probe-failure",
    );
    process.exitCode = 1;
  }
}
