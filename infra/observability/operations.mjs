// Source of truth for dashboard and alert queries. Generate the provisioned JSON with render-operations.mjs.
export const datasource = { type: "prometheus", uid: "reservation-prometheus" };
export const dashboardUid = "reservation-operations";
export const folder = "Reservation operations";
const scope = 'job="reservation"';
const select = (metric, labels = "") => `${metric}{${scope}${labels ? "," + labels : ""}}`;
const up = select("up");
const alive = `(${up} == 1)`;
const live = expr => `(${expr} and on(job,instance) ${alive})`;
const gauge = (metric, labels) => live(select(metric, labels));
const sampled = (metric, fn, labels) => live(`${fn}(${select(metric, labels)}[5m])`);
const rated = (metric, labels) => sampled(metric, "rate", labels);
const increased = (metric, labels) => sampled(metric, "increase", labels);
const sum = (expr, by = "") => `sum${by ? " by (" + by + ")" : ""} (${expr})`;
const counter = (metric, by, labels) => sum(increased(metric, labels), by);
const healthyZero = `(max(${alive}) * 0)`;
// Filter IEEE NaN without filtering zero; shared snapshots use max, never sum across replicas.
const finite = expr => `(${expr} >= 0)`;
const shared = (metric, by = "") => `max${by ? " by (" + by + ")" : ""} (${finite(gauge(metric))})`;
const seconds = "s";
const percent = "percentunit";
const count = "short";
const http = "http_server_requests_seconds";
export const requests = `(${counter(http + "_count")} or ${healthyZero})`;
const errors = `(${counter(http + "_count", "", 'outcome="SERVER_ERROR"')} or (${requests} * 0))`;
const ratio = (n, d) => `((${n}) / (${d})) and ((${d}) > 0)`;
export const errorRatio = ratio(errors, requests);
const buckets = sum(rated(http + "_bucket"), "le");
const observations = sum(increased(http + "_bucket", 'le="+Inf"'));
export const quantile = q => `histogram_quantile(${q}, ${buckets}) and (${observations} >= 20)`;
const mean = metric => ratio(sum(rated(metric + "_sum")), sum(rated(metric + "_count")));
const lockQuantile = q => `histogram_quantile(${q}, ${sum(rated("reservation_creation_lock_wait_seconds_bucket"), "le")}) and (${sum(increased("reservation_creation_lock_wait_seconds_count"))} >= 20)`;
const hits = 'outcome="hit"';
const successes = 'outcome=~"hit|miss"';
const cacheSamples = counter("reservation_cache_lookup_total", "cache", successes);
export const hitRatio = ratio(`(${counter("reservation_cache_lookup_total", "cache", hits)} or (${cacheSamples} * 0))`, cacheSamples);
const pending = shared("reservation_outbox_pending");
const blocked = shared("reservation_outbox_blocked");
const lag = shared("reservation_consumer_committed_lag", "partition");
const oldest = shared("reservation_outbox_oldest_age_seconds");
const poolRatio = ratio(gauge("hikaricp_connections_active"),
  gauge("hikaricp_connections_max"));
