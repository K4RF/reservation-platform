import { setTimeout as delay } from "node:timers/promises";
import { brokerOffsets, lifecycleEvents } from "./lifecycle-kafka.mjs";
import { prepareLifecycle, lifecycleSnapshot } from "./lifecycle-verification.mjs";
import { checkInvariants, counters } from "./verification.mjs";
import { correlateFailures } from "./fault-verification.mjs";

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const leaseMs = 30_000;
const writeLease = "if redis.call('exists',KEYS[1])~=0 then return 0 end " +
  "redis.call('hset',KEYS[1],ARGV[1],1); return redis.call('pexpire',KEYS[1],ARGV[2])";

// Match RedisReservationCreationLock.keyFor, including its literal Redis hash tag.
export function roomLockKey(roomId) {
  if (!Number.isSafeInteger(roomId) || roomId < 1) throw new Error("Invalid fixture room");
  return "reservation:lock:room:{" + roomId + "}";
}

export function compareTtls(policy, before, after) {
  for (const name of ["cacheAccommodation", "cacheRoom", "refresh", "lock"]) {
    if (!(before[name] > 0) || (policy === "aof" ? !(after[name] > 0 && after[name] < before[name]) : after[name] !== -2))
      throw new Error("Unexpected pre-read Redis TTL for " + name);
  }
  if (!(before.expired > 0) || after.expired !== -2) throw new Error("Marker did not expire across Redis restart");
}

export function compareLastUnit(outcomes, before, after, roomId, date) {
  const winner = outcomes.find(r => r.status === 201);
  if (outcomes.length !== 2 || new Set(outcomes.map(r => r.backend)).size !== 2 || !winner ||
      !outcomes.some(r => r.status === 409 && r.code === "INVENTORY_005"))
    throw new Error("Two backends did not reconcile the same last unit");
  const target = before.inventory.filter(row => row.roomId === roomId && row.date === date);
  if (target.length !== 1 || target[0].total !== 1 || target[0].reserved !== 0 ||
      !same(after.inventory, before.inventory.map(row => row === target[0] ?
        { ...row, reserved: 1, version: row.version + 1 } : row)))
    throw new Error("Recovery inventory/version delta differs from exactly one commit");
  const added = after.reservations.filter(r => !before.reservations.some(b => b.reservationId === r.reservationId));
  if (added.length !== 1 || added[0].reservationId !== winner.reservationId || added[0].roomId !== roomId ||
      added[0].nights.length !== 1 || added[0].totalAmount !== added[0].nights[0].priceSnapshot ||
      !same(before.reservations, after.reservations.filter(r => r !== added[0])))
    throw new Error("Recovery reservation or price snapshot changed unexpectedly");
  return added[0].reservationId;
}

