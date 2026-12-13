import assert from "node:assert/strict";
import test from "node:test";
import { exactLocalTime, projectPilot } from "./liteapi-text-pilot.mjs";

const detail = {
  id: "stay-fixture",
  name: "Example stay",
  address: "12 Test Road, Jung-gu, Seoul",
  hotelDescription: "<p>Short <strong>plain</strong> text.</p>",
  phone: "unapproved-contact",
  hotelImages: [{ url: "https://example.test/unapproved-image" }],
  checkinCheckoutTimes: {
    checkin_start: "03:00 PM",
    checkout: "12:00 PM",
    instructions: ["unapproved-instructions"],
  },
  rooms: [
    {
      id: 72,
      roomName: "Double room",
      maxOccupancy: 2,
      rate: "unapproved-rate",
      photos: [{ url: "https://example.test/room-image" }],
    },
  ],
};

test("maps exact source times and an explicit Seoul district without including commercial or image fields", () => {
  const pilot = projectPilot(detail);
  assert.deepEqual(pilot.blockers, []);
  const [stay] = pilot.normalized.accommodations;
  assert.deepEqual(stay.key, ["liteapi", "stay-fixture"]);
  assert.equal(stay.fields.region, "중구");
  assert.equal(stay.fields.checkInTime, "15:00:00");
  assert.equal(stay.fields.checkOutTime, "12:00:00");
  assert.equal(stay.fields.description, "Short plain text.");
  assert.deepEqual(pilot.normalized.rooms[0], {
    key: ["liteapi", "stay-fixture", "72"],
    status: "reviewable",
    fields: { name: "Double room", capacity: 2 },
  });
  assert.equal(pilot.normalized.publishable, false);
  assert.doesNotMatch(
    JSON.stringify(pilot),
    /unapproved|example\.test|nightlyPrice|"synthetic"/,
  );
});

test("holds oversized/unapproved descriptions, ambiguous districts, and non-exact operating hours", () => {
  const pilot = projectPilot({
    ...detail,
    address: "Jung-gu and Jongno-gu, Seoul",
    hotelDescription: "x".repeat(1001),
    checkinCheckoutTimes: {
      checkin_start: "After 2:00 PM",
      checkout: "11:00 AM",
    },
  });
  assert.deepEqual(pilot.blockers, [
    "unusable-stay-description",
    "district-not-unambiguous",
    "unusable-operating-times",
  ]);
  assert.equal(pilot.raw.hotel.description, null);
  assert.equal(pilot.normalized.rooms[0].status, "held");
  assert.equal(exactLocalTime("12:00 AM"), "00:00:00");
  assert.equal(exactLocalTime("23:59"), "23:59:00");
  assert.equal(exactLocalTime("24:00"), null);
  assert.deepEqual(
    projectPilot({
      ...detail,
      hotelDescription: '<p class="foreign">Unknown markup</p>',
    }).blockers,
    ["unusable-stay-description"],
  );
});
