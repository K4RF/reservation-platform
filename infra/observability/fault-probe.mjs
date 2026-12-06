// Fixture-only. Return aggregates and fixed rule states, not API payloads or Prometheus labels.
export async function faultProbe(password, fault) {
  const labels = 'job="reservation",instance="backend:9091"';
  const meter = (name, extra = "") => `${name}{${labels}${extra ? "," + extra : ""}}`;
  const sum = (name, extra) => `sum(${meter(name, extra)})`;
  const reads = {
    up: meter("up"),
    ...(fault === "mysql" ? {
      timeouts: sum("hikaricp_connections_timeout_total"),
      pending: sum("hikaricp_connections_pending"),
      recentPending: `max(max_over_time(${meter("hikaricp_connections_pending")}[2m]))`,
      mysqlFresh: meter("reservation_mysql_collector_up"),
      lastMysql: meter("reservation_mysql_collector_last_success_timestamp_seconds"),
      mysqlConnections: meter("reservation_mysql_connections_current"),
    } : fault === "kafka" ? {
      pending: meter("reservation_outbox_pending"),
      blocked: meter("reservation_outbox_blocked"),
      oldest: meter("reservation_outbox_oldest_age_seconds"),
      publishFailures: sum("reservation_outbox_publication_total", 'outcome="error"'),
      invalidHeads: sum("reservation_outbox_head_failure_total", 'outcome="invalid_contract"'),
      lastLag: meter("reservation_consumer_lag_last_success_timestamp_seconds"),
    } : {
      cacheErrors: sum("reservation_cache_lookup_total", 'outcome="error"'),
      cacheFallback: sum("reservation_cache_load_seconds_count", 'source="fallback",outcome="success"'),
      lockFailures: sum("reservation_creation_lock_wait_seconds_count", 'outcome="redis_failure"'),
      lockReleaseFailures: sum("reservation_creation_lock_hold_seconds_count", 'outcome="redis_failure"'),
      commits: meter("reservation_creation_commit_total"),
    }),
  };
  async function get(url, headers) {
    const r = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(4500), headers });
    if (!r.ok) throw new Error("Fault diagnostics unavailable");
    return r.json();
  }
  const metrics = await Promise.all(Object.entries(reads).map(async ([key, query]) => {
    const body = await get("http://prometheus:9090/api/v1/query?query=" + encodeURIComponent(query));
    if (body.status !== "success" || body.data.resultType !== "vector" || body.data.result.length > 1)
      throw new Error("Unexpected observation shape");
    const raw = body.data.result[0]?.value?.[1];
    const value = raw == null ? NaN : Number(raw);
    return [key, Number.isFinite(value) ? value : null];
  }));
  const auth = "Basic " + Buffer.from("reservation-observer:" + password).toString("base64");
  const names = fault === "mysql" ? ["MySQL collector stale or missing", "Hikari acquisition timeouts", "Hikari saturation"] :
    fault === "kafka" ? ["Outbox or Kafka collector stale or missing", "Outbox oldest pending beyond drain budget",
      "Kafka committed lag persists"] : ["Redis cache or lock failures"];
  const response = await get("http://grafana:3000/api/prometheus/grafana/api/v1/rules", { Authorization: auth });
  const rules = response.data.groups.filter(g => g.name === "reservation-ops").flatMap(g => g.rules)
    .filter(r => names.includes(r.name)).map(({ name, state, health }) => ({ name, state, health }));
  if (rules.length !== names.length) throw new Error("Fault rules unavailable");
  return { time: new Date().toISOString(), metrics: Object.fromEntries(metrics), rules };
}
