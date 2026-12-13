import { createHash } from "node:crypto";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { atomicManifest, localDirectory } from "./collect-raw.mjs";
import { loadSandboxKey, probeLiteApi } from "./liteapi-probe.mjs";

const classification = "liteapi-isolated-text-pilot";
const approval = "project-owner-reported-provider-email";
const districts = Object.fromEntries(
  "Dobong:도봉구,Dongdaemun:동대문구,Dongjak:동작구,Eunpyeong:은평구,Gangbuk:강북구,Gangdong:강동구,Gangnam:강남구,Gangseo:강서구,Geumcheon:금천구,Guro:구로구,Gwanak:관악구,Gwangjin:광진구,Jongno:종로구,Jung:중구,Jungnang:중랑구,Mapo:마포구,Nowon:노원구,Seocho:서초구,Seodaemun:서대문구,Seongbuk:성북구,Seongdong:성동구,Songpa:송파구,Yangcheon:양천구,Yeongdeungpo:영등포구,Yongsan:용산구"
    .toLowerCase()
    .split(",")
    .map((row) => row.split(":")),
);
const jsonBytes = (value) => JSON.stringify(value, null, 2) + "\n";
const sha = (value) => createHash("sha256").update(value).digest("hex");

// Only unambiguous static times. Range, policy prose and any missing endpoint are held.
export function exactLocalTime(value) {
  const source = typeof value === "string" ? value.trim() : "";
  const twelve = /^(0?[1-9]|1[0-2]):([0-5]\d)\s*(AM|PM)$/i.exec(source);
  if (twelve) {
    const hour =
      (Number(twelve[1]) % 12) + (twelve[3].toUpperCase() === "PM" ? 12 : 0);
    return `${String(hour).padStart(2, "0")}:${twelve[2]}:00`;
  }
  const twentyFour = /^([01]\d|2[0-3]):([0-5]\d)(?::00)?$/.exec(source);
  return twentyFour ? `${twentyFour[1]}:${twentyFour[2]}:00` : null;
}

function shortText(value, max) {
  if (typeof value !== "string") return null;
  const text = value.trim().normalize("NFC");
  return text.length > 0 &&
    text.length <= max &&
    !/[<>]|https?:\/\/|\b\S+@\S+\b/i.test(text)
    ? text
    : null;
}

