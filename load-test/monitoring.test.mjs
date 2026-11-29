import { test } from "node:test";
import assert from "node:assert/strict";
import { argumentsFor, checkManifest, checkResource, MONITOR_IMAGES, OWNED, projectOf, servicesFor } from "./config.mjs";
import { plan } from "./k6/profiles.js";
import { monitoringProbe, mysqlEvidence, operationalEvidence } from "../infra/observability/probe.mjs";

const id = "a".repeat(24);
const project = projectOf(id);
const services = servicesFor({}, "on");
const sources = { scrape: "/owned/scrape.secret", mysql: "/owned/mysql.secret", prometheus: "/reviewed/prometheus.yml" };
const plus = { [OWNED]: id, "com.docker.compose.project": project };
const prometheus = {
  Name: "/" + project + "-prometheus-1",
  Config: { Labels: { ...plus, "com.docker.compose.service": "prometheus" }, Image: MONITOR_IMAGES.prometheus },
  NetworkSettings: { Networks: { [project + "_default"]: {} } },
  HostConfig: { NetworkMode: project + "_default" },
  Mounts: [
    { Type: "bind", Source: sources.scrape, Destination: "/run/monitoring/scrape.secret", RW: false },
    { Type: "bind", Source: sources.prometheus, Destination: "/etc/prometheus/prometheus.yml", RW: false },
    { Type: "volume", Name: project + "_prometheus-data", Destination: "/prometheus", RW: true },
  ],
};

test("monitoring is explicitly selected, single-backend, and manifest-pinned", () => {
  const stay = new Date(Date.now() + 30 * 86400_000).toISOString().slice(0, 10);
  const command = ["prepare", "--confirm=isolated", "--seed=358", "--stay=" + stay, "--profile=smoke"];
  assert.equal(argumentsFor(command).monitoring, undefined);
  assert.equal(argumentsFor([...command, "--monitoring=on"]).monitoring, "on");
  assert.throws(() => argumentsFor([...command, "--monitoring=true"]));
  assert.throws(() => argumentsFor([...command.slice(0, -1), "--profile=create-peer", "--cache=off", "--room=hot", "--monitoring=on"]));
  assert.throws(() => argumentsFor(["monitor-check", id, "--confirm=" + id, "--target=http://backend:9091"]));
  const hash = "b".repeat(64);
  const fixture = { schema: 1, id, project, engine: "engine", source: "a".repeat(40), jarSha256: hash,
    network: hash, generatorImage: "sha256:" + hash, harnessSha256: hash, monitoring: "on", seed: 358, stay,
    state: "prepared", profile: "smoke", cache: "warm", room: "distributed", workload: plan("smoke", "warm", "distributed"),
    resources: Object.fromEntries(services.map((svc) => [svc, hash])),
    images: { prometheus: "sha256:" + hash, grafana: "sha256:" + hash } };
  assert.doesNotThrow(() => checkManifest(fixture, id, "engine"));
  assert.throws(() => checkManifest({ ...fixture, images: {} }, id, "engine"), /identities/);
});

test("monitoring denies foreign identity, config mount, extra network or host exposure", () => {
  const check = (record) => checkResource(record, id, "container", services, sources);
  assert.doesNotThrow(() => check(prometheus));
  assert.throws(() => checkResource(prometheus, id, "container"), /Unexpected service/);
  for (const mutate of [
    (v) => { v.Config.Image = "prom/prometheus:latest"; },
    (v) => { v.Config.Labels[OWNED] = "foreign"; },
    (v) => { v.HostConfig.PortBindings = { "9090/tcp": [{ HostIp: "127.0.0.1" }] }; },
    (v) => { v.NetworkSettings.Networks.development = {}; },
    (v) => { v.Mounts[0].Source = "/foreign/secret"; },
    (v) => { v.Mounts[1].RW = true; },
    (v) => { v.Mounts.pop(); },
  ]) {
    const record = structuredClone(prometheus);
    mutate(record);
    assert.throws(() => check(record));
  }
});

test("MySQL observer credential is an exact read-only bind only on the monitored backend", () => {
  const record = { ...prometheus, Name: "/" + project + "-backend-1",
    Config: { Labels: { ...plus, "com.docker.compose.service": "backend" } },
    Mounts: [
      { Type: "bind", Source: sources.scrape, Destination: "/run/monitoring/scrape.secret", RW: false },
      { Type: "bind", Source: sources.mysql, Destination: "/run/monitoring/mysql.secret", RW: false },
    ] };
  assert.doesNotThrow(() => checkResource(record, id, "container", services, sources));
  assert.throws(() => checkResource(record, id, "container"), /Unexpected service/);
  assert.throws(() => checkResource({ ...record, Mounts: record.Mounts.slice(0, 1) }, id, "container", services, sources));
  record.Mounts[1].Source = "/foreign/mysql.secret";
  assert.throws(() => checkResource(record, id, "container", services, sources));
});

