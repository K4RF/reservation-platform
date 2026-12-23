import assert from "node:assert/strict";
import test from "node:test";
import { stays } from "../../portfolio/catalog-snapshot.mjs";
import { createPortfolioFixture } from "./catalog-portfolio-demo.mjs";

test("approved static copy projects to a stable isolated-only synthetic dataset, not supplier inventory", () => {
  const dataset = createPortfolioFixture();
  assert.deepEqual(dataset, createPortfolioFixture());
  assert.equal(dataset.publishable, false);
  assert.equal(dataset.classification, "synthetic");
  assert.equal(dataset.accommodations.length, 3);
  assert.equal(dataset.rooms.length, 3);
  for (const stay of stays) {
    const hotel = dataset.accommodations.find((row) => row.key[1] === stay.id);
    const room = dataset.rooms.find((row) => row.key[1] === stay.id);
    assert.deepEqual(hotel.key, ["portfolio-fixture-430", stay.id]);
    assert.deepEqual(room.key, ["portfolio-fixture-430", stay.id, "demo-room"]);
    assert.equal(hotel.fields.name, stay.name);
    assert.equal(hotel.fields.description, stay.description);
    assert.equal(hotel.fields.address, "가상 숙소 주소 (실제 주소 아님)");
    assert.equal(room.fields.name, stay.room);
    assert.equal(room.fields.capacity, stay.capacity);
    assert.equal(room.fields.nightlyPrice, "100000.00");
    assert.equal(hotel.status, "valid");
    assert.equal(room.status, "valid");
  }
  assert.doesNotMatch(JSON.stringify(dataset), /liteapi|tourapi|@example|https?:\/\//i);
});
