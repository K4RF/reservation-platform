import assert from "node:assert/strict";
import test from "node:test";
import { loadSandboxKey, probeLiteApi } from "./liteapi-probe.mjs";

const key = "sand_synthetic-fixture-not-a-secret";
const hotel = {
  id: "lp-test",
  name: "Fixture hotel",
  city: "Seoul",
  country: "KR",
};
const room = (id) => ({
  id,
  hotelId: hotel.id,
  roomName: "Fixture room",
  maxOccupancy: 2,
  photos: [{ url: "https://example.test/private-photo" }],
});
const json = (data) => Response.json({ data });
const detail = (rooms) => json({ ...hotel, address: "Fixture address", rooms });

test("uses only the sandbox header and fixed static endpoints; order is not identity", async () => {
  const calls = [];
  const waits = [];
  const result = await probeLiteApi({
    key,
    sleep: async (ms) => waits.push(ms),
    transport: (url, request) => {
      calls.push(url.pathname);
      assert.equal(url.origin, "https://api.liteapi.travel");
      assert.equal(request.headers["X-API-Key"], key);
      assert.equal(request.method, "GET");
      assert.equal(request.redirect, "error");
      assert.ok(!url.href.includes(key));
      if (calls.length === 1) {
        assert.equal(url.searchParams.get("countryCode"), "KR");
        assert.equal(url.searchParams.get("cityName"), "Seoul");
        assert.equal(url.searchParams.get("limit"), "3");
        return json([{ ...hotel, country: "kr", city: " Seoul " }]);
      }
      assert.equal(url.searchParams.get("hotelId"), hotel.id);
      return detail(
        calls.length === 2 ? [room(10), room(2)] : [room(2), room(10)],
      );
    },
  });
  assert.deepEqual(calls, [
    "/v3.0/data/hotels",
    ...Array(3).fill("/v3.0/data/hotel"),
  ]);
  assert.deepEqual(waits, [1250, 1250, 1250]);
  assert.equal(result.status, "passed");
  assert.equal(result.rooms, 2);
  assert.equal(result.detailReads, 3);
  assert.equal(result.stableRoomIdsNamesAndOccupancy, true);
  assert.equal(result.unchangedRoomOrder, false);
  assert.equal(result.optionalRoomFields.photos, 2);
  assert.equal(result.publishable, false);
  assert.doesNotMatch(
    JSON.stringify(result),
    /lp-test|Fixture|private-photo|sand_/,
  );
});

test("never substitutes an offer ID, missing occupancy, or wrong parent for required room fields", async () => {
  for (const rooms of [
    [{ ...room(undefined), offerId: "should-not-use" }],
    [{ ...room(2), hotelId: "wrong-parent" }],
    [{ ...room(2), maxOccupancy: null }],
    [room(1), room("1")],
  ]) {
    let calls = 0;
    const result = await probeLiteApi({
      key,
      sleep: async () => {},
      transport: () => (++calls === 1 ? json([hotel]) : detail(rooms)),
    });
    assert.equal(result.status, "blocked");
    assert.match(
      result.reason,
      /^(required-room-fields-invalid|duplicate-room-id)$/,
    );
    assert.equal(calls, 2);
  }
});

test("flags identity/name/capacity drift, and distinguishes 401, 403, and 429", async () => {
  let calls = 0;
  const drift = await probeLiteApi({
    key,
    sleep: async () => {},
    transport: () =>
      ++calls === 1
        ? json([hotel])
        : detail([{ ...room(2), maxOccupancy: calls }]),
    onVerified: () =>
      assert.fail("unstable data must not reach pilot projection"),
  });
  assert.equal(drift.reason, "room-contract-changed");
  for (const [status, reason] of [
    [401, "authentication-rejected"],
    [403, "access-denied"],
    [429, "rate-limited"],
  ]) {
    const result = await probeLiteApi({
      key,
      transport: () => new Response("untrusted", { status }),
    });
    assert.equal(result.reason, reason);
    assert.equal(result.httpStatus, status);
    assert.equal(result.requests, 1);
  }
});

test("rejects production credentials and never outputs reflected credentials or exception details", async () => {
  assert.equal(loadSandboxKey("unused-file", key), key);
  assert.throws(
    () => loadSandboxKey("unused-file", "prod_fixture"),
    /sandbox-key-required/,
  );
  const reflected = await probeLiteApi({
    key,
    transport: () => json([hotel, key]),
  });
  assert.equal(reflected.reason, "credential-reflected");
  const failed = await probeLiteApi({
    key,
    transport: () => {
      throw Error(key);
    },
  });
  assert.equal(failed.reason, "transport-failure");
  assert.ok(!JSON.stringify({ reflected, failed }).includes(key));
});
