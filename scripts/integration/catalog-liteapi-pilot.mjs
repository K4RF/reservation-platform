import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";

const hash = (value) => createHash("sha256").update(value).digest("hex");
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const allowedKey = (key) =>
  typeof key === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(key);
const classification = "liteapi-isolated-text-pilot";
function check(ok, reason) {
  if (!ok) throw new Error("LiteAPI isolated verification: " + reason);
}
function read(path, limit) {
  const stat = lstatSync(path);
  check(
    stat.isFile() && stat.nlink === 1 && stat.size <= limit,
    "unsafe input file",
  );
  const bytes = readFileSync(path);
  check(bytes.length <= limit, "oversized input file");
  return bytes;
}

export function readLiteApiPilot(local, id) {
  check(/^pilot-[A-Za-z0-9]{6}$/.test(id), "invalid pilot selection");
  const root = join(local, "catalog-liteapi-pilot", id);
  check(
    realpathSync(root) === root && lstatSync(root).isDirectory(),
    "unsafe pilot directory",
  );
  const manifestPath = join(root, "manifest.json");
  const { checkpointSha256, ...manifest } = JSON.parse(
    read(manifestPath, 16 * 1024),
  );
  const rawBytes = read(join(root, "raw.json"), 128 * 1024);
  const normalized = read(join(root, "normalized.json"), 128 * 1024);
  const raw = JSON.parse(rawBytes),
    data = JSON.parse(normalized);
  check(
    hash(JSON.stringify(manifest)) === checkpointSha256 &&
      hash(rawBytes) === manifest.rawSha256 &&
      hash(normalized) === manifest.normalizedSha256,
    "pilot checksums differ",
  );
  check(
    [manifest, raw, data].every(
      (part) =>
        part.classification === classification && part.publishable === false,
    ) &&
      manifest.version === 1 &&
      manifest.approvalBasis === "project-owner-reported-provider-email" &&
      Array.isArray(manifest.blockers) &&
      !manifest.blockers.length &&
      manifest.scope?.detailReads === 3 &&
      raw.source === "liteapi" &&
      data.source === "liteapi" &&
      data.scope === "isolated-text-review-only",
    "unapproved or held pilot",
  );
  const stay = data.accommodations?.[0],
    rooms = data.rooms;
  check(
    data.accommodations?.length === 1 &&
      stay?.status === "reviewable" &&
      allowedKey(raw.hotel?.id) &&
      same(stay.key, ["liteapi", raw.hotel.id]) &&
      ["name", "description", "address"].every(
        (field) => stay.fields?.[field] === raw.hotel[field],
      ) &&
      Array.isArray(rooms) &&
      rooms.length >= 1 &&
      rooms.length <= 20 &&
      raw.rooms?.length === rooms.length &&
      manifest.counts?.roomsRetained === rooms.length,
    "invalid approved stay or room scope",
  );
  const seen = new Set();
  const sources = new Map(raw.rooms.map((room) => [room.id, room]));
  for (const row of rooms) {
    const key = row.key?.[2],
      source = sources.get(key);
    check(
      allowedKey(key) &&
        !seen.has(key) &&
        source &&
        same(row.key, ["liteapi", raw.hotel.id, key]) &&
        row.status === "reviewable" &&
        row.fields?.name === source.name &&
        row.fields?.capacity === source.capacity,
      "room mapping differs",
    );
    seen.add(key);
  }
  return { manifestPath, datasetHash: manifest.normalizedSha256, stay, rooms, sample: manifest.scope.sample };
}

