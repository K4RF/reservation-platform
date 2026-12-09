import assert from "node:assert/strict";
import { createServer, get } from "node:http";
import { Readable } from "node:stream";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { picture } from "../integration/smoke.mjs";
import { assetUrl, downloadReviewed, sha256 } from "./media-download.mjs";
import { planMedia } from "./media-intake.mjs";

const original = {
  license: "CC_BY_4_0",
  sha256: sha256(picture),
  downloadUrl:
    "https://upload.wikimedia.org/wikipedia/commons/a/ab/Synthetic_397.png",
};
const accommodation = ["synthetic", "1"],
  room = ["synthetic", "1", "room-1"];
const dataset = Buffer.from(
  JSON.stringify({
    version: 1,
    classification: "synthetic",
    publishable: false,
    rulesVersion: "fixture",
    accommodations: [
      { key: accommodation, status: "valid" },
      { key: ["synthetic", "held"], status: "held" },
    ],
    rooms: [{ key: room, status: "valid" }],
  }),
);
const manifest = {
  version: 1,
  classification: "synthetic",
  publishable: false,
  rulesVersion: "fixture",
  normalizedSha256: sha256(dataset),
};
const confirmed = {
  assetId: "fixture-1",
  owner: { type: "ACCOMMODATION", id: 17, key: accommodation },
  altText: "Synthetic pixels",
  source: "https://commons.wikimedia.org/wiki/File:Synthetic_397.png",
  downloadUrl: original.downloadUrl,
  rights: {
    license: original.license,
    sha256: original.sha256,
    title: "Synthetic Test",
    author: "Fixture author",
    checkedAt: "2026-01-25T00:00:00.000Z",
    evidenceRef: "fixture-license",
    matchRef: "fixture-subject",
    storageAllowed: true,
    publishAllowed: true,
    reencodeAllowed: true,
    resizeAllowed: true,
    cropAllowed: true,
  },
};
const review = (...images) => ({
  version: 1,
  classification: "synthetic",
  datasetSha256: sha256(dataset),
  images,
});

test("rejects unknown, no-derivatives, share-alike, mismatched owners and unsafe sources before download", () => {
  const withLicense = (license) => ({
    ...confirmed,
    rights: { ...confirmed.rights, license },
  });
  const match = planMedia(
    dataset,
    manifest,
    review(
      confirmed,
      withLicense("KOGL_3"),
      withLicense("CC_BY_SA_4_0"),
      withLicense("UNKNOWN"),
      {
        ...confirmed,
        owner: { ...confirmed.owner, key: ["synthetic", "held"] },
      },
      { ...confirmed, rights: { ...confirmed.rights, reencodeAllowed: false } },
      { ...confirmed, source: confirmed.source + "?token=not-real" },
      { ...confirmed, rights: { ...confirmed.rights, evidenceRef: undefined } },
    ),
  );
  assert.equal(match.publishable, false);
  assert.deepEqual(
    match.excluded.map((row) => row.reason),
    [
      "rights-unverified",
      "rights-unverified",
      "rights-unverified",
      "owner-unverified",
      "rights-unverified",
      "rights-unverified",
      "rights-unverified",
    ],
  );
  const [ready] = match.ready;
  const metadata = JSON.parse(
    ready.metadata.rightsRecord.replace("media-credit-v1:", ""),
  );
  assert.equal(metadata.ownerId, 17);
  assert.equal(metadata.sha256, original.sha256);
  assert.equal(metadata.checkedAt, "2026-01-25T00:00:00Z");
  assert.throws(
    () => planMedia(Buffer.from("{}"), manifest, review(confirmed)),
    /dataset-review-mismatch/,
  );
});

test("KOGL 1 needs the corresponding exact source page and review scope", () => {
  const selected = {
    ...confirmed,
    downloadUrl: "https://tong.visitkorea.or.kr/pixels.jpg",
    source:
      "https://korean.visitkorea.or.kr/detail/ms_detail.do?cotid=11111111-2222-3333-4444-555555555555",
    rights: { ...confirmed.rights, license: "KOGL_1" },
  };
  assert.equal(planMedia(dataset, manifest, review(selected)).ready.length, 1);
  assert.equal(
    planMedia(
      dataset,
      manifest,
      review({ ...selected, source: confirmed.source }),
    ).ready.length,
    0,
  );
});