// Freshness panels intentionally display growing age when samples are stale; absent/NaN stays absent.
const age = metric => `(time() - (${gauge(metric)} > 0))`;
const mysqlAge = age("reservation_mysql_collector_last_success_timestamp_seconds");
const outboxAge = age("reservation_outbox_last_success_timestamp_seconds");
const kafkaAge = age("reservation_consumer_lag_last_success_timestamp_seconds");
const q = (expr, legend = "") => ({ expr, legendFormat: legend });
const panel = (title, unit, description, ...targets) => ({ title, unit, description, targets });
export const sections = [
  ["Availability and HTTP", [
    panel("Scrape availability and age", count, "up=0 is a failed scrape. No series means unavailable, not healthy. Use the seconds panels for latency.",
      q(up, "{{instance}} up")),
    panel("Scrape duration / last sample age", seconds, "Scrape budget is 3s; timestamp only reflects the current up sample.", q(select("scrape_duration_seconds"), "scrape"), q(`time() - timestamp(${up})`, "sample age")),
    panel("HTTP throughput", "reqps", "Server responses only (not transport failures). 5m rate. Healthy idle can be 0; scrape down is N/A.",
      q(`(${sum(rated(http + "_count"))} or ${healthyZero})`, "requests/s")),
    panel("HTTP samples / expected conflicts / system errors", count, "5m request estimates. Expected 409 is not 5xx; other 409s are not included in that line.",
      q(requests, "all"), q(counter(http + "_count", "", 'status="409",outcome="EXPECTED_REJECTION"'), "expected 409"), q(errors, "5xx")),
    panel("HTTP latency p50 / p95 / p99", seconds, "5m, min 20 histogram samples. Disabled buckets / sparse traffic = N/A. Upper bound is the configured final finite bucket; never average instance percentiles.",
      ...[0.5, 0.95, 0.99].map(n => q(quantile(n), "p" + n * 100))),
    panel("HTTP server error ratio", percent, "5m errors / requests. Zero denominator = N/A; no 5xx with traffic = 0%. Alert has a separate 20-request floor.", q(errorRatio, "5xx / all")),
  ]],
  ["JVM and database", [
    panel("JVM memory", "bytes", "Heap and non-heap usage by area (not container RSS).",
      q(sum(gauge("jvm_memory_used_bytes"), "instance,area"), "{{instance}} {{area}}")),
    panel("JVM threads", count, "Live and peak thread measurements.", q(gauge("jvm_threads_live_threads"), "live"), q(gauge("jvm_threads_peak_threads"), "peak")),
    panel("GC pause time", seconds, "5m cumulative pause time increase (seconds), not HTTP latency.", q(counter("jvm_gc_pause_seconds_sum"), "5m pause")),
    panel("Process and system CPU", percent, "JVM process and observed system utilization, not a capacity test.", q(gauge("process_cpu_usage"), "process"), q(gauge("system_cpu_usage"), "system")),
    panel("Hikari active / max", percent, "Per pool and replica. No aggregation across distinct connection pools.", q(poolRatio, "{{instance}} {{pool}}")),
    panel("Hikari pending / timeouts", count, "Current waiting threads vs 5m timeout count. Read pool-specific labels.", q(gauge("hikaricp_connections_pending"), "{{pool}} pending"), q(counter("hikaricp_connections_timeout_total", "pool"), "{{pool}} 5m timeouts")),
    panel("MySQL shared connections and row waits", count, "Independent shared DB gauge, not the sum of replicas.", q(shared("reservation_mysql_connections_current"), "connections"), q(shared("reservation_mysql_row_lock_waits_current"), "row waits")),
    panel("MySQL collector freshness", seconds, "35s budget. Disabled/missing has no sample. Do not infer zero DB activity.", q(mysqlAge, "last success age")),
    panel("Catalog / availability read mean", seconds, "Per operation and outcome. 5m mean, not SQL p95. Empty series when the query is unused.",
      q(`(${sum(rated("reservation_db_read_seconds_sum"), "operation,outcome")} / ${sum(rated("reservation_db_read_seconds_count"), "operation,outcome")}) and (${sum(rated("reservation_db_read_seconds_count"), "operation,outcome")} > 0)`, "{{operation}} {{outcome}}")),
  ]],
  ["Redis and reservation creation", [
    panel("Detail cache hit ratio", percent, "hit / (hit+miss), excluding lookup errors. Off/no data or no successful lookup is N/A.", q(hitRatio, "{{cache}}")),
    panel("Cache errors and fallback", count, "5m path failures vs DB fallback loader calls. Fallback is not a successful cache hit.", q(counter("reservation_cache_errors_total", "cache,operation"), "{{cache}} {{operation}}"), q(counter("reservation_cache_load_seconds_count", "cache,outcome", 'source="fallback"'), "{{cache}} fallback {{outcome}}")),
    panel("Room lock wait p95", seconds, "5m, at least 20 observations incl. failed waits; no samples = N/A.", q(lockQuantile(0.95), "wait p95")),
    panel("Room lock outcomes and retries", count, "5m attempts by outcome, not final bookings. Redis failure and contention are distinct.",
      q(counter("reservation_creation_lock_wait_seconds_count", "outcome"), "wait {{outcome}}"), q(counter("reservation_creation_lock_hold_seconds_count", "outcome"), "hold {{outcome}}"), q(counter("reservation_creation_retry_total", "outcome"), "retry {{outcome}}")),
    panel("Create: HTTP result versus DB commit", count, "5m. HTTP 201, durable creation commit and service outcomes are distinct. A post-commit 503 or lost HTTP response is not proof of rollback. Do not replay.",
      q(counter(http + "_count", "", 'method="POST",uri="/api/v1/reservations",status="201"'), "HTTP 201"),
      q(counter("reservation_creation_commit_total"), "DB commit"), q(counter("reservation_creation_result_total", "outcome"), "{{outcome}}")),
  ]],
  ["Kafka and Transactional Outbox", [
    panel("Outbox pending now", count, "Shared DB snapshot (max across reporters, not sum). Blocked rows have an earlier pending event of their aggregate. Above collector cap, stale or disabled = N/A.",
      q(pending, "pending"), q(blocked, "waiting for predecessor")),
    panel("Oldest pending and collector freshness", seconds, "Real zero for a known empty backlog. Missing/NaN is not zero. Kafka freshness does not imply a committed offset on every partition.",
      q(oldest, "oldest pending"), q(outboxAge, "Outbox collector age"), q(kafkaAge, "lag collector age")),
    panel("Committed consumer lag", count, "End minus committed next offset per partition (max across reporters). Uncommitted partition = N/A. Zero lag does not prove ordering or prove every partition is observed.", q(lag, "partition {{partition}}")),
    panel("Publication and consumption outcomes", count, "5m. ACK belongs to producer, PUBLISHED to Outbox and processed to ledger transaction. These are not a reservation counter.",
      q(counter("reservation_outbox_send_seconds_count", "outcome"), "send {{outcome}}"), q(counter("reservation_outbox_head_failure_total", "outcome"), "head {{outcome}}"),
      q(counter("reservation_outbox_published_rows_total", "outcome"), "Outbox {{outcome}}"), q(counter("reservation_consumer_ledger_total"), "ledger commits"), q(counter("reservation_consumer_processing_seconds_count", "outcome"), "consumer {{outcome}}")),
    panel("Publication and processing delays", seconds, "5m means. Record-to-ACK and event age are wall-clock observations; send/processing elapsed are execution timers.",
      ...[["outbox_record_to_ack", "record → ACK"], ["outbox_poll", "poll"], ["consumer_processing", "processing"], ["consumer_event_age", "event age"]]
        .map(([name, legend]) => q(mean("reservation_" + name + "_seconds"), legend))),
    panel("Consumer retries and DLT", count, "5m. DLT recovery does not imply replay or successful business processing.",
      q(counter("reservation_consumer_retry_total", "outcome"), "retry {{outcome}}"), q(counter("reservation_consumer_dlt_total", "outcome"), "DLT {{outcome}}")),
  ]],
];

