import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stays } from "../../portfolio/catalog-snapshot.mjs";
import { readSnapshotRights } from "../../portfolio/rights-audit.mjs";
import { normalizeSynthetic } from "../catalog/normalize-rules.mjs";
import { parseInventory, stage, verify } from "../media/relocate.mjs";
import { seal, sha256, verifySeal } from "./backup-evidence.mjs";
import { dumpIsolatedDemo } from "./liteapi-catalog-performance.mjs";
import { picture } from "./smoke.mjs";

const repository = fileURLToPath(new URL("../../", import.meta.url));
const provider = "portfolio-fixture-430";
const locations = {
  "tide-house": ["50", "130"],
  "pine-house": ["51", "150"],
  "courtyard-stay": ["11", "110"],
};
const simulation = { base: "100000", daily: "90000", quantity: 2, days: 180 };
const source =
  "Reservation Platform synthetic pixel fixture (not a property photo)";
const rightsRecord =
  "Isolated rehearsal only. Not provider data, not a real property photo, no dynamic publication approval.";
const inventorySql = readFileSync(
  new URL("../media/inventory.sql", import.meta.url),
  "utf8",
);

// A deliberately isolated projection of exactly the project-authored copy.
// Location codes, address placeholders, operating hours and price are demo
// configuration, not inferred real-world property information.
export function createPortfolioFixture() {
  const { report, ...dataset } = normalizeSynthetic({
    accommodations: stays.map((stay) => ({
      provider,
      contentId: stay.id,
      name: stay.name,
      description: stay.description,
      address: "가상 숙소 주소 (실제 주소 아님)",
      location: {
        provinceCode: locations[stay.id][0],
        districtCode: locations[stay.id][1],
      },
      checkInTime: "15:00",
      checkOutTime: "11:00",
    })),
    rooms: stays.map((stay) => ({
      provider,
      contentId: stay.id,
      roomId: "demo-room",
      name: stay.room,
      capacity: stay.capacity,
      nightlyPrice: {
        amount: simulation.base,
        currency: "KRW",
        kind: "simulated",
        evidence: "portfolio-fictional-fixture-price",
      },
    })),
  });
  assert.equal(dataset.classification, "synthetic");
  assert.equal(dataset.publishable, false);
  assert.deepEqual(report.total, {
    accommodations: { valid: 3, held: 0, excluded: 0 },
    rooms: { valid: 3, held: 0, excluded: 0 },
  });
  return dataset;
}

