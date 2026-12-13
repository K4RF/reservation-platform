import assert from "node:assert/strict";
import test from "node:test";
import { inspectPhotoHints } from "./liteapi-media-preflight.mjs";

const pilot = {
  stay: { key: ["liteapi", "fixture-hotel"] },
  rooms: [
    { key: ["liteapi", "fixture-hotel", "101"] },
    { key: ["liteapi", "fixture-hotel", "102"] },
  ],
};
const image = { url: "https://images.example/fixture-photo" };
const fixture = () => ({
  id: "fixture-hotel",
  hotelImages: [image, image],
  rooms: [
    { id: 101, hotelId: "fixture-hotel", photos: [image] },
    {
      id: "102",
      hotelId: "fixture-hotel",
      photos: [
        { url: "https://example.test/another", author: "Fixture owner" },
      ],
    },
  ],
});

test("keeps ambiguous associations and even advertised rights held without emitting content", () => {
  const report = inspectPhotoHints(pilot, fixture());
  assert.equal(report.roomsMatchedToPilot, 2);
  assert.deepEqual(report.stayPhotos, {
    hints: 2,
    httpsHints: 2,
    withPossibleRightsFields: 0,
  });
  assert.deepEqual(report.roomPhotos, {
    hints: 2,
    httpsHints: 2,
    withPossibleRightsFields: 1,
  });
  assert.equal(report.exactUrlsWithMultipleOwners, 1);
  assert.equal(report.eligibleForUpload, 0);
  assert.equal(report.downloaded, 0);
  assert.doesNotMatch(JSON.stringify(report), /Fixture|fixture|https:/);
});

test("rejects an unexpected hotel, wrong room parent, missing room, and duplicate room id", () => {
  for (const mutate of [
    (x) => {
      x.id = "other";
    },
    (x) => {
      x.rooms[0].hotelId = "other";
    },
    (x) => {
      x.rooms.pop();
    },
    (x) => {
      x.rooms[0].id = 102;
    },
  ]) {
    const detail = fixture();
    mutate(detail);
    assert.throws(
      () => inspectPhotoHints(pilot, detail),
      /pilot-owner-set-mismatch/,
    );
  }
});
