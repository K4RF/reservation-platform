import { test } from "node:test";
import assert from "node:assert/strict";
import { argumentsFor } from "./config.mjs";
import { correlateFailures, faultScope, reconcileFault } from "./fault-verification.mjs";

const id = "a".repeat(24);
test("a fault action needs the exact manifest, a fixed fault name, and no target override", () => {
  const args = ["fault-check", id, "--confirm=" + id, "--fault=mysql"];
  assert.deepEqual(argumentsFor(args), { action: "fault-check", id, fault: "mysql" });
  assert.throws(() => argumentsFor(args.slice(0, 3)));
  assert.throws(() => argumentsFor([...args.slice(0, 3), "--fault=backend"]));
  assert.throws(() => argumentsFor([...args, "--target=localhost"]));
});

test("fault scope refuses unseeded/unmonitored runs, substituted IDs and an active generator", () => {
  const manifest = { profile: "smoke", state: "passed", monitoring: "on", cache: "warm", resources: { mysql: "mysql-owned" } };
  const run = { resources: required => (assert.equal(required, true), { services: { mysql: { Id: "mysql-owned" } } }) };
  assert.equal(faultScope(run, manifest, "mysql"), "mysql-owned");
  for (const change of [{ profile: "baseline" }, { monitoring: undefined }, { state: "failed" }, { cache: "off" },
    { resources: { mysql: "another" } }]) assert.throws(() => faultScope(run, { ...manifest, ...change }, "mysql"));
  assert.throws(() => faultScope({ resources: () => ({ services: {
    mysql: { Id: "mysql-owned" }, k6: { State: { Running: true } },
  } }) }, manifest, "mysql"));
});

test("correlation requires the matching terminal error and output excludes unrelated logs", () => {
  const response = { name: "lock-create", correlationId: "id-1", status: 503, code: "INVENTORY_013" };
  const event = { operation: "http.request", correlationId: "id-1", status: 503, errorCode: "INVENTORY_013", payload: "not-for-evidence" };
  assert.deepEqual(correlateFailures([response], JSON.stringify(event)), ["lock-create"]);
  assert.throws(() => correlateFailures([response], JSON.stringify({ ...event, correlationId: "id-2" })));
  assert.throws(() => correlateFailures([response], JSON.stringify({ ...event, status: 200 })));
});

test("fault comparison rejects unexpected durable changes even when backlog drains normally", () => {
  const snapshot = { reservations: 4, confirmed: 4, cancelled: 0, outbox: 4, processed: 4, pending: 0, rooms: 24 };
  assert.doesNotThrow(() => reconcileFault(snapshot, snapshot));
  assert.throws(() => reconcileFault(snapshot, { ...snapshot, rooms: 25 }), /durable/);
  assert.throws(() => reconcileFault(snapshot, { ...snapshot, pending: 1 }), /accounting/);
});
