import { setTimeout as delay } from "node:timers/promises";
import { writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { checkInvariants, counters } from "./verification.mjs";

export function faultScope(run, m, fault) {
  if (!["mysql", "redis"].includes(fault) || !m.monitoring ||
      m.profile !== "smoke" || m.cache !== "warm" || m.state !== "passed")
    throw new Error("Fault checks require a passed monitored smoke / warm run");
  const services = run.resources(true).services;
  const id = services[fault]?.Id;
  if (!id || id !== m.resources[fault] || services.k6?.State.Running)
    throw new Error("Fault target ownership or generator state changed");
  return id;
}

export function reconcileFault(before, after) {
  checkInvariants(before, after, {}, "smoke");
  if (JSON.stringify(before) !== JSON.stringify(after)) throw new Error("Fault caused unexpected durable changes");
}

export function correlateFailures(http, raw) {
  const expected = new Map(http.filter(r => r.status >= 400).map(r => [r.correlationId, r]));
  const noted = new Set();
  for (const line of raw.split(/\r?\n/)) {
    if (!line.startsWith("{")) continue;
    const { correlationId, operation, status, errorCode } = JSON.parse(line);
    const row = expected.get(correlationId);
    if (row && operation === "http.request" && status === row.status && errorCode === row.code) noted.add(row.name);
  }
  if (noted.size !== expected.size) throw new Error("Missing error response / JSON correlation evidence");
  return [...noted].sort();
}

export async function verifyFault(run, m, fault) {
  const destination = join(run.dir, "fault-" + fault + ".json");
  if (existsSync(destination)) throw new Error("Fault already observed; never replay the mutation");
  const id = faultScope(run, m, fault);
  // Exclusive claim before any action, even if the runner process is interrupted.
  writeFileSync(join(run.dir, "fault-" + fault + ".started"), "", { flag: "wx" });
  const began = new Date().toISOString();
  const report = { fault, began, status: "unverified", observations: [] };
  const http = phase => JSON.parse(run.fixture("fault-http", fault, phase));
  const record = () => {
    const signal = run.faultSignals(fault);
    report.observations.push(signal);
    return signal;
  };
  const same = () => {
    const target = run.resources().services[fault];
    if (target?.Id !== id) throw new Error("Fault target was replaced; no stop or start performed");
    return target;
  };
  async function until(check, limit, interval = 3000) {
    const deadline = Date.now() + limit;
    do { if (check()) return true; await delay(interval); } while (Date.now() < deadline);
    return false;
  }
  try {
    report.before = JSON.parse(run.sql(counters));
    report.baseline = http("before");
    const baseline = record().metrics;
    if (baseline.up !== 1 || (fault === "mysql" && (baseline.mysqlFresh !== 1 || baseline.timeouts === null)))
      throw new Error("Missing healthy pre-fault observation");
    try {
      faultScope(run, m, fault);
      run.docker(["stop", "--time", "5", id], { label: "Stop owned " + fault });
      if (same().State.Running) throw new Error("Fault target did not stop");
      report.stoppedAt = new Date().toISOString();
      report.during = http("during");
      const changed = (v, key, n) => v[key] !== null && v[key] - (baseline[key] ?? 0) >= n;
      report.metricDetected = await until(() => {
        const s = record();
        return s.metrics.up === 1 && (fault === "mysql" ?
          s.metrics.mysqlFresh === 0 && s.metrics.mysqlConnections === null && changed(s.metrics, "timeouts", 1) :
          changed(s.metrics, "cacheErrors", 2) && changed(s.metrics, "cacheFallback", 2) &&
          changed(s.metrics, "lockFailures", 1) && s.metrics.commits === baseline.commits);
      }, 45_000);
      if (fault === "redis" && report.metricDetected) {
        report.alertFired = await until(() => record().rules.some(r =>
          r.name === "Redis cache or lock failures" && r.state === "firing" && r.health === "ok"), 55_000, 4000);
      }
    } finally {
      if (!same().State.Running) run.docker(["start", id], { label: "Restart same owned " + fault });
      report.startRequestedAt = new Date().toISOString();
      if (!await until(() => same().State.Health?.Status === "healthy", 65_000))
        throw new Error("Fault target did not become healthy inside recovery budget");
      report.healthyAt = new Date().toISOString();
    }
    run.resources(true);
    report.after = JSON.parse(run.sql(counters));
    report.durableUnchanged = false;
    reconcileFault(report.before, report.after);
    report.durableUnchanged = true;
    report.recovery = http("after");
    report.collectorRecovered = fault === "mysql" ?
      await until(() => record().metrics.mysqlFresh === 1, 50_000) : (record().metrics.up === 1);
    const logs = run.docker(["logs", "--since", began, m.resources.backend], { label: "Owned fault correlation" });
    report.relatedErrors = correlateFailures([...report.during.responses, ...report.recovery.responses], logs);
    if (report.during.inconclusive || !report.metricDetected || !report.collectorRecovered)
      throw new Error("Incomplete fault evidence; review saved state, never replay writes");
    report.status = "verified";
  } finally {
    writeFileSync(destination, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
  }
  console.log("Verified " + fault + " HTTP, durable invariants and observations");
}
