// Runs inside the owned fixture container with private credentials over stdin.
// No target arguments, raw responses, credential output or backend replay.
export async function monitoringProbe({ scrape, grafana, mysql = false }, fetchImpl = fetch, now = Date.now) {
  const basic = (user, password) => "Basic " + Buffer.from(user + ":" + password).toString("base64");
  const api = "http://backend:8080";
  const management = "http://backend:9091";
  const prom = "http://prometheus:9090";
  const dashboard = "http://grafana:3000";
  const datasource = "/api/datasources/uid/reservation-prometheus";
  const scrapeAuth = basic("reservation-scraper", scrape);
  const grafanaAuth = basic("reservation-observer", grafana);
  async function get(base, path, authorization, status = 200) {
    const res = await fetchImpl(base + path, {
      redirect: "error", signal: AbortSignal.timeout(4000),
      headers: authorization ? { Authorization: authorization } : {},
    });
    if (status === "denied" ? res.status < 400 || res.status >= 500 : res.status !== status)
      throw new Error("Monitoring HTTP contract failed");
    return res;
  }
  async function health(path) {
    const body = await (await get(management, "/actuator/health" + path, scrapeAuth)).json();
    // Boot's aggregate response may advertise public health group names, but never component details.
    const groups = body.groups;
    if (body.status !== "UP" ||
        Object.keys(body).some((key) => key !== "status" && (path || key !== "groups")) ||
        (groups !== undefined && (!Array.isArray(groups) || groups.length !== 2 ||
          !groups.includes("liveness") || !groups.includes("readiness"))))
      throw new Error("Unexpected health status or details");
    return body.status;
  }
  async function metric(expression) {
    const body = await (await get(prom, "/api/v1/query?query=" + encodeURIComponent(expression))).json();
    const hits = body?.data?.result;
    if (body?.status !== "success" || body.data.resultType !== "vector" || hits?.length !== 1 ||
        hits[0].metric?.job !== "reservation" || hits[0].metric?.instance !== "backend:9091" ||
        !Array.isArray(hits[0].value) || !Number.isFinite(Number(hits[0].value[1])))
      throw new Error("Prometheus sample unavailable");
    return Number(hits[0].value[1]);
  }
  const selector = '{job="reservation",instance="backend:9091"}';
  const upSelector = "up" + selector;
  const [up, durationSeconds, samples, lastSuccess, live, ready, aggregate, source, sourceHealth] = await Promise.all([
    metric(upSelector), metric("scrape_duration_seconds" + selector),
    metric("scrape_samples_scraped" + selector), metric("timestamp(" + upSelector + ") and (" + upSelector + " == 1)"),
    health("/liveness"), health("/readiness"), health(""),
    get(dashboard, datasource, grafanaAuth).then((r) => r.json()),
    get(dashboard, datasource + "/health", grafanaAuth).then((r) => r.json()),
    get(management, "/actuator/prometheus", undefined, 401),
    get(api, "/actuator/prometheus", scrapeAuth, "denied"),
    get(management, "/actuator/env", scrapeAuth, "denied"),
    get(dashboard, datasource, undefined, 401),
  ]);
  if (up !== 1 || durationSeconds < 0 || durationSeconds > 3 || samples < 1 || samples > 2000 ||
      lastSuccess > now() / 1000 + 2 || now() / 1000 - lastSuccess > 35 ||
      source.uid !== "reservation-prometheus" || source.type !== "prometheus" || source.url !== prom ||
      sourceHealth.status !== "OK")
    throw new Error("Monitoring evidence is missing, stale or unhealthy");
  let database, operational, pendingPeak;
  if (mysql) {
    const expression = '{job="reservation",instance="backend:9091",__name__=~"reservation_mysql_.*|hikaricp_connections.*|reservation_db_read_seconds_.*"}';
    const body = await (await get(prom, "/api/v1/query?query=" + encodeURIComponent(expression))).json();
    if (body?.status !== "success" || body.data?.resultType !== "vector" || !Array.isArray(body.data.result))
      throw new Error("Database evidence unavailable");
    database = mysqlEvidence(body.data.result, now() / 1000);
    const appMetrics = '{job="reservation",instance="backend:9091",__name__=~"reservation_(cache|creation|consumer|outbox)_.*|kafka_producer_record_send_total|kafka_consumer_fetch_manager_records_consumed_total|spring_kafka_(listener|template)_seconds_count"}';
    const app = await (await get(prom, "/api/v1/query?query=" + encodeURIComponent(appMetrics))).json();
    if (app?.status !== "success" || app.data?.resultType !== "vector" || !Array.isArray(app.data.result))
      throw new Error("Operational snapshot unavailable");
    operational = operationalEvidence(app.data.result);
    // A short fault can drain before the final instant query. This is a sampled peak, not a watermark.
    const peak = await (await get(prom, "/api/v1/query?query=" + encodeURIComponent(
      "max_over_time(reservation_outbox_pending" + selector + "[5m])"))).json();
    const value = peak.data?.result?.[0]?.value?.[1];
    pendingPeak = typeof value === "string" && Number.isFinite(Number(value)) ? Number(value) : null;
  }
  return { up, durationSeconds, samples, lastSuccessfulScrape: new Date(lastSuccess * 1000).toISOString(),
    health: { live, ready, aggregate }, datasource: { uid: source.uid, healthy: true },
    ...(database && { database, operational, pendingPeak }) };
}

