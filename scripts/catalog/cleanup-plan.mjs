import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import { sha256 } from "../integration/backup-evidence.mjs";
import { parseInventory, verify } from "../media/relocate.mjs";

const kinds = ["accommodation", "room"];
const classes = ["verified-real", "development", "test-fixture", "unknown"];
const hash = (value) =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const key = (value) =>
  typeof value === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.(jpg|png|webp)$/.test(
    value,
  );
const id = (value) =>
  typeof value === "string" &&
  /^[1-9][0-9]{0,18}$/.test(value) &&
  BigInt(value) <= 9223372036854775807n;
// Opaque, non-secret references to approved external records, never guest or property text.
const ref = (value) =>
  typeof value === "string" &&
  /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,119}$/.test(value);
const count = (value) => Number.isSafeInteger(value) && value >= 0;
const require = (ok, message) => {
  if (!ok) throw new Error(message);
};
const counts = (o, keys) =>
  require(keys.every((k) => count(o[k])), "Invalid inventory count");
const scope = (kind, identifier) => `${kind}:${identifier}`;
const add = (map, k, v) => {
  require(!map.has(k), "Duplicate audit evidence");
  map.set(k, v);
};
const group = (map, k, v) => {
  const values = map.get(k) ?? [];
  values.push(v);
  map.set(k, values);
};
const status = (value) => ["ACTIVE", "INACTIVE"].includes(value);
const catalogText = (text) => text.trim().replaceAll("\r\n", "\n");
export const catalogDigest = (text) => sha256(catalogText(text));
const accommodationCounts = [
  "amenities",
  "bookingPolicies",
  "cancellationPolicies",
  "cancellationFeeRules",
];
const roomCounts = ["amenities", "inventories", "dailyPrices"];
const reservationCounts = [
  "nights",
  "cancellationFeeSnapshots",
  "creationClaims",
  "outbox",
  "ledger",
];
const exceptions = ["unassignedClaims", "unmatchedOutbox", "unmatchedLedger"];