function plainDescription(value) {
  if (typeof value !== "string" || value.length > 8000) return null;
  const plain = value
    .replace(/<\/?(?:p|br|b|strong|i|em|ul|ol|li)\s*\/?>/gi, " ")
    .replace(
      /&(?:amp|quot|apos|nbsp|#39);/gi,
      (entity) =>
        ({
          "&amp;": "&",
          "&quot;": '"',
          "&apos;": "'",
          "&nbsp;": " ",
          "&#39;": "'",
        })[entity.toLowerCase()],
    )
    .replace(/\s+/gu, " ");
  if (/&(?:[a-z][a-z0-9]+|#\w+);/i.test(plain)) return null;
  return shortText(plain, 1000);
}

// This accepts only the already identity-checked LiteAPI detail, never a generic upstream response.
export function projectPilot(detail) {
  const address = shortText(detail.address, 255);
  const matches = new Set(
    Array.from(
      (address ?? "").matchAll(/\b([a-z]+)-gu\b/gi),
      ([, district]) => districts[district.toLowerCase()] ?? null,
    ),
  );
  const region = matches.size === 1 ? [...matches][0] : null;
  const checkInTime = exactLocalTime(
    detail.checkinCheckoutTimes?.checkin_start,
  );
  const checkOutTime = exactLocalTime(detail.checkinCheckoutTimes?.checkout);
  const name = shortText(detail.name, 100);
  const description = plainDescription(detail.hotelDescription);
  const blockers = [
    [name, "unusable-stay-name"],
    [description, "unusable-stay-description"],
    [address, "unusable-stay-address"],
    [region, "district-not-unambiguous"],
    [
      checkInTime && checkOutTime && checkInTime !== checkOutTime,
      "unusable-operating-times",
    ],
  ]
    .filter(([valid]) => !valid)
    .map(([, code]) => code);
  const stayId = String(detail.id);
  const rooms = detail.rooms.slice(0, 20).flatMap((room) => {
    const roomName = shortText(room.roomName, 100);
    return roomName
      ? [{ id: String(room.id), name: roomName, capacity: room.maxOccupancy }]
      : [];
  });
  if (!rooms.length) blockers.push("no-pilot-rooms");
  const fields = {
    name,
    description,
    address,
    region,
    checkInTime,
    checkOutTime,
    country: "대한민국",
    city: "서울",
    timeZone: "Asia/Seoul",
  };
  const raw = {
    classification,
    publishable: false,
    source: "liteapi",
    hotel: {
      id: stayId,
      country: "KR",
      city: "Seoul",
      name,
      description,
      address,
      checkin_start: checkInTime
        ? detail.checkinCheckoutTimes.checkin_start.trim()
        : null,
      checkout: checkOutTime
        ? detail.checkinCheckoutTimes.checkout.trim()
        : null,
    },
    rooms,
  };
  const normalized = {
    classification,
    publishable: false,
    source: "liteapi",
    scope: "isolated-text-review-only",
    accommodations: [
      {
        key: ["liteapi", stayId],
        status: blockers.length ? "held" : "reviewable",
        fields,
      },
    ],
    rooms: rooms.map(({ id, ...fields }) => ({
      key: ["liteapi", stayId, id],
      status: blockers.length ? "held" : "reviewable",
      fields,
    })),
  };
  return { raw, normalized, blockers, roomsObserved: detail.rooms.length };
}

function writePilot(parent, projection, sample) {
  const folder = mkdtempSync(join(localDirectory(parent), "pilot-"));
  const raw = jsonBytes(projection.raw);
  const normalized = jsonBytes(projection.normalized);
  const write = (name, data) =>
    writeFileSync(join(folder, name), data, {
      flag: "wx",
      mode: 0o600,
      flush: true,
    });
  write("raw.json", raw);
  write("normalized.json", normalized);
  atomicManifest(join(folder, "manifest.json"), {
    version: 1,
    classification,
    publishable: false,
    approvalBasis: approval,
    collectedAt: new Date().toISOString(),
    sourceContract: "liteapi-v3.0",
    sourceEndpoints: [
      "https://api.liteapi.travel/v3.0/data/hotels",
      "https://api.liteapi.travel/v3.0/data/hotel",
    ],
    scope: { country: "KR", city: "Seoul", sample, detailReads: 3 },
    rawSha256: sha(raw),
    normalizedSha256: sha(normalized),
    counts: {
      roomsObserved: projection.roomsObserved,
      roomsRetained: projection.raw.rooms.length,
    },
    blockers: projection.blockers,
  });
  return folder;
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  try {
    const args = process.argv.slice(2);
    const sample = /^--sample=([1-3])$/.exec(args[1] ?? "--sample=1");
    if (
      args.length > 2 ||
      !sample ||
      args[0] !== "--confirm=provider-approved-local-text"
    )
      throw Error();
    const root = realpathSync(
      fileURLToPath(new URL("../../", import.meta.url)),
    );
    const local = localDirectory(join(root, ".local"));
    const key = loadSandboxKey(
      join(local, "catalog-credentials", "liteapi.key"),
      process.env.LITEAPI_API_KEY,
    );
    let pilot;
    const report = await probeLiteApi({
      key,
      sample: Number(sample[1]),
      onVerified: (detail) => {
        pilot = projectPilot(detail);
      },
    });
    if (report.status !== "passed") {
      console.error(JSON.stringify(report));
      process.exitCode = 1;
    } else {
      const folder = writePilot(
        join(local, "catalog-liteapi-pilot"),
        pilot,
        Number(sample[1]),
      );
      console.log(
        JSON.stringify({
          status: pilot.blockers.length ? "held" : "ready-for-review",
          publishable: false,
          roomsObserved: pilot.roomsObserved,
          roomsRetained: pilot.raw.rooms.length,
          blockers: pilot.blockers,
          manifest: relative(root, join(folder, "manifest.json")),
        }),
      );
      if (pilot.blockers.length) process.exitCode = 2;
    }
  } catch {
    console.error("liteapi-text-pilot-refused");
    process.exitCode = 1;
  }
}