export function operationalEvidence(rows) {
  const owns = ["accommodation-detail", "room-detail"];
  const success = ["success", "failure"];
  const wait = ["acquired", "timeout", "interrupted", "redis_failure", "failure"];
  const hold = ["released", "ownership_lost", "redis_failure", "failure"];
  const definitions = {
    reservation_outbox_pending: {}, reservation_outbox_blocked: {}, reservation_outbox_oldest_age_seconds: {},
    reservation_outbox_last_success_timestamp_seconds: {}, reservation_consumer_lag_last_success_timestamp_seconds: {},
    reservation_consumer_committed_lag: { partition: Array.from({ length: 16 }, (_, i) => String(i)) },
    reservation_outbox_poll_seconds_count: { outcome: ["commit", "rollback", "unknown"] },
    reservation_outbox_batch_rows_count: {}, reservation_outbox_batch_rows_sum: {},
    reservation_outbox_publication_total: { outcome: ["attempt", "error"] },
    reservation_outbox_head_failure_total: { outcome: ["invalid_contract", "ack_timeout", "interrupted", "send_error"] },
    reservation_outbox_published_rows_total: { outcome: ["commit", "rollback", "unknown"] },
    reservation_outbox_send_seconds_count: { outcome: ["ack", "error"] },
    reservation_outbox_record_to_ack_seconds_count: {}, reservation_consumer_event_age_seconds_count: {},
    reservation_consumer_handler_seconds_count: { outcome: ["returned", "failure"] },
    reservation_consumer_processing_seconds_count: { outcome: ["processed", "duplicate", "failure"] },
    reservation_consumer_ledger_total: { outcome: ["commit"] },
    reservation_consumer_delivery_failure_total: { outcome: ["first", "redelivery"] },
    reservation_consumer_retry_total: { outcome: ["scheduled"] },
    reservation_consumer_dlt_total: { outcome: ["attempt", "recovered", "failure"] },
    kafka_producer_record_send_total: {}, kafka_consumer_fetch_manager_records_consumed_total: {},
    spring_kafka_listener_seconds_count: {}, spring_kafka_template_seconds_count: {},
    reservation_cache_lookup_total: { cache: owns, outcome: ["hit", "miss", "error"] },
    reservation_cache_load_seconds_count: { cache: owns, outcome: success, source: ["miss", "fallback"] },
    reservation_cache_load_seconds_sum: { cache: owns, outcome: success, source: ["miss", "fallback"] },
    reservation_cache_errors_total: { cache: owns, operation: ["get", "fill", "put", "evict", "clear"] },
    reservation_cache_eviction_total: { cache: owns, outcome: ["attempt", ...success] },
    reservation_creation_lock_wait_seconds_count: { outcome: wait },
    reservation_creation_lock_wait_seconds_sum: { outcome: wait },
    reservation_creation_lock_wait_seconds_bucket: { outcome: wait, le: ["+Inf"] },
    reservation_creation_lock_hold_seconds_count: { outcome: hold },
    reservation_creation_lock_hold_seconds_sum: { outcome: hold },
    reservation_creation_lock_hold_seconds_bucket: { outcome: hold, le: ["+Inf"] },
    reservation_creation_transaction_seconds_count: { outcome: ["returned", "conflict", "rejected", "failure"] },
    reservation_creation_transaction_seconds_sum: { outcome: ["returned", "conflict", "rejected", "failure"] },
    reservation_creation_retry_total: { outcome: ["started", "exhausted"] },
    reservation_creation_commit_total: {},
    reservation_creation_result_total: { outcome: ["committed", "rejected", "system_failure",
      "committed_with_release_error", "pending_transaction"] },
  };
  const samples = [];
  for (const { metric = {}, value } of rows) {
    const name = metric.__name__;
    if (metric.job !== "reservation" || metric.instance !== "backend:9091" || !Object.hasOwn(definitions, name)) continue;
    const labels = definitions[name];
    if (!Object.entries(labels).every(([key, allowed]) => allowed.includes(metric[key]))) continue;
    const sample = value?.[1];
    if (sample === "NaN" && (name.startsWith("reservation_outbox_") || name.startsWith("reservation_consumer_"))) {
      samples.push({ name, labels: Object.fromEntries(Object.keys(labels).map(key => [key, metric[key]])), value: null });
      continue;
    }
    const number = typeof sample === "string" && sample !== "" ? Number(sample) : NaN;
    if (!Number.isFinite(number) || number < 0) throw new Error("Invalid operational sample");
    samples.push({ name, labels: Object.fromEntries(Object.keys(labels).map((key) => [key, metric[key]])), value: number });
  }
  return samples;
}