export async function verifyRedisRecovery(run, m, drain, report) {
  const re = { policy: m.recovery, verified: false };
  const began = new Date().toISOString();
  const redisId = m.resources.redis;
  const owned = () => {
    const state = run.resources();
    const redis = state.services.redis;
    if (redis?.Id !== redisId || state.services.k6?.State.Running)
      throw new Error("Unsafe Redis restart scope");
    return redis;
  };
  const redis = (...args) => run.compose(["exec", "-T", "redis", "redis-cli", "--raw", ...args],
    { label: "Owned Redis metadata only", timeout: 5000 });
  const http = phase => {
    re.phase = phase;
    return JSON.parse(run.fixture("recovery-http", phase, m.recovery));
  };
  const signals = () => run.faultSignals("redis");
  try {
    run.resources(true);
    const first = prepareLifecycle(run);
    const room = first.fixture.rooms.at(-1), day = first.fixture.days[0];
    const snapshot = () => lifecycleSnapshot(run, first, "history");
    const before = snapshot(), db = JSON.parse(run.sql(counters));
    const keys = { cacheAccommodation: "reservation:cache:v2:accommodation-detail::" + room.parent,
      cacheRoom: "reservation:cache:v3:room-detail::" + room.id, refresh: "refresh:" + first.fixture.accounts[0].memberId,
      lock: roomLockKey(room.id), expired: "fixture:expiry:" + m.id };
    if (!Number.isSafeInteger(room.parent) || room.parent < 1) throw new Error("Invalid fixture accommodation");
    const ttl = (...names) => Object.fromEntries(names.map(name => [name, Number(redis("pttl", keys[name]))]));
    const readTtls = () => ttl(...Object.keys(keys));
    re.baseline = signals();
    re.warm = http("before");
    if (!owned().State.Running || redis("set", keys.expired, "synthetic", "PX", "5000", "NX") !== "OK" ||
        redis("eval", writeLease, "1", keys.lock, "isolated-lease:1", String(leaseMs)) !== "1")
      throw new Error("Could not establish the synthetic abandoned lease and expiry marker");
    const expiredBy = Date.now() + 5000;
    re.before = readTtls();
    await delay(1200); // Give the everysec policy a normal fsync opportunity; not a crash-RPO test.
    try {
      run.docker(["stop", "--time", "5", owned().Id], { label: "Stop only owned Redis" });
      if (owned().State.Running) throw new Error("Owned Redis did not stop");
      re.unavailable = http("unavailable");
    } finally {
      if (!owned().State.Running) run.docker(["start", redisId], { label: "Restart the same owned Redis" });
      const end = Date.now() + 15_000;
      for (;;) {
        try { if (redis("ping") === "PONG") break; } catch { /* Loading; only retry the read-only health check. */ }
        if (Date.now() >= end) throw new Error("Owned Redis did not return PONG inside the budget");
        await delay(300);
      }
      owned();
    }
    await delay(Math.max(0, expiredBy - Date.now()));
    // Inspect untouched TTLs before any HTTP read can rebuild the detail cache.
    re.after = readTtls();
    compareTtls(m.recovery, re.before, re.after);
    if (m.recovery === "aof") {
      if (re.after.lock < 4500) throw new Error("Residual lock lease too short for a conclusive HTTP probe");
      re.held = http("lease");
    }
    re.recovered = http("after");
    re.cacheAfterRead = ttl("cacheAccommodation", "cacheRoom");
    if (Object.values(re.cacheAfterRead).some(x => x <= 0)) throw new Error("Cache was not rebuilt or served after restart");
    const expiryDeadline = Date.now() + leaseMs;
    while (ttl("lock").lock !== -2) {
      if (Date.now() >= expiryDeadline) throw new Error("Abandoned lease did not expire");
      await delay(600);
    }
    const metricsDeadline = Date.now() + 35_000;
    do {
      re.telemetry = signals();
      const { metrics } = re.telemetry, prior = re.baseline.metrics;
      if (metrics.up === 1 && metrics.cacheFallback >= (prior.cacheFallback ?? 0) + 2 &&
          metrics.lockFailures >= (prior.lockFailures ?? 0) + 1 && metrics.commits === prior.commits) break;
      if (Date.now() >= metricsDeadline) throw new Error("No bounded Redis failure sample without a reservation commit");
      await delay(1200);
    } while (true);
    re.relatedErrors = correlateFailures([
      { name: "refresh-unavailable", ...re.unavailable.refresh }, { name: "redis-lock-unavailable", ...re.unavailable.booking },
      ...(re.held ? [{ name: "lease-still-held", ...re.held }] : []),
      ...(m.recovery === "volatile" ? [{ name: "old-refresh-lost", ...re.recovered.oldRefresh }] : []),
    ], run.docker(["logs", "--since", began, m.resources.backend], { label: "Recovery error correlation" }));
    if (!same(db, JSON.parse(run.sql(counters))) || !same(before, snapshot()))
      throw new Error("Redis failure or abandoned lease changed durable state");
    run.resources(true);
    const offsets = brokerOffsets(run);
    re.outcomes = http("race");
    const settled = await drain(run);
    const reservationId = compareLastUnit(re.outcomes, before, snapshot(), room.id, day);
    checkInvariants(db, settled.db, { operations: { "reservation.create": { success: 1 } } }, "lifecycle-race");
    const events = lifecycleEvents(run, first.watermarks.outbox);
    if (events.length !== 1 || events[0].aggregateId !== reservationId || events[0].eventType !== "CREATED" ||
        events[0].status !== "PUBLISHED" || !events[0].processedAt || !same(offsets.dlt, brokerOffsets(run).dlt))
      throw new Error("Last unit did not produce one processed CREATED without DLT");
    re.lastUnit = { reservationId, inventoryVersionDelta: 1, lag: settled.lag, outbox: 1, processed: 1 };
    re.phase = "complete";
    re.verified = true;
  } finally {
    report("redis-recovery.json", re);
  }
}
