import { createHash, randomBytes } from "node:crypto";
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
import {
  dumpIsolatedDemo,
  restoreSealedDemo,
} from "./liteapi-catalog-performance.mjs";

const source =
  "Reservation Platform demo — AI generated with OpenAI image generation; not LiteAPI";
const rightsRecord =
  "Fictional AI-generated illustration created for the isolated portfolio demo. No third-party photo or hotel endorsement; not a depiction of the listed property.";
const sha = (value) => createHash("sha256").update(value).digest("hex");
function check(ok, reason) {
  if (!ok) throw new Error("Isolated demo media: " + reason);
}
function readPng(folder, name) {
  const path = join(folder, name);
  const file = lstatSync(path);
  check(
    file.isFile() &&
      file.nlink === 1 &&
      file.size >= 33 &&
      file.size <= 10 * 1024 * 1024 &&
      realpathSync(path) === path,
    "unsafe generated asset",
  );
  const bytes = readFileSync(path);
  check(
    bytes.length <= 10 * 1024 * 1024 &&
      bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")),
    "expected generated PNG input",
  );
  return bytes;
}

export async function seedGeneratedDemoMedia({
  backup,
  sql,
  compose,
  schema,
  apiOrigin,
  local,
  startBackend,
  stopBackend,
  previewRoot,
}) {
  check(
    apiOrigin === "http://127.0.0.1:18099" && realpathSync(local) === local,
    "loopback and owned local path required",
  );
  const inputs = join(local, "catalog-demo-images");
  check(
    realpathSync(inputs) === inputs && lstatSync(inputs).isDirectory(),
    "unsafe demo image directory",
  );
  const stayAsset = readPng(inputs, "demo-stay.png");
  const roomAsset = readPng(inputs, "demo-room.png");
  check(sha(stayAsset) !== sha(roomAsset), "two distinct assets required");
  restoreSealedDemo({ backup, sql, compose, schema });
  const protect = () =>
    sql(
      "CHECKSUM TABLE accommodations,rooms,room_inventories,room_daily_prices,reservations,catalog_import_mappings,catalog_import_runs EXTENDED;",
    );
  const protectedBefore = protect();
  const id = (value) => {
    const parsed = Number(value);
    check(
      Number.isSafeInteger(parsed) && parsed > 0,
      "invalid internal owner ID",
    );
    return parsed;
  };
  const stayId = id(
    sql(
      "SELECT accommodation_id FROM catalog_import_mappings WHERE provider='liteapi' AND entity_kind='ACCOMMODATION'",
    ),
  );
  const rooms =
    sql(`SELECT r.id FROM rooms r JOIN catalog_import_mappings m ON m.room_id=r.id
    WHERE m.provider='liteapi' AND m.entity_kind='ROOM' AND r.accommodation_id=${stayId} ORDER BY r.id`)
      .split(/\r?\n/)
      .filter(Boolean)
      .map(id);
  check(
    rooms.length === backup.proof.rooms && new Set(rooms).size === rooms.length,
    "unexpected room mappings",
  );
  if (previewRoot) {
    check(
      /^integration-[A-Za-z0-9]{6}$/.test(basename(previewRoot)) &&
        realpathSync(previewRoot) === previewRoot &&
        join(local, basename(previewRoot)) === previewRoot,
      "preview requires runner-owned scratch",
    );
  }
  const pack =
    previewRoot ?? mkdtempSync(join(local, "liteapi-generated-media-"));
  const mediaRoot = join(pack, "media");
  mkdirSync(mediaRoot, { mode: 0o700 });
  await startBackend(mediaRoot, true);
  let token;
  async function req(
    path,
    {
      method = "GET",
      data,
      form,
      authenticated = false,
      expected = 200,
      headers = {},
    } = {},
  ) {
    const response = await fetch(apiOrigin + path, {
      method,
      body: form ?? (data && JSON.stringify(data)),
      redirect: "error",
      headers: {
        ...headers,
        ...(data && { "Content-Type": "application/json" }),
        ...(authenticated && { Authorization: "Bearer " + token }),
      },
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status !== expected) {
      await response.body?.cancel();
      throw Error(
        "Isolated demo media: unexpected HTTP " +
          response.status +
          " on " +
          method +
          "; no automatic replay",
      );
    }
    return response;
  }
  const email =
    "isolated-media-" + randomBytes(5).toString("hex") + "@example.test";
  const account = { email, password: randomBytes(16).toString("hex") };
  const member = await (
    await req("/api/v1/members", {
      method: "POST",
      data: account,
      expected: 201,
    })
  ).json();
  const memberId = id(member.memberId);
  check(
    sql(
      `UPDATE members SET role='ADMIN' WHERE id=${memberId} AND email='${email}'; SELECT ROW_COUNT();`,
    ) === "1",
    "disposable ADMIN setup failed",
  );
  token = (
    await (
      await req("/api/v1/auth/login", { method: "POST", data: account })
    ).json()
  ).accessToken;
  check(
    typeof token === "string" && token.length > 20,
    "disposable ADMIN login failed",
  );
  const targets = [
    [
      "/api/v1/accommodations/" + stayId,
      "ACCOMMODATION",
      stayId,
      stayAsset,
      "demo-stay.png",
      "AI 생성 숙소 예시 — 실제 숙소 사진 아님",
    ],
    ...rooms.map((room) => [
      "/api/v1/rooms/" + room,
      "ROOM",
      room,
      roomAsset,
      "demo-room.png",
      "AI 생성 객실 예시 — 실제 객실 사진 아님",
    ]),
  ];
  const registered = new Map();
  for (const [path, kind, owner, bytes, name, altText] of targets) {
    const before = await (await req(path)).json();
    check(
      before.images?.length === 0 && before.status === "INACTIVE",
      "expected fresh inactive catalog detail",
    );
    const albumResponse = await req(path + "/media", { authenticated: true });
    const album = await albumResponse.json();
    const etag = albumResponse.headers.get("etag");
    check(
      album.ownerType === kind &&
        album.ownerId === owner &&
        album.images.length === 0 &&
        typeof etag === "string" &&
        /^"[^"]+"$/.test(etag),
      "expected new empty owner album",
    );
    const form = new FormData();
    form.append("file", new Blob([bytes], { type: "image/png" }), name);
    form.append(
      "metadata",
      new Blob([JSON.stringify({ altText, source, rightsRecord })], {
        type: "application/json",
      }),
    );
    const uploaded = await (
      await req(path + "/media", {
        method: "POST",
        form,
        authenticated: true,
        expected: 201,
        headers: { "If-Match": etag },
      })
    ).json();
    const record = uploaded.images?.[0];
    check(
      uploaded.images?.length === 1 &&
        record.source === source &&
        record.rightsRecord === rightsRecord,
      "generated provenance missing from admin album",
    );
    const mediaId = id(record.image?.mediaId);
    check(!registered.has(mediaId), "owners must have distinct media IDs");
    registered.set(mediaId, { path, altText });
    const detail = await (await req(path)).json();
    check(
      detail.images?.length === 1 &&
        detail.representativeImage?.mediaId === mediaId &&
        detail.images[0].altText === altText &&
        detail.images[0].url === "/api/v1/media/" + mediaId + "/content" &&
        detail.images[0].attribution == null &&
        detail.status === "INACTIVE",
      "public demo marker or cached detail is incorrect",
    );
    const served = await req(detail.images[0].url);
    check(
      served.headers.get("content-type") === "image/png" &&
        (await served.arrayBuffer()).byteLength === detail.images[0].byteSize,
      "image content is unreadable",
    );
  }
  check(
    protect() === protectedBefore,
    "catalog, price, stock or reservations changed",
  );
  if (previewRoot) {
    check(
      sql("SELECT COUNT(*) FROM accommodations") === "1" &&
        Number(sql("SELECT COUNT(*) FROM rooms")) === rooms.length &&
        sql("SELECT COUNT(*) FROM reservations") === "0",
      "unexpected preview catalog scope",
    );
    for (const { path } of registered.values()) {
      const active = await (
        await req(path + "/status", {
          method: "PATCH",
          authenticated: true,
          data: { status: "ACTIVE" },
        })
      ).json();
      check(active.status === "ACTIVE", "temporary activation failed");
    }
    const logout = await req("/api/v1/auth/logout", {
      method: "POST",
      authenticated: true,
      expected: 204,
    });
    await logout.body?.cancel();
  }
  token = undefined;
  await stopBackend();
  check(
    sql(
      `DELETE FROM members WHERE id=${memberId} AND email='${email}'; SELECT ROW_COUNT();`,
    ) === "1",
    "temporary ADMIN was not removed",
  );

  const inventory = sql(
    "SELECT storage_key, byte_size FROM catalog_media ORDER BY id",
  )
    .split(/\r?\n/)
    .map((line) => {
      const [key, size] = line.split("\t");
      check(/^[a-f0-9-]{36}\.png$/.test(key), "unexpected stored media key");
      const bytes = readPng(mediaRoot, key);
      check(bytes.length === Number(size), "stored image length mismatch");
      return { key, size: bytes.length, sha256: sha(bytes) };
    });
  check(
    inventory.length === targets.length &&
      readdirSync(mediaRoot).length === inventory.length,
    "managed storage inventory differs",
  );
  if (previewRoot) {
    return { mediaRoot, stayId, rooms, registered };
  }
  const database = dumpIsolatedDemo(compose);
  const inventoryJson = JSON.stringify(inventory, null, 2) + "\n";
  const save = (name, data) =>
    writeFileSync(join(pack, name), data, {
      flag: "wx",
      mode: 0o600,
      flush: true,
    });
  save("database.sql", database);
  save("media.json", inventoryJson);
  save(
    "manifest.json",
    JSON.stringify(
      {
        version: 1,
        classification: "isolated-generated-demo-media",
        publishable: false,
        datasetSha256: backup.manifest.datasetSha256,
        sqlSha256: sha(database),
        mediaManifestSha256: sha(inventoryJson),
        accommodations: 1,
        rooms: rooms.length,
        registered: registered.size,
        actualLiteApiPhotos: 0,
      },
      null,
      2,
    ) + "\n",
  );
  console.log(
    JSON.stringify({
      status: "passed",
      accommodations: 1,
      rooms: rooms.length,
      registered: registered.size,
      actualLiteApiPhotos: 0,
      pairedBackup: ".local/" + basename(pack),
    }),
  );
}