export function mysqlEvidence(rows, now) {
  const read = (name, labels = {}) => {
    const found = rows.filter(({ metric }) => metric?.__name__ === name && metric.job === "reservation" &&
      metric.instance === "backend:9091" && Object.entries(labels).every(([k, v]) => metric[k] === v));
    const sample = found[0]?.value?.[1];
    const number = typeof sample === "string" && sample !== "" ? Number(sample) : NaN;
    if (found.length !== 1 || !Number.isFinite(number) || number < 0) throw new Error("Missing database sample");
    return number;
  };
  const db = (name) => read("reservation_mysql_" + name);
  const last = db("collector_last_success_timestamp_seconds");
  if (db("collector_up") !== 1 || last < now - 35 || last > now + 2) throw new Error("Stale database sample");
  const pool = (name) => read("hikaricp_connections_" + name, { pool: "ReservationLoad" });
  const operations = Object.fromEntries(["catalog_search", "catalog_search_dated", "stay_availability"].map((operation) =>
    [operation, Object.fromEntries(["success", "failure"].map((outcome) => [outcome, {
      count: read("reservation_db_read_seconds_count", { operation, outcome }),
      seconds: read("reservation_db_read_seconds_sum", { operation, outcome }),
    }]))]));
  return {
    lastSuccess: new Date(last * 1000).toISOString(), refreshSeconds: db("collector_refresh_duration_seconds"),
    connections: db("connections_current"), limit: db("connections_limit"), running: db("threads_running"),
    uptimeSeconds: db("uptime_seconds"), currentRowLockWaits: db("row_lock_waits_current"),
    rowLockWaitsSinceStart: db("row_lock_waits_since_start"), rowLockSecondsSinceStart: db("row_lock_wait_seconds_since_start"),
    slowQueriesSinceStart: db("slow_queries_since_start"), selectsSinceStart: db("select_count_since_start"),
    selectSecondsSinceStart: db("select_seconds_since_start"), examinedSinceStart: db("select_rows_examined_since_start"),
    pool: { active: pool("active"), idle: pool("idle"), max: pool("max"), pending: pool("pending"),
      acquireCount: pool("acquire_seconds_count"), acquireSeconds: pool("acquire_seconds_sum"),
      usageCount: pool("usage_seconds_count"), usageSeconds: pool("usage_seconds_sum"),
      creationCount: pool("creation_seconds_count"), creationSeconds: pool("creation_seconds_sum"),
      timeouts: pool("timeout_total") }, operations,
  };
}