const onTraffic = expr => `((${expr}) and (${requests} >= 20)) or ((${requests} < 20) * 0)`;
const conditionalZero = expr => `(${expr} or ${healthyZero})`; // for known event counters that may not yet exist
const flag = (expr, op, value) => `(${expr}) ${op} bool ${value}`;
const any = expr => `max(${expr})`;
const rule = (id, title, expr, hold, area, summary) => ({ id, title, expr, hold, area, summary });
export const rules = [
  rule("scrape", "Reservation target scrape unavailable", "(min(" + up + ") or vector(0)) == bool 0", "30s", "scrape", "Target failed or all targets missing for two scrape intervals."),
  rule("scrape-budget", "Reservation scrape close to timeout", flag(any(gauge("scrape_duration_seconds")), ">", 2), "1m", "scrape", "Scrape exceeds 2s of the 3s timeout repeatedly."),
  rule("mysql-stale", "MySQL collector stale or missing", `(${flag(any(mysqlAge), ">", 35)} or (${healthyZero} + 1))`, "45s", "collectors", "MySQL collector expected in the isolated overlay; last success missing or >35s old."),
  rule("event-stale", "Outbox or Kafka collector stale or missing", `clamp_max((${flag(any(outboxAge), ">", 35)} or (${healthyZero} + 1)) + (${flag(any(kafkaAge), ">", 35)} or (${healthyZero} + 1)), 1)`, "45s", "collectors", "Last success for Outbox or Kafka collector is missing or >35s old."),
  rule("5xx", "Sustained HTTP 5xx ratio", onTraffic(flag(errorRatio, ">", 0.05)), "1m", "http", "Over 5% server errors with 20 requests in 5m. Expected 409 is excluded."),
  rule("latency", "Sustained HTTP p95 latency", onTraffic(flag(quantile(0.95), ">", 1)), "1m", "http", "p95 >1s with 20+ HTTP/bucket samples in 5m. Buckets missing at this volume is No Data."),
  rule("pool", "Hikari saturation", `max((${poolRatio} > bool 0.9) * (${gauge("hikaricp_connections_pending")} > bool 0))`, "1m", "db", "Over 90% active and waiting threads in the same pool."),
  rule("pool-timeout", "Hikari acquisition timeouts", flag(conditionalZero(counter("hikaricp_connections_timeout_total")), ">=", 1), "30s", "db", "At least one acquisition timeout in 5m."),
  rule("cache-lock", "Redis cache or lock failures", flag(`(${conditionalZero(counter("reservation_cache_errors_total"))} + ${conditionalZero(counter("reservation_creation_lock_wait_seconds_count", "", 'outcome="redis_failure"'))} + ${conditionalZero(counter("reservation_creation_lock_hold_seconds_count", "", 'outcome="redis_failure"'))})`, ">=", 3), "30s", "redis", "At least three cache errors / lock Redis failures in 5m; compare cache fallback against write failures."),
  rule("old-pending", "Outbox oldest pending beyond drain budget", flag(oldest, ">", 60), "30s", "kafka", "Oldest pending >60s (longer than the 50s isolated drain check)."),
  rule("committed-lag", "Kafka committed lag persists", flag(any(lag), ">=", 10), "1m", "kafka", "At least 10 committed-offset lag on an observed partition. Idle partitions might have no committed offset."),
  rule("dlt", "Consumer DLT recovery or failure", flag(counter("reservation_consumer_dlt_total", "", 'outcome=~"recovered|failure"'), ">=", 1), "30s", "kafka", "A DLT recovery or publication failure occurred in 5m; investigate instead of replaying."),
];