test("same-owner duplicates and ambiguous bindings are held; two matched owners keep separate metadata", () => {
  const shared = {
    ...confirmed,
    owner: { type: "ROOM", id: 17, key: room },
    rights: { ...confirmed.rights, matchRef: "fixture-child-subject" },
  };
  assert.deepEqual(
    planMedia(dataset, manifest, review(confirmed, shared)).ready.map(
      (row) => row.owner.type,
    ),
    ["ACCOMMODATION", "ROOM"],
  );
  assert.deepEqual(
    planMedia(
      dataset,
      manifest,
      review(confirmed, { ...confirmed, assetId: "fixture-other" }),
    ).excluded.map((row) => row.reason),
    ["duplicate-original-or-id", "duplicate-original-or-id"],
  );
  assert.deepEqual(
    planMedia(
      dataset,
      manifest,
      review(confirmed, {
        ...confirmed,
        owner: { ...confirmed.owner, id: 18 },
      }),
    ).excluded.map((row) => row.reason),
    ["owner-mapping-conflict", "owner-mapping-conflict"],
  );
});

const resolve = async () => [{ address: "1.1.1.1" }];
const response = (bytes, headers, statusCode = 200) =>
  Object.assign(Readable.from([bytes]), { headers, statusCode });
const pngHeader = { "content-type": "image/png" };

test("uses resolved address per hop and validates a synthetic server response after an allowed redirect", async (t) => {
  const server = createServer((req, res) => {
    if (req.url.endsWith("/Synthetic_397.png.new.png")) {
      res.writeHead(200, { ...pngHeader, "Content-Length": picture.length });
      res.end(picture);
    } else {
      res.writeHead(302, { Location: req.url + ".new.png" });
      res.end();
    }
  });
  await new Promise((done, reject) =>
    server.once("error", reject).listen(0, "127.0.0.1", done),
  );
  t.after(() => new Promise((done) => server.close(done)));
  const calls = [];
  const result = await downloadReviewed(original, {
    resolve: async () => [
      { address: calls.length === 0 ? "1.1.1.1" : "1.0.0.1" },
    ],
    fetchPinned: (url, address, signal) =>
      new Promise((done, reject) => {
        calls.push([url.hostname, address]);
        // This adapter belongs only to this test and never uses the public URL for transport.
        get(
          {
            hostname: "127.0.0.1",
            port: server.address().port,
            path: url.pathname,
            agent: false,
            signal,
          },
          done,
        ).on("error", reject);
      }),
  });
  assert.deepEqual(result, {
    bytes: picture,
    mime: "image/png",
    width: 24,
    height: 12,
  });
  assert.deepEqual(calls, [
    ["upload.wikimedia.org", "1.1.1.1"],
    ["upload.wikimedia.org", "1.0.0.1"],
  ]);
});

test("rejects non-HTTPS, hidden keys, unknown hosts, private/mixed DNS and a hostile redirect", async () => {
  for (const url of [
    original.downloadUrl.replace("https:", "http:"),
    original.downloadUrl + "?token=fake",
    original.downloadUrl.replace(
      "upload.wikimedia.org",
      "upload.wikimedia.org.invalid",
    ),
    original.downloadUrl.replace("upload.wikimedia.org", "127.0.0.1"),
  ])
    assert.throws(() => assetUrl(url, original.license), /asset-url/);
  for (const ip of [
    "127.0.0.1",
    "10.0.0.1",
    "169.254.169.254",
    "100.64.0.1",
    "::ffff:127.0.0.1",
  ]) {
    await assert.rejects(
      () =>
        downloadReviewed(original, {
          resolve: () => [{ address: "1.1.1.1" }, { address: ip }],
          fetchPinned: () => assert.fail("private address reached transport"),
        }),
      /asset-address/,
    );
  }
  let attempts = 0;
  await assert.rejects(
    () =>
      downloadReviewed(original, {
        resolve,
        fetchPinned: () => {
          attempts++;
          return response(
            Buffer.alloc(0),
            { location: "https://private.invalid/pixels.png" },
            302,
          );
        },
      }),
    /asset-url/,
  );
  assert.equal(attempts, 1);
});

test("rejects image signature, dimensions, content length, encoding, digest and timeout", async () => {
  const wide = Buffer.from(picture);
  wide.writeUInt32BE(10000, 16);
  for (const [bytes, header, reason] of [
    [wide, pngHeader, "asset-pixels"],
    [picture, { "content-type": "image/jpeg" }, "image-signature"],
    [picture, { "content-type": "text/html" }, "asset-type"],
    [picture, { ...pngHeader, "content-encoding": "gzip" }, "asset-type"],
    [picture, { ...pngHeader, "content-length": "10485761" }, "asset-size"],
    [picture, { ...pngHeader, "content-length": "1" }, "asset-size"],
    [Buffer.concat([picture, Buffer.from("x")]), pngHeader, "asset-digest"],
  ]) {
    await assert.rejects(
      () =>
        downloadReviewed(original, {
          resolve,
          fetchPinned: () => response(bytes, header),
        }),
      new RegExp(reason),
    );
  }
  await assert.rejects(
    () =>
      downloadReviewed(original, {
        resolve,
        timeoutMs: 5,
        fetchPinned: async () => {
          await delay(30);
          return response(picture, pngHeader);
        },
      }),
    /asset-timeout/,
  );
});