// Only invoked by integration/run.mjs after its V6/token/loopback checks. The
// backup and Media paths are owned by that runner; no existing stack is used.
export async function verifyPortfolioDemo({
  sql,
  compose,
  schema,
  local,
  scratch,
  mediaRoot,
  apiOrigin,
  cli,
  demo,
  startBackend,
  stopBackend,
  newRestoreEnvironment,
  seedGuard,
}) {
  assert.equal(apiOrigin, "http://127.0.0.1:18099");
  assert.equal(sql("SELECT DATABASE()"), "reservation_integration");
  const { review: rights, rightsSha256 } = await readSnapshotRights(repository);
  const dataset = createPortfolioFixture();
  const bytes = JSON.stringify(dataset),
    datasetSha256 = sha256(bytes);
  const folder = join(scratch, "portfolio-fixture");
  mkdirSync(folder, { mode: 0o700 });
  const save = (path, content) =>
    writeFileSync(path, content, { flag: "wx", mode: 0o600 });
  const review = join(folder, "review.json");
  save(join(folder, "normalized.json"), bytes);
  save(
    review,
    JSON.stringify({
      version: 1,
      revision: 1,
      classification: "synthetic",
      normalizedSha256: datasetSha256,
    }),
  );
  const count = (table) => Number(sql(`SELECT COUNT(*) FROM ${table}`));
  const checkTables = (tables) =>
    sql(`CHECKSUM TABLE ${tables.join(",")} EXTENDED`);
  const accountTables = [
    "members",
    "social_accounts",
    "reservations",
    "reservation_nights",
    "reservation_creation_claims",
    "reservation_outbox_events",
    "processed_reservation_events",
  ];
  const beforeImport = checkTables([
    ...accountTables,
    "accommodations",
    "rooms",
    "room_daily_prices",
    "room_inventories",
    "catalog_media",
    "catalog_import_runs",
  ]);
  const protectedBefore = checkTables(accountTables);
  const mapping = () =>
    sql(
      "SELECT entity_kind,external_key,COALESCE(accommodation_id,room_id),applied_sha256 FROM catalog_import_mappings ORDER BY entity_kind,external_key",
    );
  const plan = async (target) => {
    const result = await cli(["plan", review], target);
    assert.equal(result.code, 0, `Own-demo plan refused: ${result.error}`);
    assert.equal(result.value.datasetHash, datasetSha256);
    return result.value;
  };
  const apply = (preview, target, steps = 6) =>
    cli(["apply", review, preview.planHash, String(steps)], target);
  const preview = await plan();
  assert.deepEqual(preview.counts, { CREATE: 6 });
  assert.equal(
    beforeImport,
    checkTables([
      ...accountTables,
      "accommodations",
      "rooms",
      "room_daily_prices",
      "room_inventories",
      "catalog_media",
      "catalog_import_runs",
    ]),
  );
  assert.equal(readdirSync(mediaRoot).length, 0);
  const paused = await apply(preview, undefined, 1);
  assert.equal(paused.code, 2);
  assert.equal(paused.value.nextIndex, 1);
  const completed = await apply(await plan());
  assert.equal(completed.code, 0, completed.error);
  assert.equal(completed.value.created, 6);
  assert.equal(count("accommodations"), 3);
  assert.equal(count("rooms"), 3);
  assert.equal(count("catalog_import_mappings"), 6);
  const mappings = mapping();
  const mappedIds = new Map(
    mappings.split(/\r?\n/).map((line) => {
      const [kind, key, internal] = line.split("\t");
      assert.ok(Number.isSafeInteger(Number(internal)) && Number(internal) > 0);
      return [`${kind}:${key}`, Number(internal)];
    }),
  );
  const stayId = (stay) => mappedIds.get(`ACCOMMODATION:${stay.id}`);
  const roomId = (stay) => mappedIds.get(`ROOM:${stay.id}/demo-room`);
  async function replayImport(target) {
    const p = await plan(target);
    assert.equal(p.resumeAt, 6);
    assert.deepEqual(p.decisions, []);
    const repeated = await apply(p, target);
    assert.equal(repeated.code, 0);
    assert.deepEqual(repeated.value, completed.value);
    assert.equal(mapping(), mappings);
    assert.equal(count("catalog_import_runs"), 1);
  }
  await replayImport();
  assert.equal(checkTables(accountTables), protectedBefore);
  console.log(
    "PASS #430 fictional source: read-only plan, resume and six stable mappings, repeated import no-op",
  );

  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    dateStyle: "short",
  }).format(new Date());
  assert.match(day, /^\d{4}-\d{2}-\d{2}$/);
  const night = (offset) =>
    new Date(Date.parse(day + "T00:00:00Z") + offset * 86400000)
      .toISOString()
      .slice(0, 10);
  const demoFiles = [];
  const inspectDemo = async (file, target) => {
    const result = await demo(["plan", review, file], target);
    assert.equal(
      result.code,
      0,
      `Own-demo inventory plan refused: ${result.error}`,
    );
    return result.value;
  };
  for (const [index, stay] of stays.entries()) {
    const file = join(folder, `demo-${index}.json`);
    save(
      file,
      JSON.stringify({
        version: 1,
        classification: "synthetic-demo",
        roomKey: [provider, stay.id, "demo-room"],
        firstNight: day,
        nights: simulation.days,
        basePrice: simulation.base,
        dailyPrice: simulation.daily,
        quantity: simulation.quantity,
        bookingPolicy: false,
      }),
    );
    demoFiles.push(file);
    const p = await inspectDemo(file);
    assert.equal(p.roomId, roomId(stay));
    assert.equal(p.accommodationId, stayId(stay));
    assert.equal(p.priceDates.length, simulation.days);
    assert.equal(p.inventoryDates.length, simulation.days);
    assert.equal(count("room_daily_prices"), index * simulation.days);
    assert.equal(count("room_inventories"), index * simulation.days);
    assert.equal((await demo(["apply", review, file, p.planHash])).code, 0);
    const noOp = await inspectDemo(file);
    assert.deepEqual(noOp.priceDates, []);
    assert.deepEqual(noOp.inventoryDates, []);
    assert.equal((await demo(["apply", review, file, noOp.planHash])).code, 0);
    assert.equal(count("catalog_demo_batches"), index + 1);
  }
  const total = stays.length * simulation.days;
  function verifyInventory() {
    assert.equal(count("room_daily_prices"), total);
    assert.equal(count("room_inventories"), total);
    assert.equal(count("catalog_demo_batches"), stays.length);
    for (const [table, date, bad] of [
      ["room_daily_prices", "stay_date", "nightly_price<>90000"],
      [
        "room_inventories",
        "inventory_date",
        "total_quantity<>2 OR reserved_quantity<>0 OR sale_status<>'OPEN'",
      ],
    ]) {
      assert.equal(
        Number(
          sql(
            `SELECT COUNT(*) FROM (SELECT room_id FROM ${table} GROUP BY room_id HAVING COUNT(*)=180 AND MIN(${date})='${day}' AND MAX(${date})='${night(179)}' AND SUM(${bad})=0) covered`,
          ),
        ),
        stays.length,
      );
    }
    assert.equal(count("accommodation_booking_policies"), 0);
  }
  verifyInventory();
  assert.equal(checkTables(accountTables), protectedBefore);
  console.log(
    `PASS #430 180-night simulated inventory: ${total} prices and ${total} inventory rows, no reservation or policy`,
  );

  const account = {
    email: "portfolio-430-fixture@example.test",
    password: randomBytes(20).toString("hex"),
  };
  let token;
  async function req(
    path,
    {
      method = "GET",
      json,
      form,
      auth = false,
      expected = 200,
      headers = {},
    } = {},
  ) {
    const response = await fetch(`${apiOrigin}/api/v1${path}`, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: {
        ...headers,
        ...(json !== undefined && { "Content-Type": "application/json" }),
        ...(auth && { Authorization: `Bearer ${token}` }),
      },
      body: form ?? (json !== undefined ? JSON.stringify(json) : undefined),
    });
    assert.equal(response.status, expected, `${method} ${path.split("?")[0]}`);
    const image = response.headers.get("content-type")?.startsWith("image/");
    return {
      headers: response.headers,
      body: image
        ? Buffer.from(await response.arrayBuffer())
        : await response.json(),
    };
  }
  const user = (
    await req("/members", { method: "POST", json: account, expected: 201 })
  ).body;
  assert.ok(Number.isSafeInteger(user.memberId) && user.memberId > 0);
  assert.equal(
    sql(
      `UPDATE members SET role='ADMIN' WHERE id=${user.memberId} AND email='portfolio-430-fixture@example.test' AND role='USER'; SELECT ROW_COUNT();`,
    ),
    "1",
  );
  async function login() {
    token = (await req("/auth/login", { method: "POST", json: account })).body
      .accessToken;
    assert.ok(token);
  }
  await login();
  const owners = [
    `/accommodations/${stayId(stays[0])}`,
    `/rooms/${roomId(stays[0])}`,
  ];
  const mediaEvidence = [];
  for (const owner of owners) {
    const albumPath = owner + "/media";
    const album = await req(albumPath, { auth: true });
    assert.deepEqual(album.body.images, []);
    const parts = new FormData();
    parts.append(
      "file",
      new Blob([picture], { type: "image/png" }),
      "fixture.png",
    );
    parts.append(
      "metadata",
      new Blob(
        [
          JSON.stringify({
            altText: "격리 검증용 색상 예시 (실제 숙소 사진 아님)",
            source,
            rightsRecord,
          }),
        ],
        { type: "application/json" },
      ),
    );
    await req(albumPath, {
      method: "POST",
      form: parts,
      auth: true,
      expected: 201,
      headers: { "If-Match": album.headers.get("etag") },
    });
    const current = (await req(albumPath, { auth: true })).body.images;
    assert.equal(current.length, 1);
    assert.equal(current[0].source, source);
    assert.equal(current[0].rightsRecord, rightsRecord);
    const detail = (await req(owner)).body;
    const mediaId = detail.representativeImage.mediaId;
    assert.ok(Number.isSafeInteger(mediaId));
    const content = await req(`/media/${mediaId}/content`);
    assert.equal(content.headers.get("content-type"), "image/png");
    mediaEvidence.push({ owner, mediaId, sha256: sha256(content.body) });
  }
  async function verifyHttp() {
    assert.equal(
      (await req("/accommodations?status=ACTIVE")).body.totalElements,
      0,
    );
    for (const stay of stays) {
      const hotel = (await req(`/accommodations/${stayId(stay)}`)).body;
      const room = (await req(`/rooms/${roomId(stay)}`)).body;
      assert.equal(hotel.name, stay.name);
      assert.equal(hotel.status, "INACTIVE");
      assert.equal(room.name, stay.room);
      assert.equal(room.capacity, stay.capacity);
      assert.equal(room.status, "INACTIVE");
      assert.equal(room.accommodationId, stayId(stay));
      assert.equal(hotel.images.length, stay === stays[0] ? 1 : 0);
      assert.equal(room.images.length, stay === stays[0] ? 1 : 0);
      const last = (await req(`/rooms/${roomId(stay)}/prices/${night(179)}`))
        .body;
      assert.equal(last.nightlyPrice, Number(simulation.daily));
      assert.equal(last.source, "DAILY");
    }
    for (const file of mediaEvidence) {
      const detail = (await req(file.owner)).body;
      assert.equal(detail.representativeImage.mediaId, file.mediaId);
      assert.ok(
        !("rightsRecord" in detail.representativeImage) &&
          !("source" in detail.representativeImage),
      );
      assert.equal(
        sha256((await req(`/media/${file.mediaId}/content`)).body),
        file.sha256,
      );
      const album = (await req(file.owner + "/media", { auth: true })).body
        .images;
      assert.equal(album.length, 1);
      assert.equal(album[0].source, source);
      assert.equal(album[0].rightsRecord, rightsRecord);
    }
  }
  await verifyHttp();
  assert.equal(count("catalog_media"), 2);
  assert.equal(count("reservations"), 0);
  console.log(
    "PASS #430 isolated Media: exact owner/If-Match, synthetic credit, present/missing and public byte verification",
  );

  // Freeze this owned stack, back up the same V6 catalog and Media together,
  // restore only into a fresh namespace, and prove exact replay after restore.
  await stopBackend();
  sql("DELETE FROM catalog_import_guard WHERE id=1"); // only the random runner fixture, not part of backup
  const database = dumpIsolatedDemo(compose);
  const inventoryText = sql(inventorySql),
    inventory = parseInventory(inventoryText);
  const backup = join(scratch, "portfolio-backup");
  mkdirSync(backup, { mode: 0o700 });
  const backupMedia = join(backup, "media");
  mkdirSync(backupMedia, { mode: 0o700 });
  const mediaManifestPath = join(backup, "media.json");
  const mediaManifest = stage(
    inventory,
    mediaRoot,
    backupMedia,
    mediaManifestPath,
  );
  assert.equal(mediaManifest.entries.length, 2);
  assert.equal(mediaManifest.orphans.length, 0);
  assert.equal(mediaManifest.unexpectedEntries, 0);
  const checkpoint = {
    classification: "synthetic",
    productionReady: false,
    datasetSha256,
    rightsSha256,
    schema: 6,
    mappingSha256: sha256(mappings),
    firstNight: day,
    endExclusive: night(180),
    inventoryRows: total,
    priceRows: total,
    mediaFiles: 2,
  };
  const mediaJson = readFileSync(mediaManifestPath);
  const manifest = seal(
    database,
    mediaJson,
    new Date().toISOString(),
    checkpoint,
  );
  save(join(backup, "database.sql"), database);
  save(join(backup, "inventory.jsonl"), inventoryText);
  save(join(backup, "backup.json"), JSON.stringify({ manifest, checkpoint }));
  newRestoreEnvironment("portfolio430");
  assert.equal(sql("SELECT DATABASE()"), "reservation_integration");
  assert.equal(
    sql(
      "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE()",
    ),
    "0",
  );
  const stored = JSON.parse(readFileSync(join(backup, "backup.json"), "utf8"));
  const payload = readFileSync(join(backup, "database.sql"));
  const restoredManifestBytes = readFileSync(mediaManifestPath);
  assert.deepEqual(stored, { manifest, checkpoint });
  verifySeal(
    payload,
    restoredManifestBytes,
    stored.manifest,
    stored.checkpoint,
  );
  sql(payload.toString("utf8"));
  schema("inspect");
  assert.equal(sha256(dumpIsolatedDemo(compose)), manifest.sqlSha256);
  const restoredInventory = parseInventory(sql(inventorySql));
  assert.equal(restoredInventory.inventorySha256, inventory.inventorySha256);
  assert.equal(verify(restoredInventory, backupMedia, mediaManifest), 2);
  const restoredMedia = join(scratch, "portfolio-restored-media");
  mkdirSync(restoredMedia, { mode: 0o700 });
  const copied = stage(
    restoredInventory,
    backupMedia,
    restoredMedia,
    join(backup, "restored-media.json"),
  );
  assert.deepEqual(copied, mediaManifest);
  assert.equal(verify(restoredInventory, restoredMedia, mediaManifest), 2);
  seedGuard();
  await startBackend(restoredMedia, true);
  await login();
  await verifyHttp();
  verifyInventory();
  await replayImport(restoredMedia);
  for (const file of demoFiles) {
    const noOp = await inspectDemo(file, restoredMedia);
    assert.deepEqual(noOp.priceDates, []);
    assert.deepEqual(noOp.inventoryDates, []);
  }
  assert.equal(count("catalog_media"), 2);
  assert.equal(count("reservations"), 0);
  const proof = {
    datasetId: rights.datasetId,
    ...checkpoint,
    pausedAndResumed: true,
    initialAndRestoredRepeatWrites: 0,
    sqlSha256: manifest.sqlSha256,
    mediaManifestSha256: manifest.mediaSha256,
    sameDatasetRestored: true,
    stays: stays.length,
    rooms: stays.length,
  };
  const proofDir = mkdtempSync(join(local, "portfolio430-proof-"));
  save(
    join(proofDir, "verification.json"),
    JSON.stringify(proof, null, 2) + "\n",
  );
  console.log(
    "PASS #430 same V6 DB + Media backup/restore, stable IDs, repeated import and inventory no-op; isolated only",
  );
  console.log(JSON.stringify(proof));
}
