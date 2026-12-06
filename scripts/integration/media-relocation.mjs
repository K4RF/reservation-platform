import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { parseInventory, stage, verify } from "../media/relocate.mjs";
import { picture as pixel } from "./smoke.mjs";

const statement = readFileSync(
  new URL("../media/inventory.sql", import.meta.url),
  "utf8",
);
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

export async function verifyMediaRelocation({
  apiOrigin,
  sql,
  scratch,
  startBackend,
  stopBackend,
}) {
  const source = join(scratch, "media"),
    target = join(scratch, "media-target"),
    hold = join(scratch, "media-hold");
  const manifestPath = join(scratch, "media-manifest.json");
  for (const path of [source, target, hold]) mkdirSync(path, { mode: 0o700 });
  assert.equal(sql("SELECT DATABASE();"), "reservation_integration");
  let token;
  async function http(
    path,
    { method = "GET", body, tag, admin = false, status = 200 } = {},
  ) {
    // This runner defines the local origin; never follow a response-provided URL off it.
    if (!/^\/api\/v1\/[a-z0-9/-]+$/.test(path))
      throw new Error("Unexpected isolated Media HTTP path");
    const multipart = body instanceof FormData;
    const response = await fetch(apiOrigin + path, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(12_000),
      headers: {
        ...(admin && { Authorization: "Bearer " + token }),
        ...(tag && { "If-Match": tag }),
        ...(body && !multipart && { "Content-Type": "application/json" }),
      },
      body: body && (multipart ? body : JSON.stringify(body)),
    });
    if (response.status !== status) {
      await response.body?.cancel();
      throw new Error(
        `Media verification ${method} ${path} expected ${status}; received ${response.status}; never replay a write`,
      );
    }
    return {
      headers: response.headers,
      value: response.headers.get("content-type")?.startsWith("image/")
        ? Buffer.from(await response.arrayBuffer())
        : await response.json(),
    };
  }
  const api = "/api/v1";
  await startBackend(source);
  const account = {
    email: "media-relocation@example.test",
    password: randomBytes(18).toString("hex"),
  };
  const { value: member } = await http(api + "/members", {
    method: "POST",
    body: account,
    status: 201,
  });
  assert.ok(Number.isSafeInteger(member.memberId) && member.memberId > 0);
  assert.equal(
    sql(
      `UPDATE members SET role='ADMIN' WHERE role='USER' AND id=${member.memberId} AND email='media-relocation@example.test'; SELECT ROW_COUNT();`,
    ),
    "1",
  );
  token = (await http(api + "/auth/login", { method: "POST", body: account }))
    .value.accessToken;
  if (!token) throw new Error("Missing isolated ADMIN token");
  const { value: hotel } = await http(api + "/accommodations", {
    method: "POST",
    admin: true,
    status: 201,
    body: {
      name: "Media volume fixture",
      description: "Synthetic catalog",
      country: "KR",
      city: "Seoul",
      region: "Jongno",
      address: "Fixture address",
      checkInTime: "15:00:00",
      checkOutTime: "11:00:00",
      timeZone: "Asia/Seoul",
      amenities: [],
    },
  });
  const accommodation = api + "/accommodations/" + hotel.accommodationId;
  const { value: room } = await http(accommodation + "/rooms", {
    method: "POST",
    admin: true,
    status: 201,
    body: {
      name: "Fixture room",
      capacity: 2,
      nightlyPrice: 12000,
      amenities: [],
    },
  });
  const roomPath = api + "/rooms/" + room.roomId;
  const albums = [accommodation, roomPath];
  const getAlbum = (owner) => http(owner + "/media", { admin: true });
  const form = (label) => {
    const parts = new FormData();
    parts.append(
      "file",
      new Blob([pixel], { type: "image/png" }),
      "fixture.png",
    );
    parts.append(
      "metadata",
      new Blob(
        [
          JSON.stringify({
            altText: label,
            source: "Synthetic fixture",
            rightsRecord: "Test only",
          }),
        ],
        { type: "application/json" },
      ),
    );
    return parts;
  };
  for (const [owner, count] of [
    [accommodation, 2],
    [roomPath, 1],
  ]) {
    for (let i = 0; i < count; i++) {
      const current = await getAlbum(owner);
      await http(owner + "/media", {
        method: "POST",
        tag: current.headers.get("etag"),
        admin: true,
        body: form("Fixture image " + i),
        status: 201,
      });
    }
  }
  const album = await getAlbum(accommodation);
  const second = album.value.images[1].image.mediaId;
  await http(accommodation + "/media/" + second + "/representative", {
    method: "PATCH",
    tag: album.headers.get("etag"),
    admin: true,
  });

  async function snapshot() {
    const result = [];
    for (const owner of albums) {
      const { value, headers } = await getAlbum(owner);
      const { value: detail } = await http(owner);
      assert.deepEqual(
        detail.images,
        value.images.map((row) => row.image),
      );
      assert.deepEqual(detail.representativeImage, detail.images[0]);
      const bytes = [];
      for (const image of detail.images) {
        assert.equal(image.url, api + "/media/" + image.mediaId + "/content");
        const response = await http(image.url);
        assert.equal(response.headers.get("content-type"), "image/png");
        bytes.push(sha(response.value));
      }
      const etag = headers.get("etag");
      assert.match(etag, /^"[a-f0-9]{64}"$/);
      result.push({ value, etag, bytes });
    }
    return result;
  }
  const baseline = await snapshot();
  assert.equal(baseline[0].value.images[0].image.mediaId, second);
  await stopBackend();

  const orphan = randomUUID() + ".png",
    pendingKey = randomUUID() + ".png";
  writeFileSync(join(source, orphan), pixel, { flag: "wx" });
  writeFileSync(join(source, pendingKey), pixel, { flag: "wx" });
  sql(
    `INSERT INTO media_file_cleanup(storage_key,next_attempt_at,attempts) VALUES ('${pendingKey}','2000-01-01',0)`,
  );
  const inventory = () => parseInventory(sql(statement));
  const before = inventory();
  assert.equal(before.live.size, 3);
  assert.equal(before.pending.size, 1);
  const [missing] = before.live.keys();
  renameSync(join(source, missing), join(hold, missing));
  try {
    assert.throws(
      () => stage(before, source, target, manifestPath),
      /Missing live Media/,
    );
    assert.equal(readdirSync(target).length, 0);
    assert.ok(!existsSync(manifestPath));
  } finally {
    renameSync(join(hold, missing), join(source, missing));
  }
  // Failed staging must not require any DB change. Re-enter on the original mount.
  await startBackend(source);
  assert.deepEqual(await snapshot(), baseline);
  assert.equal(inventory().inventorySha256, before.inventorySha256);
  await stopBackend();

  const manifest = stage(inventory(), source, target, manifestPath);
  assert.deepEqual(manifest.orphans, [orphan]);
  assert.equal(manifest.entries.length, 4);
  assert.equal(
    verify(inventory(), target, JSON.parse(readFileSync(manifestPath, "utf8"))),
    4,
  );
  await startBackend(target);
  assert.deepEqual(await snapshot(), baseline);
  assert.equal(inventory().inventorySha256, before.inventorySha256);
  const firstAlbum = accommodation + "/media/" + second;
  const update = {
    altText: "After verified cutover",
    source: "Synthetic fixture",
    rightsRecord: "Test only",
  };
  assert.equal(
    (
      await http(firstAlbum, {
        method: "PUT",
        admin: true,
        tag: album.headers.get("etag"),
        body: update,
        status: 409,
      })
    ).value.code,
    "MEDIA_005",
  );
  await http(firstAlbum, {
    method: "PUT",
    admin: true,
    tag: baseline[0].etag,
    body: update,
  });
  assert.equal(
    (await http(accommodation)).value.representativeImage.altText,
    update.altText,
  );
  const { value: cleanup } = await http(api + "/admin/media/cleanup", {
    method: "POST",
    admin: true,
    body: { acknowledged: true },
  });
  assert.deepEqual(cleanup, { completed: 1, failed: 0 });
  assert.ok(
    !existsSync(join(target, pendingKey)) &&
      existsSync(join(source, pendingKey)) &&
      existsSync(join(source, orphan)),
  );
  assert.ok(!existsSync(join(target, orphan)));
  const after = await snapshot();
  assert.deepEqual(
    after.map((x) => x.bytes),
    baseline.map((x) => x.bytes),
  );
  console.log(
    "PASS Media volume: 3 live HTTP assets and album revisions across two restarts, failed staging rollback, SHA-256, durable cleanup and post-cutover cache eviction",
  );
}
