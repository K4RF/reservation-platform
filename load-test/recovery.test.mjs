import { deepEqual, equal, throws } from "node:assert/strict";
import { test } from "node:test";
import { argumentsFor, checkResource, OWNED, projectOf, SERVICES, servicesFor, volumesFor } from "./config.mjs";
import { verifyRetainedKafka } from "./lifecycle-kafka.mjs";
import { compareLastUnit, compareTtls, roomLockKey } from "./redis-recovery.mjs";

test("recovery variants are opt-in, monitored, and use two scoped backends", () => {
  const stay = new Date(Date.now() + 35 * 86400000).toISOString().slice(0, 10);
  const args = ["prepare", "--confirm=isolated", "--seed=381", "--stay=" + stay, "--cache=warm",
    "--monitoring=on", "--profile=lifecycle-broker-down"];
  throws(() => argumentsFor(args), /reserved/);
  throws(() => argumentsFor([...args, "--recovery=rdb"]));
  throws(() => argumentsFor([...args.filter(x => x !== "--monitoring=on"), "--recovery=aof"]));
  const aof = argumentsFor([...args, "--recovery=aof"]);
  equal(aof.recovery, "aof");
  const services = servicesFor(aof.workload, aof.monitoring, aof.recovery);
  deepEqual(services.filter(s => s.startsWith("backend")), ["backend", "backend-peer"]);
  equal(volumesFor(services, aof.recovery).includes("redis-data"), true);
  equal(volumesFor(services, "volatile").includes("redis-data"), false);
});

test("AOF requires Redis's own local named volume and rejects wrong mounts or policies", () => {
  const id = "c".repeat(24), project = projectOf(id);
  const labels = { [OWNED]: id, "com.docker.compose.project": project, "com.docker.compose.service": "redis" };
  const aof = { Name: "/" + project + "-redis-1", Config: { Labels: labels,
    Cmd: ["redis-server", "--save", "", "--appendonly", "yes", "--appendfsync", "everysec"] },
    HostConfig: { NetworkMode: project + "_default" },
    Mounts: [{ Type: "volume", Name: project + "_redis-data", Destination: "/data", RW: true }] };
  const check = (r, strategy = "aof") => checkResource(r, id, "container", SERVICES, {}, strategy);
  check(aof);
  throws(() => check(aof, "volatile"));
  throws(() => check({ ...aof, HostConfig: { ...aof.HostConfig, Tmpfs: { "/data": "" } } }));
  throws(() => check({ ...aof, Mounts: [{ ...aof.Mounts[0], Name: project + "_mysql-data" }] }));
  throws(() => check({ ...aof, Mounts: [{ ...aof.Mounts[0], Name: "shared_redis-data" }] }));
});

test("recovery requires wall-clock TTL to decrease, never reset or resurrect expired data", () => {
  equal(roomLockKey(7), "reservation:lock:room:{7}");
  throws(() => roomLockKey("7"));
  const before = { cacheAccommodation: 50000, cacheRoom: 50000, refresh: 100000, lock: 25000, expired: 300 };
  const after = { cacheAccommodation: 40000, cacheRoom: 40000, refresh: 90000, lock: 15000, expired: -2 };
  compareTtls("aof", before, after);
  compareTtls("volatile", before, Object.fromEntries(Object.keys(before).map(name => [name, -2])));
  throws(() => compareTtls("aof", before, { ...after, lock: 25000 }));
  throws(() => compareTtls("aof", before, { ...after, expired: 10 }));
  throws(() => compareTtls("aof", before, { ...after, refresh: Number.NaN }));
  throws(() => compareTtls("volatile", before, after));
});

test("zero lag alone cannot classify fresh Kafka storage as recovered", () => {
  const before = { ids: ["source-a", "dlt-a"], topics: { source: [1, 0, 0], dlt: [0, 0, 0] },
    group: [{ current: 1, lag: 0 }, { current: null, lag: null }, { current: null, lag: null }] };
  verifyRetainedKafka(before, structuredClone(before));
  throws(() => verifyRetainedKafka(before, { ...before, ids: ["source-b", "dlt-b"] }));
  throws(() => verifyRetainedKafka(before, { ...before, group: [] }));
  throws(() => verifyRetainedKafka(before, { ...before, topics: { ...before.topics, source: [0, 0, 0] } }));
});

test("a successful recovery race accounts for one reservation, night and single version advance", () => {
  const roomId = 1, date = "2027-01-01";
  const before = { inventory: [{ roomId, date, total: 1, reserved: 0, version: 0 }], reservations: [] };
  const after = { inventory: [{ roomId, date, total: 1, reserved: 1, version: 1 }],
    reservations: [{ reservationId: 2, roomId, totalAmount: 125, nights: [{ priceSnapshot: 125 }] }] };
  const result = [{ backend: "primary", status: 409, code: "INVENTORY_005" },
    { backend: "peer", status: 201, reservationId: 2 }];
  equal(compareLastUnit(result, before, after, roomId, date), 2);
  throws(() => compareLastUnit(result, before, { ...after, inventory: before.inventory }, roomId, date));
  throws(() => compareLastUnit([result[1], result[1]], before, after, roomId, date));
});