export async function verifyDemoMediaPreview({
  webOrigin,
  stayId,
  rooms,
  registered,
  request = fetch,
}) {
  check(
    webOrigin === "http://127.0.0.1:15199",
    "loopback Vite preview required",
  );
  async function get(path) {
    const response = await request(webOrigin + path, {
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) await response.body?.cancel();
    check(response.ok, "preview proxy read failed");
    return response;
  }
  const page = await get("/");
  check(
    page.headers.get("content-type")?.startsWith("text/html"),
    "preview page missing",
  );
  await page.body?.cancel();
  const catalog = await (
    await get("/api/v1/accommodations?status=ACTIVE")
  ).json();
  check(
    catalog.totalElements === 1 &&
      catalog.content?.[0]?.accommodationId === stayId &&
      registered.get(catalog.content[0].representativeImage?.mediaId)?.path ===
        `/api/v1/accommodations/${stayId}`,
    "active accommodation or representative image not found",
  );
  const roomCatalog = await (
    await get(`/api/v1/accommodations/${stayId}/rooms?status=ACTIVE&size=20`)
  ).json();
  check(
    roomCatalog.totalElements === rooms.length &&
      rooms.every((id) => {
        const room = roomCatalog.content?.find((row) => row.roomId === id);
        return (
          registered.get(room?.representativeImage?.mediaId)?.path ===
          `/api/v1/rooms/${id}`
        );
      }),
    "active room or representative image not found",
  );
  for (const [id, { path, altText }] of registered) {
    const detail = await (await get(path)).json();
    const image = detail.representativeImage;
    const url = `/api/v1/media/${id}/content`;
    check(
      detail.status === "ACTIVE" &&
        image?.mediaId === id &&
        image.url === url &&
        image.altText === altText,
      "preview details differ from registered demo metadata",
    );
    const png = await get(url);
    check(
      png.headers.get("content-type") === "image/png" &&
        (await png.arrayBuffer()).byteLength === image.byteSize,
      "preview image could not be read through Vite",
    );
  }
}