test("operational counters retain only allowlisted dimensions and keep no-sample distinct from zero", () => {
  const sample = (name, labels, number) => ({
    metric: { __name__: name, job: "reservation", instance: "backend:9091", ...labels }, value: [1, number],
  });
  const wait = "reservation_creation_lock_wait_seconds_bucket";
  const cache = "reservation_cache_lookup_total";
  assert.deepEqual(operationalEvidence([
    sample(wait, { outcome: "acquired", le: "+Inf", room_id: "private-id" }, "4"),
    sample(wait, { outcome: "acquired", le: "0.025" }, "1"),
    sample(wait, { outcome: "private-outcome", le: "+Inf" }, "1"),
    sample(cache, { cache: "private-cache", outcome: "hit" }, "5"),
    sample(cache, { cache: "room-detail", outcome: "error", key: "private-key" }, "2"),
    sample("reservation_creation_commit_total", { instance: "other" }, "15"),
  ]), [
    { name: wait, labels: { outcome: "acquired", le: "+Inf" }, value: 4 },
    { name: cache, labels: { cache: "room-detail", outcome: "error" }, value: 2 },
  ]);
  assert.deepEqual(operationalEvidence([]), []);
  assert.throws(() => operationalEvidence([sample(cache, { cache: "room-detail", outcome: "hit" }, "NaN")]), /Invalid/);
});

test("database evidence distinguishes real zeros, stale samples, and unavailable counters", () => {
  const now = 1_800_000_000;
  const rows = [];
  const add = (name, value, labels = {}) => rows.push({
    metric: { __name__: name, job: "reservation", instance: "backend:9091", ...labels }, value: [now, String(value)],
  });
  for (const [name, value] of Object.entries({
    collector_up: 1, collector_last_success_timestamp_seconds: now - 10, collector_refresh_duration_seconds: 0.025,
    connections_current: 4, connections_limit: 151, threads_running: 1, uptime_seconds: 55,
    row_lock_waits_current: 0, row_lock_waits_since_start: 1, row_lock_wait_seconds_since_start: 0.02,
    slow_queries_since_start: 0, select_count_since_start: 4, select_seconds_since_start: 0.1,
    select_rows_examined_since_start: 30,
  })) add("reservation_mysql_" + name, value);
  for (const name of ["active", "idle", "max", "pending", "acquire_seconds_count", "acquire_seconds_sum",
    "usage_seconds_count", "usage_seconds_sum", "creation_seconds_count", "creation_seconds_sum", "timeout_total"])
    add("hikaricp_connections_" + name, 0, { pool: "ReservationLoad" });
  for (const operation of ["catalog_search", "catalog_search_dated", "stay_availability"])
    for (const outcome of ["success", "failure"])
      for (const name of ["count", "sum"]) add("reservation_db_read_seconds_" + name, 0, { operation, outcome });
  add("reservation_mysql_hidden_value", 11, { host: "raw-fixture-label" });
  const good = mysqlEvidence(rows, now);
  assert.equal(good.currentRowLockWaits, 0);
  assert.equal(good.pool.timeouts, 0);
  assert.doesNotMatch(JSON.stringify(good), /raw-fixture-label/);
  assert.throws(() => mysqlEvidence(rows, now + 36), /Stale/);
  rows.find((row) => row.metric.__name__ === "reservation_mysql_slow_queries_since_start").value[1] = "NaN";
  assert.throws(() => mysqlEvidence(rows, now), /Missing/);
});

test("probe preserves fresh collected evidence, rejects timeout/stale/missing series without exposing credentials", async () => {
  const clock = 1_800_000_000;
  const pass = (url, options, freshness = clock - 12) => {
    assert.equal(options.redirect, "error");
    assert.ok(options.signal instanceof AbortSignal);
    const u = new URL(url);
    const auth = options.headers.Authorization;
    let status = 200, body;
    if (u.hostname === "prometheus") {
      const expr = u.searchParams.get("query");
      const value = expr.startsWith("timestamp") ? freshness : expr.startsWith("up") ? 1 : expr.startsWith("scrape_duration") ? 0.2 : 110;
      body = { status: "success", data: { resultType: "vector",
        result: freshness === null ? [] : [{ metric: { job: "reservation", instance: "backend:9091" }, value: [clock, String(value)] }] } };
    } else if (u.hostname === "grafana") {
      if (!auth) status = 401;
      else body = u.pathname.endsWith("/health") ? { status: "OK" } :
        { type: "prometheus", uid: "reservation-prometheus", url: "http://prometheus:9090" };
    } else {
      assert.equal(u.hostname, "backend");
      if (!auth || u.port === "8080" || u.pathname.endsWith("/env")) status = 401;
      else body = u.pathname === "/actuator/health" ?
        { status: "UP", groups: ["liveness", "readiness"] } : { status: "UP" };
    }
    return Promise.resolve({ status, json: async () => body });
  };
  const fake = { scrape: "synthetic-credential", grafana: "synthetic-credential-2" };
  const probe = (f) => monitoringProbe(fake, f, () => clock * 1000);
  const good = await probe(pass);
  assert.equal(good.samples, 110);
  assert.equal(good.datasource.healthy, true);
  assert.doesNotMatch(JSON.stringify(good), /synthetic|Basic/);
  await assert.rejects(probe((u, o) => pass(u, o, clock - 45)), /stale/);
  await assert.rejects(probe((u, o) => pass(u, o, null)), /unavailable/);
  await assert.rejects(probe((u, o) => u.endsWith("/actuator/health") ?
    Promise.resolve({ status: 200, json: async () => ({ status: "UP", components: { db: { status: "UP" } } }) }) :
    pass(u, o)), /details/);
  await assert.rejects(probe(async () => { throw new DOMException("internal timeout", "TimeoutError"); }), { name: "TimeoutError" });
});