export async function verifyLiteApiPilot({
  pilot,
  sql,
  compose,
  schema,
  local,
  mediaRoot,
  apiOrigin,
  startBackend,
  stopBackend,
  newRestoreEnvironment,
  seedGuard,
  cli,
  demo,
  scratch,
  independent,
}) {
  const targetRows = pilot.rooms.length + 1;
  const run = (args, target) =>
    cli([args[0], pilot.manifestPath, ...args.slice(1)], target);
  const plan = async (target) => {
    const result = await run(["pilot-plan"], target);
    check(
      result.code === 0 &&
        result.value?.datasetHash === pilot.datasetHash &&
        /^[a-f0-9]{64}$/.test(result.value?.planHash),
      "plan refused: " + (result.error ?? "invalid-plan"),
    );
    return result.value;
  };
  const apply = (planValue, target, steps = targetRows) =>
    run(["pilot-apply", planValue.planHash, String(steps)], target);
  const tableCount = (name) => Number(sql("SELECT COUNT(*) FROM " + name));
  const protectedTables = [
    "members",
    "reservations",
    "reservation_nights",
    "room_inventories",
    "room_daily_prices",
    "catalog_media",
    "reservation_outbox_events",
    "processed_reservation_events",
  ];
  const protectedSnapshot = () =>
    sql("CHECKSUM TABLE " + protectedTables.join(",") + " EXTENDED");
  const stableOutsideDemo = () =>
    sql(
      "CHECKSUM TABLE " +
        protectedTables
          .filter(
            (table) =>
              !["room_inventories", "room_daily_prices"].includes(table),
          )
          .join(",") +
        " EXTENDED",
    );
  const mapSnapshot = () =>
    sql(
      "SELECT entity_kind,external_key,COALESCE(accommodation_id,room_id),applied_sha256 FROM catalog_import_mappings ORDER BY entity_kind,external_key",
    );
  const receipt = () =>
    sql(
      "SELECT dataset_sha256,next_index,total_rows,created_count,conflict_count,excluded_count FROM catalog_import_runs ORDER BY revision",
    );
  const mediaEmpty = (target) =>
    tableCount("catalog_media") === 0 && readdirSync(target).length === 0;
  const protectedBefore = protectedSnapshot();
  const stableBefore = stableOutsideDemo();
  check(
    protectedBefore.split(/\r?\n/).length === protectedTables.length &&
      !protectedBefore.includes("NULL"),
    "protected table checksums unavailable",
  );
  const synthetic = await run(["plan"]);
  check(
    synthetic.code === 1 && synthetic.error === "review-version",
    "pilot accepted by synthetic entry point",
  );
  const preview = await plan();
  check(
    preview.resumeAt === 0 &&
      preview.counts.CREATE === targetRows &&
      tableCount("catalog_import_runs") === 0 &&
      tableCount("accommodations") === 0 &&
      tableCount("rooms") === 0 &&
      mediaEmpty(mediaRoot) &&
      protectedSnapshot() === protectedBefore,
    "dry-run changed state or returned an unexpected plan",
  );
  const paused = await apply(preview, undefined, 1);
  check(
    paused.code === 2 &&
      paused.value?.nextIndex === 1 &&
      tableCount("rooms") === 0,
    "checkpoint after parent was not committed",
  );
  const completed = await apply(await plan());
  check(
    completed.code === 0 &&
      completed.value?.complete &&
      completed.value.created === targetRows &&
      completed.value.conflict === 0 &&
      completed.value.excluded === 0 &&
      tableCount("accommodations") === 1 &&
      tableCount("rooms") === pilot.rooms.length &&
      tableCount("catalog_import_mappings") === targetRows,
    "initial import did not match the plan",
  );
  const mappings = mapSnapshot(),
    recorded = receipt();
  const repeatedPlan = await plan();
  check(
    repeatedPlan.resumeAt === targetRows && repeatedPlan.decisions.length === 0,
    "replay attempted another write",
  );
  const repeated = await apply(repeatedPlan);
  check(
    repeated.code === 0 &&
      same(repeated.value, completed.value) &&
      mapSnapshot() === mappings &&
      receipt() === recorded &&
      protectedSnapshot() === protectedBefore &&
      mediaEmpty(mediaRoot),
    "replay changed receipt, mappings or protected data",
  );

  const ids = new Map(
    mappings.split(/\r?\n/).map((row) => {
      const [kind, external, internal] = row.split("\t");
      const id = Number(internal);
      check(Number.isSafeInteger(id) && id > 0, "invalid mapped ID");
      return [kind + ":" + external, id];
    }),
  );
  const stayId = ids.get("ACCOMMODATION:" + pilot.stay.key[1]);
  const get = async (path) => {
    const response = await fetch(apiOrigin + path, {
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      check(false, "catalog GET did not succeed");
    }
    return response.json();
  };
  const verifyHttp = async () => {
    const stay = await get("/api/v1/accommodations/" + stayId);
    check(
      stay.accommodationId === stayId &&
        stay.name === pilot.stay.fields.name &&
        stay.status === "INACTIVE" &&
        stay.images?.length === 0,
      "stay HTTP provenance or visibility differs",
    );
    for (const room of pilot.rooms) {
      const id = ids.get("ROOM:" + room.key.slice(1).join("/"));
      const detail = await get("/api/v1/rooms/" + id);
      check(
        detail.roomId === id &&
          detail.accommodationId === stayId &&
          detail.name === room.fields.name &&
          detail.capacity === room.fields.capacity &&
          detail.status === "INACTIVE" &&
          detail.images?.length === 0 &&
          detail.nightlyPrice === 100000,
        "room HTTP provenance, simulation price or visibility differs",
      );
    }
    const active = await get("/api/v1/accommodations?status=ACTIVE");
    check(
      active.totalElements === 0,
      "inactive pilot appeared in active catalog",
    );
  };
  await verifyHttp();
  console.log(
    `PASS LiteAPI pilot: dry-run, pause/resume, ${targetRows} stable mappings, repeat no-op and HTTP`,
  );

  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    dateStyle: "short",
  }).format(new Date());
  check(/^\d{4}-\d{2}-\d{2}$/.test(day), "invalid Seoul business date");
  const night = (offset) =>
    new Date(Date.parse(day + "T00:00:00Z") + offset * 86_400_000)
      .toISOString()
      .slice(0, 10);
  const inspectDemo = async (file, target) => {
    const result = await demo(["pilot-plan", pilot.manifestPath, file], target);
    check(
      result.code === 0 && /^[a-f0-9]{64}$/.test(result.value?.planHash),
      "demo plan refused: " + (result.error ?? "invalid-plan"),
    );
    return result.value;
  };
  const demoFiles = [];
  for (const [index, room] of pilot.rooms.entries()) {
    const file = join(scratch, `pilot-demo-${index}.json`);
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        classification: "liteapi-isolated-demo",
        roomKey: room.key,
        firstNight: day,
        nights: 180,
        basePrice: "100000",
        dailyPrice: "90000",
        quantity: 2,
        bookingPolicy: false,
      }),
      { flag: "wx", mode: 0o600 },
    );
    demoFiles.push(file);
    const preview = await inspectDemo(file);
    check(
      preview.accommodationId === stayId &&
        preview.roomId === ids.get("ROOM:" + room.key.slice(1).join("/")) &&
        preview.priceDates.length === 180 &&
        preview.inventoryDates.length === 180 &&
        !preview.addBookingPolicy &&
        tableCount("room_daily_prices") === index * 180 &&
        tableCount("room_inventories") === index * 180,
      "demo dry-run changed state or missed nights",
    );
    const written = await demo([
      "pilot-apply",
      pilot.manifestPath,
      file,
      preview.planHash,
    ]);
    check(
      written.code === 0 && written.value?.planHash === preview.planHash,
      "demo apply failed without replay",
    );
    const noOp = await inspectDemo(file);
    check(
      noOp.priceDates.length === 0 &&
        noOp.inventoryDates.length === 0 &&
        (await demo(["pilot-apply", pilot.manifestPath, file, noOp.planHash]))
          .code === 0 &&
        tableCount("catalog_demo_batches") === index + 1,
      "demo replay added a write",
    );
  }
  const daysPerRoom = 180;
  const expectedRows = pilot.rooms.length * daysPerRoom;
  check(
    tableCount("room_daily_prices") === expectedRows &&
      tableCount("room_inventories") === expectedRows &&
      stableOutsideDemo() === stableBefore &&
      mapSnapshot() === mappings &&
      receipt() === recorded,
    "demo counts differ or non-demo data changed",
  );
  const restoredCheck = protectedSnapshot();
  const verifyDemo = async () => {
    const price = await get(
      `/api/v1/rooms/${ids.get("ROOM:" + pilot.rooms[0].key.slice(1).join("/"))}/prices/${night(179)}`,
    );
    check(
      price.nightlyPrice === 90000 && price.source === "DAILY",
      "last seeded daily price differs",
    );
    for (const [table, date, invalid] of [
      ["room_daily_prices", "stay_date", "nightly_price<>90000"],
      [
        "room_inventories",
        "inventory_date",
        "total_quantity<>2 OR reserved_quantity<>0 OR sale_status<>'OPEN'",
      ],
    ]) {
      const covered =
        sql(`SELECT COUNT(*) FROM (SELECT room_id FROM ${table} GROUP BY room_id
        HAVING COUNT(*)=180 AND MIN(${date})='${day}' AND MAX(${date})='${night(179)}' AND SUM(${invalid})=0) covered;`);
      check(
        Number(covered) === pilot.rooms.length &&
          tableCount(table) === expectedRows,
        "demo window or values differ",
      );
    }
  };
  await verifyDemo();
  console.log(
    `PASS 180-night simulation: ${expectedRows} daily prices and ${expectedRows} inventory rows, replay no-op`,
  );

  await stopBackend();
  // The fixture secret is intentionally not part of the sealed backup.
  sql("DELETE FROM catalog_import_guard WHERE id = 1");
  const dump = () =>
    compose([
      "exec",
      "-T",
      "mysql",
      "sh",
      "-c",
      'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysqldump -u root --single-transaction --skip-add-drop-table --set-gtid-purged=OFF --no-tablespaces --skip-triggers --skip-comments --hex-blob --order-by-primary "$MYSQL_DATABASE"',
    ]);
  const database = dump();
  const bundle = mkdtempSync(join(local, "liteapi-backup-"));
  const save = (name, value) =>
    writeFileSync(join(bundle, name), value, {
      flag: "wx",
      mode: 0o600,
      flush: true,
    });
  const media = "[]\n";
  const backup = {
    version: 1,
    classification,
    publishable: false,
    datasetSha256: pilot.datasetHash,
    schema: 6,
    sqlSha256: hash(database),
    mediaSha256: hash(media),
  };
  save("database.sql", database);
  save("media.json", media);
  save("backup.json", JSON.stringify(backup, null, 2) + "\n");
  newRestoreEnvironment("liteapi");
  check(
    sql("SELECT DATABASE()") === "reservation_integration" &&
      sql(
        "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE()",
      ) === "0",
    "restore destination is not empty",
  );
  const stored = JSON.parse(read(join(bundle, "backup.json"), 16 * 1024));
  const payload = read(join(bundle, "database.sql"), 4 * 1024 * 1024);
  const inventory = read(join(bundle, "media.json"), 16 * 1024);
  check(
    same(stored, backup) &&
      hash(payload) === stored.sqlSha256 &&
      hash(inventory) === stored.mediaSha256 &&
      inventory.toString("utf8") === media,
    "saved backup hashes differ",
  );
  sql(payload.toString("utf8"));
  schema("inspect");
  check(
    hash(dump()) === stored.sqlSha256 &&
      mapSnapshot() === mappings &&
      receipt() === recorded &&
      protectedSnapshot() === restoredCheck,
    "restored checksum, mappings or receipt differs",
  );
  const restoreMedia = join(bundle, "restored-media");
  mkdirSync(restoreMedia, { mode: 0o700 });
  check(mediaEmpty(restoreMedia), "restored Media differs");
  seedGuard();
  await startBackend(restoreMedia, true);
  await verifyHttp();
  const afterRestore = await apply(await plan(restoreMedia), restoreMedia);
  check(
    afterRestore.code === 0 &&
      same(afterRestore.value, completed.value) &&
      mapSnapshot() === mappings &&
      receipt() === recorded &&
      protectedSnapshot() === restoredCheck,
    "restored replay was not a no-op",
  );
  await verifyDemo();
  const restoredDemo = await inspectDemo(demoFiles[0], restoreMedia);
  check(
    restoredDemo.priceDates.length === 0 &&
      restoredDemo.inventoryDates.length === 0 &&
      tableCount("catalog_demo_batches") === pilot.rooms.length,
    "restored demo was not a no-op",
  );
  save(
    "verification.json",
    JSON.stringify(
      {
        version: 1,
        purpose: independent
          ? "independent-reproduction"
          : "pilot-import-and-restore",
        datasetSha256: pilot.datasetHash,
        backupSha256: stored.sqlSha256,
        schema: 6,
        dryRunWrites: 0,
        stays: 1,
        rooms: pilot.rooms.length,
        duplicateWrites: 0,
        pausedAndResumed: true,
        independentRestore: true,
        restoredReplayWrites: 0,
        mediaFiles: 0,
        demo: {
          daysPerRoom,
          firstNight: day,
          endExclusive: night(180),
          priceRows: expectedRows,
          inventoryRows: expectedRows,
          replayWrites: 0,
          restored: true,
        },
        productionReady: false,
      },
      null,
      2,
    ) + "\n",
  );
  console.log(
    `PASS LiteAPI text pilot: independent V6 restore, matched DB/Media and idempotent replay (.local/${basename(bundle)})`,
  );
}
