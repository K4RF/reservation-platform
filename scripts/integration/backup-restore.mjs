import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { buildCleanupPlan, catalogDigest } from "../catalog/cleanup-plan.mjs";
import { parseInventory, stage, verify } from "../media/relocate.mjs";
import {
  compareOffsets,
  seal,
  sha256,
  verifySeal,
} from "./backup-evidence.mjs";
import { picture } from "./smoke.mjs";

const dbName = "reservation_integration",
  sourceTopic = "reservation.events.v1",
  group = "reservation-backup-drill";
const inventoryQuery = readFileSync(
  new URL("../media/inventory.sql", import.meta.url),
  "utf8",
);
const catalogQuery = readFileSync(
  new URL("../catalog/cleanup-inventory.sql", import.meta.url),
  "utf8",
);
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const check = (value, label) => {
  if (!value) throw new Error(`Backup drill: ${label}`);
};
const isoDay = (n) =>
  new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const jsonLines = (raw) => (raw ? raw.split(/\r?\n/).map(JSON.parse) : []);
const ledgerQuery =
  "SELECT event_id FROM processed_reservation_events ORDER BY event_id";
const api = "/api/v1";

export async function verifyBackupRestore({
  apiOrigin,
  sql,
  compose,
  scratch,
  startBackend,
  stopBackend,
  newRestoreEnvironment,
  schema,
}) {
  const drillStarted = performance.now();
  const source = join(scratch, "media");
  mkdirSync(source, { mode: 0o700 });
  const account = {
    email: "backup-owner@example.test",
    password: randomBytes(20).toString("hex"),
  };
  let token;
  async function request(
    path,
    { method = "GET", body, headers, status = 200, authenticated = true } = {},
  ) {
    check(/^\/api\/v1\/[a-z0-9/-]+$/.test(path), "unexpected local HTTP path");
    const form = body instanceof FormData;
    const response = await fetch(apiOrigin + path, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      headers: {
        ...(authenticated && token && { Authorization: "Bearer " + token }),
        ...(body && !form && { "Content-Type": "application/json" }),
        ...headers,
      },
      body: body && (form ? body : JSON.stringify(body)),
    });
    if (response.status !== status) {
      await response.body?.cancel();
      throw new Error(
        `Backup drill: ${method} ${path} returned ${response.status}, expected ${status}; no replay`,
      );
    }
    const value = response.headers.get("content-type")?.startsWith("image/")
      ? sha256(Buffer.from(await response.arrayBuffer()))
      : await response.json();
    return { value, headers: response.headers };
  }
  const post = (path, body, status = 201, headers) =>
    request(api + path, { method: "POST", body, status, headers });
  const login = async () => {
    const { value } = await post("/auth/login", account, 200);
    token = value.accessToken;
    check(token && value.refreshToken, "test token pair missing");
    return value.refreshToken;
  };
  function dump() {
    return compose([
      "exec",
      "-T",
      "mysql",
      "sh",
      "-c",
      'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysqldump -u root --single-transaction --skip-add-drop-table --set-gtid-purged=OFF --no-tablespaces --skip-triggers --skip-comments --hex-blob --order-by-primary "$MYSQL_DATABASE"',
    ]);
  }
  const kafka = (tool, args) =>
    compose(
      [
        "exec",
        "-T",
        "kafka",
        "/opt/kafka/bin/" + tool + ".sh",
        "--bootstrap-server",
        "kafka:29092",
        ...args,
      ],
      { timeout: 25_000 },
    );
  function committed() {
    const raw = kafka("kafka-consumer-groups", [
      "--describe",
      "--group",
      group,
    ]);
    return raw
      .split(/\r?\n/)
      .map((line) => line.trim().split(/\s+/))
      .filter(
        ([g, topic, p, off, end, lag]) =>
          g === group &&
          topic === sourceTopic &&
          /^\d+$/.test(p) &&
          /^\d+$/.test(off) &&
          off === end &&
          lag === "0",
      )
      .sort((a, b) => Number(a[2]) - Number(b[2]))
      .map((row) => Number(row[3]));
  }
  async function drain(n) {
    const limit = Date.now() + 50_000;
    do {
      if (
        sql(
          "SELECT CONCAT((SELECT COUNT(*) FROM reservation_outbox_events WHERE status='PUBLISHED'),':',(SELECT COUNT(*) FROM processed_reservation_events));",
        ) === `${n}:${n}`
      ) {
        const offsets = committed();
        if (offsets.length === 3 && offsets.reduce((a, b) => a + b, 0) === n)
          return offsets;
      }
      await delay(800);
    } while (Date.now() < limit);
    throw new Error(
      "Backup drill: Publisher/Consumer did not reach the checkpoint",
    );
  }
  function recordsAt(end) {
    return end.flatMap((count, partition) => {
      if (!count) return [];
      check(count <= 6, "unexpected Kafka record window size");
      const rows = kafka("kafka-console-consumer", [
        "--topic",
        sourceTopic,
        "--partition",
        String(partition),
        "--offset",
        "0",
        "--max-messages",
        String(count),
        "--timeout-ms",
        "8000",
        "--formatter-property",
        "print.key=true",
        "--formatter-property",
        "print.offset=true",
        "--formatter-property",
        "print.partition=true",
      ]);
      return rows.split(/\r?\n/).map((line, i) => {
        const [p, o, key, payload] = line.split("\t");
        check(
          p === `Partition:${partition}` && o === `Offset:${i}`,
          "unexpected Kafka record location",
        );
        const { metadata } = JSON.parse(payload);
        check(
          key === String(metadata.aggregateId),
          "Kafka key and aggregate differ",
        );
        return {
          partition,
          offset: i,
          eventId: metadata.eventId,
          key,
          type: metadata.eventType,
        };
      });
    });
  }

  schema("migrate");
  await startBackend(source);
  const { value: who } = await post("/members", account);
  check(
    Number.isSafeInteger(who.memberId) &&
      who.memberId > 0 &&
      sql(
        `UPDATE members SET role='ADMIN' WHERE id=${who.memberId} AND email='backup-owner@example.test'; SELECT ROW_COUNT();`,
      ) === "1",
    "isolated ADMIN fixture",
  );
  let oldRefresh = await login();
  const accommodationInput = {
    name: "Backup fixture",
    description: "Synthetic",
    country: "KR",
    city: "Seoul",
    region: "Jongno",
    address: "Fixture address",
    checkInTime: "15:00:00",
    checkOutTime: "11:00:00",
    timeZone: "Asia/Seoul",
    amenities: [],
  };
  const { value: hotel } = await post("/accommodations", accommodationInput);
  // Identical name is intentional: provenance is reviewed by exact ID, not display text.
  const { value: unknownHotel } = await post(
    "/accommodations",
    accommodationInput,
  );
  const orphanKey = randomUUID() + ".png";
  writeFileSync(join(source, orphanKey), picture, { flag: "wx", mode: 0o600 });
  const accommodation = `/accommodations/${hotel.accommodationId}`;
  const { value: room } = await post(accommodation + "/rooms", {
    name: "Backup room",
    capacity: 2,
    nightlyPrice: 12000,
    amenities: [],
  });
  const roomPath = `/rooms/${room.roomId}`;
  const [first, second, third, fourth] = [35, 36, 37, 38].map(isoDay);
  for (const inventoryDate of [first, second, third])
    await post(roomPath + "/inventories", { inventoryDate, totalQuantity: 8 });
  await post(roomPath + "/prices", { stayDate: first, nightlyPrice: 16000 });
  await post(accommodation + "/cancellation-policy", {
    freeCancellationDaysBeforeCheckIn: 180,
    cancellationDeadlineDaysBeforeCheckIn: 1,
    feeRules: [{ minDaysBeforeCheckIn: 1, feeRatePercent: 30 }],
  });
  const albumPath = api + accommodation + "/media";
  const getAlbum = () => request(albumPath);
  const form = (altText) => {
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
            altText,
            source: "Synthetic fixture",
            rightsRecord: "Test only",
          }),
        ],
        { type: "application/json" },
      ),
    );
    return parts;
  };
  await request(albumPath, {
    method: "POST",
    body: form("Before snapshot"),
    status: 201,
    headers: { "If-Match": (await getAlbum()).headers.get("etag") },
  });
  const key = randomUUID(),
    keyHeader = { "Idempotency-Key": key };
  const booking = {
    roomId: room.roomId,
    guestCount: 1,
    checkInDate: first,
    checkOutDate: third,
    representativeGuest: {
      name: "Synthetic fixture",
      email: "guest@example.test",
      phone: "010-0000-0000",
    },
  };
  const firstBooking = await post("/reservations", booking, 201, keyHeader);
  const reservation = `/reservations/${firstBooking.value.reservationId}`;
  for (let i = 0; i < 3; i++) await post("/reservations", booking);

  async function httpState(expectedStatus) {
    const saved = (await request(api + reservation)).value;
    check(
      saved.status === expectedStatus &&
        saved.nights.length === 2 &&
        saved.totalAmount ===
          (expectedStatus === "CONFIRMED" ? 28000 : 24000) &&
        saved.nights.reduce((n, night) => n + night.priceSnapshot, 0) ===
          saved.totalAmount,
      "reservation state or price snapshots differ",
    );
    if (expectedStatus === "CANCELLED")
      check(
        saved.cancellationFeeAmount === 7200 && saved.refundAmount === 16800,
        "stored cancel/refund mismatch",
      );
    const revision = await getAlbum(),
      image = revision.value.images[0].image;
    const { value: catalog } = await request(api + accommodation, {
      authenticated: false,
    });
    check(
      equal(catalog.representativeImage, image) &&
        equal(
          catalog.images,
          revision.value.images.map((row) => row.image),
        ),
      "restored public catalog Media differs from ADMIN album",
    );
    check(
      image.url === api + `/media/${image.mediaId}/content` &&
        /^"[a-f0-9]{64}"$/.test(revision.headers.get("etag")),
      "Media URL/strong ETag",
    );
    const content = await request(image.url, { authenticated: false });
    check(
      content.headers.get("content-type") === "image/png",
      "content type changed",
    );
    return sha256(
      JSON.stringify([
        saved,
        revision.value,
        revision.headers.get("etag"),
        content.value,
      ]),
    );
  }
  const inventory = () => parseInventory(sql(inventoryQuery));
  const readLedger = () => sql(ledgerQuery).split(/\r?\n/).filter(Boolean);
  const cacheKey =
    "reservation:cache:v2:accommodation-detail::" + hotel.accommodationId;
  const hasCache = () =>
    compose([
      "exec",
      "-T",
      "redis",
      "redis-cli",
      "--raw",
      "EXISTS",
      cacheKey,
    ]) === "1";
  function topicIdentity(topic) {
    const result = kafka("kafka-topics", ["--describe", "--topic", topic]);
    const id = /\bTopicId:\s*([A-Za-z0-9_-]{22})\s+PartitionCount:\s*3\b/.exec(
      result,
    )?.[1];
    check(id, "three-partition topic identity unavailable");
    return id;
  }
  function capture(slot, offsets, http, expected) {
    const began = performance.now();
    const dir = join(scratch, slot),
      files = join(dir, "files");
    mkdirSync(dir, { mode: 0o700 });
    mkdirSync(files, { mode: 0o700 });
    const mediaPath = join(dir, "media.json"),
      current = inventory();
    const media = stage(current, source, files, mediaPath);
    const contents = dump(),
      mediaJson = readFileSync(mediaPath, "utf8");
    const dlt = sourceTopic + ".dlt";
    const checkpoint = {
      schema: 6,
      group,
      sourceId: topicIdentity(sourceTopic),
      dltId: topicIdentity(dlt),
      committed: offsets,
      dltEnds: kafka("kafka-get-offsets", ["--topic", dlt])
        .split(/\r?\n/)
        .sort(),
      catalogSha256: catalogDigest(sql(catalogQuery)),
    };
    check(
      equal(
        checkpoint.dltEnds,
        [0, 1, 2].map((p) => `${dlt}:${p}:0`),
      ),
      "DLT is not empty at checkpoint",
    );
    check(
      contents.includes("flyway_schema_history") &&
        current.live.size === 1 &&
        media.entries.length === (slot === "early" ? 1 : 2),
      "backup payload or cleanup state missing",
    );
    writeFileSync(join(dir, "database.sql"), contents, {
      flag: "wx",
      mode: 0o600,
      flush: true,
    });
    writeFileSync(
      join(dir, "backup.json"),
      JSON.stringify({
        ...seal(contents, mediaJson, new Date().toISOString(), checkpoint),
        checkpoint,
      }),
      { flag: "wx", mode: 0o600, flush: true },
    );
    return {
      slot,
      dir,
      files,
      offsets,
      http,
      expected,
      ledger: readLedger(),
      checkpoint,
      backupSeconds: (performance.now() - began) / 1000,
    };
  }
  const earlyOffsets = await drain(4),
    earlyHttp = await httpState("CONFIRMED");
  await stopBackend();
  const early = capture("early", earlyOffsets, earlyHttp, "CONFIRMED");
  await startBackend(source);
  oldRefresh = await login();
  await request(api + reservation, {
    method: "PATCH",
    body: { checkInDate: second, checkOutDate: fourth },
  });
  await request(api + reservation + "/cancel", { method: "PATCH" });
  const oldAlbum = await getAlbum();
  await request(
    albumPath + "/" + oldAlbum.value.images[0].image.mediaId + "/content",
    {
      method: "PUT",
      body: form("After snapshot"),
      headers: { "If-Match": oldAlbum.headers.get("etag") },
    },
  );
  const lateOffsets = await drain(6),
    lateHttp = await httpState("CANCELLED");
  await stopBackend();
  const late = capture("late", lateOffsets, lateHttp, "CANCELLED");
  check(
    early.checkpoint.sourceId === late.checkpoint.sourceId &&
      early.checkpoint.dltId === late.checkpoint.dltId,
    "topic identity changed between capture points",
  );

  // Read only the retained source Kafka. Never transfer offsets or publish to a restored database.
  const records = recordsAt(lateOffsets);
  const dbEvents = jsonLines(
    sql(
      "SELECT JSON_OBJECT('eventId',event_id,'type',event_type,'key',CAST(aggregate_id AS CHAR)) FROM reservation_outbox_events ORDER BY id",
    ),
  );
  check(
    dbEvents.length === 6 &&
      records.length === 6 &&
      dbEvents.every((e) =>
        records.some(
          (r) =>
            r.eventId === e.eventId && r.type === e.type && r.key === e.key,
        ),
      ),
    "Broker/DB event IDs differ",
  );
  const focus = records.filter(
    (r) => r.key === String(firstBooking.value.reservationId),
  );
  check(
    new Set(focus.map((r) => r.partition)).size === 1 &&
      equal(
        focus.map((r) => r.type),
        ["RESERVATION_CREATED", "RESERVATION_CHANGED", "RESERVATION_CANCELLED"],
      ),
    "aggregate order differs",
  );

  for (const snapshot of [early, late]) {
    const began = performance.now();
    newRestoreEnvironment(snapshot.slot);
    const contents = readFileSync(join(snapshot.dir, "database.sql"), "utf8");
    const mediaJson = readFileSync(join(snapshot.dir, "media.json"), "utf8");
    const manifest = JSON.parse(
      readFileSync(join(snapshot.dir, "backup.json"), "utf8"),
    );
    const empty = () =>
      sql(
        "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE()",
      ) === "0";
    check(
      sql("SELECT DATABASE()") === dbName && empty(),
      "restore only into a newly provisioned empty schema",
    );
    const importBackup = (data) => {
      verifySeal(data, mediaJson, manifest, snapshot.checkpoint);
      check(
        equal(manifest.checkpoint, snapshot.checkpoint) && empty(),
        "checkpoint differs or destination is no longer empty",
      );
      sql(data);
    };
    let rejected = false;
    try {
      importBackup(contents.slice(1));
    } catch {
      rejected = true;
    }
    check(rejected && empty(), "corrupt backup must fail before any import");
    importBackup(contents);
    schema("inspect");
    check(
      sha256(dump()) === manifest.sqlSha256,
      "restored schema/row/history dump digest differs",
    );

    const restoreRoot = join(snapshot.dir, "restored");
    mkdirSync(restoreRoot, { mode: 0o700 });
    const mediaOriginal = JSON.parse(mediaJson),
      restoredInventory = inventory();
    stage(
      restoredInventory,
      snapshot.files,
      restoreRoot,
      join(snapshot.dir, "restore-copy.json"),
    );
    const live = mediaOriginal.entries.find(
      (entry) => entry.kind === "live",
    ).key;
    const holding = join(snapshot.dir, "held-fixture");
    renameSync(join(restoreRoot, live), holding);
    rejected = false;
    try {
      verify(restoredInventory, restoreRoot, mediaOriginal);
    } catch {
      rejected = true;
    } finally {
      renameSync(holding, join(restoreRoot, live));
    }
    check(rejected, "missing Media must fail before app startup");
    verify(restoredInventory, restoreRoot, mediaOriginal);
    const restoredCatalog = sql(catalogQuery);
    const accommodationTarget = (record) => ({
      kind: "accommodation",
      id: String(record.accommodationId),
    });
    const plan = buildCleanupPlan(
      {
        version: 1,
        environment: "synthetic",
        owner: "backup-drill",
        sourceRef: "synthetic-source",
        restoreRef: `synthetic-${snapshot.slot}`,
        database: dbName,
        backupId: snapshot.slot,
        restoredSqlSha256: sha256(dump()),
        checkpointSha256: manifest.checkpointSha256,
        catalogSha256: snapshot.checkpoint.catalogSha256,
        targets: [
          accommodationTarget(hotel),
          accommodationTarget(unknownHotel),
        ],
        provenance: [
          {
            ...accommodationTarget(hotel),
            classification: "development",
            evidence: "synthetic-api-create",
          },
          {
            kind: "room",
            id: String(room.roomId),
            classification: "development",
            evidence: "synthetic-api-create",
          },
        ],
      },
      manifest,
      mediaJson,
      restoredCatalog,
      sql(inventoryQuery),
      restoreRoot,
    );
    const [booked, unknown] = plan.targets;
    check(
      booked.decision === "preserve" &&
        booked.reasons.includes("reservation-history") &&
        booked.counts.reservations === 4 &&
        booked.counts.nights === 8 &&
        booked.counts.creationClaims === 1 &&
        booked.counts.outbox === snapshot.ledger.length &&
        booked.counts.ledger === snapshot.ledger.length &&
        booked.counts.pairedLiveFiles === 1 &&
        booked.counts.inventories === 3 &&
        booked.counts.dailyPrices === 1 &&
        booked.counts.cancellationPolicies === 1 &&
        booked.counts.cancellationFeeRules === 1 &&
        unknown.decision === "preserve" &&
        unknown.reasons.includes("provenance-unknown") &&
        equal(
          plan.media.sourceOrphans.map((file) => [file.key, file.decision]),
          [[orphanKey, "review-isolate"]],
        ) &&
        readFileSync(join(source, orphanKey)).equals(Buffer.from(picture)) &&
        sha256(dump()) === manifest.sqlSha256,
      "cleanup dry-run did not preserve dependencies, exclude the orphan, or leave DB unchanged",
    );
    verify(restoredInventory, restoreRoot, mediaOriginal);
    console.log(
      `PASS #394 ${snapshot.slot} catalog plan matches restore, DB and Media unchanged`,
    );
    const quantities = sql(
      "SELECT GROUP_CONCAT(reserved_quantity ORDER BY inventory_date) FROM room_inventories",
    );
    check(
      quantities === (snapshot.slot === "early" ? "4,4,0" : "3,3,0"),
      "restored room occupancy differs",
    );
    const ledger = readLedger();
    check(equal(ledger, snapshot.ledger), "restored ledger differs");
    const normal = compareOffsets(records, ledger, snapshot.offsets);
    const comparison = compareOffsets(
      records,
      ledger,
      snapshot.slot === "early" ? late.offsets : early.offsets,
    );
    check(
      normal.missingBehindCommit === 0 &&
        normal.duplicateIfRedelivered === 0 &&
        (snapshot.slot === "early"
          ? comparison.missingBehindCommit === 2
          : comparison.duplicateIfRedelivered === 2),
      "offset mismatch not classified",
    );
    await startBackend(restoreRoot, true);
    check(!hasCache(), "restore Redis unexpectedly contains a detail cache");
    token = undefined;
    const result = await post(
      "/auth/reissue",
      { refreshToken: oldRefresh },
      401,
    );
    check(
      result.value.code === "AUTH_006",
      "empty Redis did not require reauthentication",
    );
    await login();
    check(
      (await httpState(snapshot.expected)) === snapshot.http && hasCache(),
      "restored owner/Media HTTP digest differs",
    );
    const resultPath = api + "/reservations/creation-result";
    const recovered = await request(resultPath, { headers: keyHeader });
    check(
      recovered.value.status === snapshot.expected &&
        recovered.value.reservationId === firstBooking.value.reservationId,
      "restored idempotency GET differs",
    );
    const replay = await post("/reservations", booking, 200, keyHeader); // deliberate synthetic contract probe, not operational replay
    check(
      replay.headers.get("location") === firstBooking.headers.get("location") &&
        replay.value.status === snapshot.expected,
      "restored idempotency POST has a new effect",
    );
    await request(api + reservation, { authenticated: false, status: 401 });
    check(
      sha256(dump()) === manifest.sqlSha256,
      "HTTP verification unexpectedly changed durable data",
    );
    // Time expiry is exercised after digest parity on the isolated late copy only. Never send POST for an expired/absent key.
    if (snapshot.slot === "late") {
      check(
        sql(
          "UPDATE reservation_creation_claims SET expires_at=UTC_TIMESTAMP(6)-INTERVAL 1 SECOND; SELECT ROW_COUNT()",
        ) === "1",
        "expected one synthetic claim",
      );
      const expired = await request(resultPath, {
        headers: keyHeader,
        status: 404,
      });
      check(
        expired.value.code === "RESERVATION_012" &&
          (await httpState(snapshot.expected)) === snapshot.http,
        "expired key or booked state mismatch",
      );
    }
    await stopBackend();
    console.log(
      JSON.stringify({
        snapshot: snapshot.slot,
        backupSeconds: Number(snapshot.backupSeconds.toFixed(3)),
        restoreAndCheckSeconds: Number(
          ((performance.now() - began) / 1000).toFixed(3),
        ),
        offsetComparison: comparison,
      }),
    );
  }
  console.log(
    `PASS paired MySQL/Media restore, managed V${early.checkpoint.schema} + HTTP/Redis and Kafka boundaries (${((performance.now() - drillStarted) / 1000).toFixed(1)}s)`,
  );
}
