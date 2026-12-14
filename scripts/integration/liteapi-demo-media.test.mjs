import assert from "node:assert/strict";
import { test } from "node:test";
import { verifyDemoMediaPreview } from "./liteapi-demo-media.mjs";

function fixture() {
  const webOrigin = "http://127.0.0.1:15199";
  const stayId = 1;
  const rooms = [2];
  const altText = "AI 데모 이미지";
  const registered = new Map([
    [3, { path: "/api/v1/accommodations/1", altText }],
    [4, { path: "/api/v1/rooms/2", altText }],
  ]);
  const image = (mediaId) => ({
    mediaId,
    altText,
    url: `/api/v1/media/${mediaId}/content`,
    byteSize: 3,
  });
  const roomPage = {
    totalElements: 1,
    content: [{ roomId: 2, representativeImage: image(4) }],
  };
  const detail = (id) => ({ status: "ACTIVE", representativeImage: image(id) });
  const replies = new Map([
    [
      "/",
      () =>
        new Response("<html></html>", {
          headers: { "content-type": "text/html" },
        }),
    ],
    [
      "/api/v1/accommodations?status=ACTIVE",
      () =>
        Response.json({
          totalElements: 1,
          content: [{ accommodationId: 1, representativeImage: image(3) }],
        }),
    ],
    [
      "/api/v1/accommodations/1/rooms?status=ACTIVE&size=20",
      () => Response.json(roomPage),
    ],
    ["/api/v1/accommodations/1", () => Response.json(detail(3))],
    ["/api/v1/rooms/2", () => Response.json(detail(4))],
    ...[3, 4].map((id) => [
      `/api/v1/media/${id}/content`,
      () => new Response("png", { headers: { "content-type": "image/png" } }),
    ]),
  ]);
  const seen = [];
  function request(url, options) {
    assert.equal(options.redirect, "error");
    const parsed = new URL(url);
    assert.equal(parsed.origin, webOrigin);
    const route = parsed.pathname + parsed.search;
    seen.push(route);
    assert.ok(replies.has(route));
    return replies.get(route)();
  }
  return {
    webOrigin,
    stayId,
    rooms,
    registered,
    request,
    replies,
    seen,
    roomPage,
  };
}

test("reads the preview and every mapped cover through the same Vite origin", async () => {
  const demo = fixture();
  await verifyDemoMediaPreview(demo);
  assert.deepEqual(
    demo.seen,
    [...demo.replies.keys()]
      .slice(0, 3)
      .concat(
        "/api/v1/accommodations/1",
        "/api/v1/media/3/content",
        "/api/v1/rooms/2",
        "/api/v1/media/4/content",
      ),
  );
});

test("rejects a room cover from the wrong owner even if its media exists", async () => {
  const demo = fixture();
  demo.roomPage.content[0].representativeImage.mediaId = 3;
  await assert.rejects(
    verifyDemoMediaPreview(demo),
    /room or representative image not found/,
  );
});

test("rejects a media response returning an HTML fallback", async () => {
  const demo = fixture();
  demo.replies.set(
    "/api/v1/media/4/content",
    () => new Response("<html></html>"),
  );
  await assert.rejects(verifyDemoMediaPreview(demo), /image could not be read/);
});
