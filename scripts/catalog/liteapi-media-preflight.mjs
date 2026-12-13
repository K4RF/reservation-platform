import { realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readLiteApiPilot } from "../integration/catalog-liteapi-pilot.mjs";
import { loadSandboxKey, probeLiteApi } from "./liteapi-probe.mjs";

const rightsField =
  /^(?:author|photographer|creator|credit|rights|copyright|licen[sc]e|licenseUrl|reencodeAllowed|resizeAllowed|cropAllowed|storageAllowed|publishAllowed)$/i;
const id = (value) =>
  typeof value === "string" || Number.isSafeInteger(value)
    ? String(value)
    : null;

function httpsHint(value) {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

// Association in a provider response is a hint, not a verified photo/owner
// match. This program does not read evidence files or access image hosts.
export function inspectPhotoHints(pilot, detail) {
  const hotel = pilot.stay.key[1];
  const expected = new Set(pilot.rooms.map((room) => room.key[2]));
  const matched = new Set();
  if (
    id(detail?.id) !== hotel ||
    !Array.isArray(detail.rooms) ||
    expected.size !== pilot.rooms.length ||
    detail.rooms.length !== expected.size
  )
    throw Error("pilot-owner-set-mismatch");
  for (const room of detail.rooms) {
    const roomId = id(room?.id);
    if (
      id(room?.hotelId) !== hotel ||
      !expected.has(roomId) ||
      matched.has(roomId)
    )
      throw Error("pilot-owner-set-mismatch");
    matched.add(roomId);
  }
  const hints = (value) => (Array.isArray(value) ? value : []);
  const byUrl = new Map();
  const counts = () => ({
    hints: 0,
    httpsHints: 0,
    withPossibleRightsFields: 0,
  });
  const stayPhotos = counts(),
    roomPhotos = counts();
  const inspect = (owner, images, total) => {
    for (const image of images) {
      total.hints++;
      if (
        Object.entries(image ?? {}).some(
          ([name, value]) =>
            rightsField.test(name) &&
            (typeof value === "boolean" ||
              (typeof value === "string" && value.trim())),
        )
      )
        total.withPossibleRightsFields++;
      if (!httpsHint(image?.url)) continue;
      total.httpsHints++;
      const owners = byUrl.get(image.url) ?? new Set();
      owners.add(owner);
      byUrl.set(image.url, owners);
    }
  };
  inspect("stay:" + hotel, hints(detail.hotelImages), stayPhotos);
  for (const room of detail.rooms)
    inspect("room:" + id(room.id), hints(room.photos), roomPhotos);
  return {
    status: "held-for-file-review",
    roomsMatchedToPilot: matched.size,
    stayPhotos,
    roomPhotos,
    exactUrlsWithMultipleOwners: [...byUrl.values()].filter(
      (owners) => owners.size > 1,
    ).length,
    eligibleForUpload: 0,
    downloaded: 0,
  };
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  try {
    const [pilotId, confirmation] = process.argv.slice(2);
    if (process.argv.length !== 4 || confirmation !== "--confirm=metadata-only")
      throw Error("metadata-confirmation-required");
    const root = realpathSync(
      fileURLToPath(new URL("../../", import.meta.url)),
    );
    const local = realpathSync(join(root, ".local"));
    if (local !== join(root, ".local")) throw Error("unsafe-local-directory");
    const pilot = readLiteApiPilot(local, pilotId);
    if (![1, 2, 3].includes(pilot.sample)) throw Error("invalid-pilot-sample");
    const key = loadSandboxKey(
      join(local, "catalog-credentials", "liteapi.key"),
      process.env.LITEAPI_API_KEY,
    );
    let photoReport,
      mismatch = false;
    const probe = await probeLiteApi({
      key,
      sample: pilot.sample,
      onVerified: (detail) => {
        try {
          photoReport = inspectPhotoHints(pilot, detail);
        } catch {
          mismatch = true;
        }
      },
    });
    if (!photoReport || probe.status !== "passed") {
      console.error(
        mismatch
          ? "pilot-owner-set-mismatch"
          : "liteapi-metadata-probe-refused",
      );
      process.exitCode = 1;
    } else {
      console.log(JSON.stringify(photoReport, null, 2));
      process.exitCode = 2; // Metadata checked, no file-specific approvals were evaluated.
    }
  } catch {
    console.error("liteapi-media-preflight-refused");
    process.exitCode = 1;
  }
}