// All inputs describe the same frozen, verified pair; no DB connection or file writes.
export function buildCleanupPlan(
  review,
  backup,
  mediaText,
  catalog,
  mediaInventory,
  mediaRoot,
) {
  require(review?.version === 1 &&
    ["synthetic", "isolated-restore"].includes(review.environment) &&
    [
      review.owner,
      review.sourceRef,
      review.restoreRef,
      review.database,
      review.backupId,
    ].every(ref) &&
    review.sourceRef !== review.restoreRef &&
    Array.isArray(review.provenance) &&
    Array.isArray(
      review.targets,
    ), "Require an explicitly owned, separate restore scope and backup reference");
  require(backup?.version === 1 &&
    [4, 5, 6].includes(backup.checkpoint?.schema) &&
    typeof backup.capturedAt === "string" &&
    Number.isFinite(Date.parse(backup.capturedAt)) &&
    [
      backup.sqlSha256,
      backup.mediaSha256,
      backup.checkpointSha256,
      review.catalogSha256,
    ].every(hash) &&
    review.restoredSqlSha256 === backup.sqlSha256 &&
    review.checkpointSha256 === backup.checkpointSha256 &&
    backup.mediaSha256 === sha256(mediaText) &&
    backup.checkpointSha256 === sha256(JSON.stringify(backup.checkpoint)) &&
    (backup.checkpoint.catalogSha256 === undefined ||
      backup.checkpoint.catalogSha256 === review.catalogSha256) &&
    review.catalogSha256 ===
      catalogDigest(
        catalog,
      ), "Audit inputs do not match the reviewed backup and restore evidence");
  const [header, ...rows] = catalogText(catalog)
    .split("\n")
    .map((line) => JSON.parse(line));
  require(header?.kind === "inventory" &&
    header.version === 1 &&
    header.database === review.database &&
    JSON.parse(mediaInventory.trim().split(/\r?\n/, 1)[0]).database ===
      review.database, "Inventory database differs from the reviewed restore");
  counts(header, [
    "accommodations",
    "rooms",
    "reservations",
    "media",
    ...exceptions,
  ]);
  const manifest = JSON.parse(mediaText);
  const inventory = parseInventory(mediaInventory);
  verify(inventory, mediaRoot, manifest);
  require(Array.isArray(manifest.orphans) &&
    manifest.orphans.every(
      (k) => key(k) && !inventory.live.has(k) && !inventory.pending.has(k),
    ) &&
    new Set(manifest.orphans).size === manifest.orphans.length &&
    count(
      manifest.unexpectedEntries,
    ), "Invalid exclusions in the paired Media manifest");
  const conflicts = Object.fromEntries(exceptions.map((k) => [k, header[k]]));
  conflicts.unexpectedMediaEntries = manifest.unexpectedEntries;
  const unresolved = Object.values(conflicts).some(Boolean);

  const accommodations = new Map(),
    rooms = new Map(),
    reservations = new Map(),
    media = new Map();
  const mediaIds = new Set();
  for (const row of rows) {
    require(row && id(row.id), "Invalid inventory ID");
    switch (row.kind) {
      case "accommodation":
        require(status(row.status), "Invalid accommodation status");
        counts(row, accommodationCounts);
        add(accommodations, row.id, row);
        break;
      case "room":
        require(id(row.accommodationId) &&
          status(row.status), "Invalid room owner/status");
        counts(row, roomCounts);
        add(rooms, row.id, row);
        break;
      case "reservation":
        require(id(row.roomId), "Invalid reservation owner");
        counts(row, reservationCounts);
        add(reservations, row.id, row);
        break;
      case "media":
        require(key(row.key) &&
          !mediaIds.has(row.id) &&
          ((id(row.accommodationId) && row.roomId === null) ||
            (id(row.roomId) &&
              row.accommodationId === null)), "Invalid Media owner/ID");
        mediaIds.add(row.id);
        add(media, row.key, row);
        break;
      default:
        throw new Error("Unexpected inventory row");
    }
  }
  require(accommodations.size === header.accommodations &&
    rooms.size === header.rooms &&
    reservations.size === header.reservations &&
    media.size === header.media &&
    media.size === inventory.live.size &&
    [...media.keys()].every((k) =>
      inventory.live.has(k),
    ), "Incomplete catalog export or Media key mismatch");
  const roomsByAccommodation = new Map(),
    bookingsByRoom = new Map(),
    mediaByOwner = new Map();
  for (const room of rooms.values()) {
    require(accommodations.has(
      room.accommodationId,
    ), "Room has missing accommodation owner");
    group(roomsByAccommodation, room.accommodationId, room);
  }
  for (const booking of reservations.values()) {
    require(rooms.has(booking.roomId), "Reservation has missing room owner");
    group(bookingsByRoom, booking.roomId, booking);
  }
  const owners = { accommodation: accommodations, room: rooms };
  for (const row of media.values()) {
    const kind = row.roomId === null ? "accommodation" : "room";
    const owner = row.roomId ?? row.accommodationId;
    require(owners[kind].has(owner), "Media has missing owner");
    group(mediaByOwner, scope(kind, owner), row);
  }
  const approvals = new Map(),
    selected = new Map();
  for (const entry of [...review.provenance, ...review.targets])
    require(entry &&
      kinds.includes(entry.kind) &&
      id(entry.id), "Use explicit accommodation/room IDs");
  for (const entry of review.provenance) {
    require(classes.includes(entry.classification) &&
      ref(entry.evidence), "Invalid provenance evidence");
    add(approvals, scope(entry.kind, entry.id), entry);
  }
  for (const target of review.targets)
    add(selected, scope(target.kind, target.id), target);
  // Stale provenance invalidates the review, even if the row was not selected.
  for (const entry of approvals.values())
    require(owners[entry.kind].has(
      entry.id,
    ), "Provenance refers to a missing row");

  const classified = (k) => approvals.get(k)?.classification ?? "unknown";
  const totals = Object.fromEntries(
    classes.map((c) => [c, { accommodations: 0, rooms: 0 }]),
  );
  for (const kind of kinds)
    for (const rowId of owners[kind].keys())
      totals[classified(scope(kind, rowId))][
        kind === "room" ? "rooms" : "accommodations"
      ]++;

  const sum = (items, fields) =>
    Object.fromEntries(
      fields.map((f) => [f, items.reduce((total, item) => total + item[f], 0)]),
    );
  const targets = [...selected.entries()].map(([k, { kind, id }]) => {
    const row = owners[kind].get(id);
    if (!row)
      return {
        kind,
        id,
        decision: "preserve",
        reasons: ["target-not-found"],
        counts: null,
      };
    const isRoom = kind === "room";
    const children = isRoom ? [row] : (roomsByAccommodation.get(id) ?? []);
    const bookings = children.flatMap((r) => bookingsByRoom.get(r.id) ?? []);
    const linkedMedia = [
      ...(isRoom ? [] : (mediaByOwner.get(k) ?? [])),
      ...children.flatMap((r) => mediaByOwner.get(scope("room", r.id)) ?? []),
    ];
    const classification = classified(k);
    const reasons = [];
    if (classification !== "development")
      reasons.push(`provenance-${classification}`);
    if (
      !isRoom &&
      children.some((r) => classified(scope("room", r.id)) !== "development")
    )
      reasons.push("descendant-provenance-not-development");
    if (bookings.length) reasons.push("reservation-history");
    if (linkedMedia.some((m) => inventory.pending.has(m.key)))
      reasons.push("live-pending-media-overlap");
    if (unresolved) reasons.push("unresolved-global-references-or-files");
    if (row.status === "INACTIVE") reasons.push("already-inactive");
    return {
      kind,
      id,
      status: row.status,
      classification,
      evidence: approvals.get(k)?.evidence ?? null,
      decision: reasons.length ? "preserve" : "review-deactivate",
      reasons: reasons.length
        ? reasons
        : ["explicit-development-id-without-reservation-history"],
      references: {
        accommodationId: isRoom ? row.accommodationId : id,
        roomIds: children.map((r) => r.id),
        reservationIds: bookings.map((r) => r.id),
        mediaIds: linkedMedia.map((m) => m.id),
      },
      counts: {
        accommodations: isRoom ? 0 : 1,
        rooms: children.length,
        ...sum(
          isRoom ? [] : [row],
          accommodationCounts.filter((f) => f !== "amenities"),
        ),
        accommodationAmenities: isRoom ? 0 : row.amenities,
        roomAmenities: sum(children, ["amenities"]).amenities,
        ...sum(
          children,
          roomCounts.filter((f) => f !== "amenities"),
        ),
        reservations: bookings.length,
        ...sum(bookings, reservationCounts),
        mediaRows: linkedMedia.length,
        pairedLiveFiles: linkedMedia.length, // verified against #382 manifest and restored bytes
        overlappingCleanupIntents: linkedMedia.filter((m) =>
          inventory.pending.has(m.key),
        ).length,
      },
    };
  });
  return {
    mode: "read-only-dry-run",
    environment: review.environment,
    owner: review.owner,
    sourceRef: review.sourceRef,
    restoreRef: review.restoreRef,
    database: review.database,
    backupId: review.backupId,
    capturedAt: backup.capturedAt,
    checkpointSha256: backup.checkpointSha256,
    classifications: totals,
    conflicts,
    targets,
    media: {
      verifiedFiles: manifest.entries.length,
      pendingIntents: inventory.pending.size,
      absentPendingFiles: manifest.absentPending.length,
      sourceOrphanFiles: manifest.orphans.length,
      sourceOrphans: manifest.orphans.map((key) => ({
        key,
        decision: "review-isolate",
        reason: "no-live-or-pending-reference-at-backup",
      })),
    },
  };
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  try {
    const [flag, ...paths] = process.argv.slice(2);
    require(flag === "--confirm=offline-restore" &&
      paths.length === 6 &&
      paths.every(
        isAbsolute,
      ), "Usage: cleanup-plan.mjs --confirm=offline-restore <review.json> <backup.json> <media.json> <catalog.jsonl> <db-media.jsonl> <restored-media-root> (absolute paths)");
    const [review, backup, media, catalog, inventory] = paths
      .slice(0, 5)
      .map((p) => readFileSync(p, "utf8"));
    console.log(
      JSON.stringify(
        buildCleanupPlan(
          JSON.parse(review),
          JSON.parse(backup),
          media,
          catalog,
          inventory,
          paths[5],
        ),
        null,
        2,
      ),
    );
  } catch (error) {
    console.error(
      error instanceof SyntaxError
        ? "Invalid audit JSON"
        : error.code
          ? `Audit I/O failed (${error.code})`
          : error.message,
    );
    process.exitCode = 1;
  }
}
