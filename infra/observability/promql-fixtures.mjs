import { writeFileSync } from "node:fs";
import { errorRatio, hitRatio, quantile, requests, rules, sections } from "./operations.mjs";

const metric = (name, labels, values) => ({ series: `${name}{job="reservation",${labels}}`, values });
const sample = (value, labels = "{}") => ({ labels, value });
const expected = (expr, ...exp_samples) => ({ expr, eval_time: "5m", exp_samples });
const id = key => rules.find(r => r.id === key).expr;
const query = title => sections.flatMap(([, panels]) => panels).find(p => p.title === title).targets[0].expr;
const up = (instance, values = "1+0x5") => metric("up", `instance="${instance}"`, values);
const h = "http_server_requests_seconds_";
const http = (suffix, labels, values) => metric(h + suffix, 'instance="a",' + labels, values);
const file = { evaluation_interval: "1m", fuzzy_compare: true, tests: [
  { name: "weighted buckets, traffic floor, bounded 5xx, stale replica excluded", interval: "1m",
    input_series: [
      up("a"), up("b", "1 1 1 1 1 0"),
      http("count", 'status="200"', "0+8x5"),
      http("count", 'status="503",outcome="SERVER_ERROR"', "0+1x5"),
      http("count", 'status="409",outcome="EXPECTED_REJECTION"', "0+1x5"),
      metric(h + "count", 'instance="b",status="200"', "0+100x5"),
      ...[["0.5", 5], ["1", 8], ["3", 10], ["+Inf", 10]].map(([le, n]) => http("bucket", `le="${le}"`, `0+${n}x5`)),
    ],
    promql_expr_test: [
      expected(requests, sample(50)), expected(errorRatio, sample(0.1)), expected(quantile(0.5), sample(0.5)),
      expected(quantile(0.95), sample(2.5)), expected(quantile(0.99), sample(2.9)),
      expected(id("5xx"), sample(1)), expected(id("latency"), sample(1)), expected(id("scrape"), sample(1)),
    ] },
  { name: "healthy target with no requests has no ratio or percentile", interval: "1m", input_series: [up("a")],
    promql_expr_test: [
      expected(requests, sample(0)), expected(errorRatio), expected(quantile(0.95)),
      expected(id("5xx"), sample(0)), expected(id("latency"), sample(0)), expected(id("scrape"), sample(0)),
      expected(id("mysql-stale"), sample(1)),
    ] },
  { name: "counter reset and disabled histogram are different conditions", interval: "1m",
    input_series: [up("a"), http("count", 'status="200"', "10 20 30 2 12 22")],
    promql_expr_test: [expected(requests, sample(40)), expected(errorRatio, sample(0)), expected(quantile(0.95)),
      expected(id("latency"))] },
  { name: "shared backlog, collector freshness, partition lag and cache denominators", interval: "1m",
    input_series: [
      up("a"), up("b"),
      metric("reservation_outbox_pending", 'instance="a"', "4+0x5"),
      metric("reservation_outbox_pending", 'instance="b"', "4+0x5"),
      metric("reservation_consumer_committed_lag", 'instance="a",partition="0"', "12+0x5"),
      metric("reservation_consumer_committed_lag", 'instance="b",partition="0"', "12+0x5"),
      metric("reservation_mysql_collector_last_success_timestamp_seconds", 'instance="a"', "200+0x5"),
      metric("reservation_cache_lookup_total", 'instance="a",cache="room-detail",outcome="miss"', "0+2x5"),
      metric("reservation_cache_lookup_total", 'instance="a",cache="room-detail",outcome="error"', "0+50x5"),
      metric("reservation_cache_lookup_total", 'instance="a",cache="accommodation-detail",outcome="hit"', "0+0x5"),
    ],
    promql_expr_test: [
      expected(query("Outbox pending now"), sample(4)),
      expected(query("Committed consumer lag"), sample(12, '{partition="0"}')),
      expected(hitRatio, sample(0, '{cache="room-detail"}')),
      expected(id("mysql-stale"), sample(1)), expected(id("committed-lag"), sample(1)),
    ] },
  { name: "down or missing data remains absent except for scrape indicator", interval: "1m",
    input_series: [up("a", "1 1 1 1 1 0"), metric("reservation_outbox_pending", 'instance="a"', "0+0x5")],
    promql_expr_test: [expected(id("scrape"), sample(1)), expected(id("latency")), expected(id("mysql-stale")),
      expected(query("Outbox pending now"))] },
  { name: "Redis first failure needs a zero baseline before its positive sample", interval: "1m",
    input_series: [up("a"),
      metric("reservation_cache_errors_total", 'instance="a",cache="room-detail",operation="get"', "0 0 0 0 0 4"),
      metric("reservation_creation_lock_wait_seconds_count", 'instance="a",outcome="redis_failure"', "0 0 0 0 0 1"),
    ],
    promql_expr_test: [expected(id("cache-lock"), sample(1))] },
] };
writeFileSync(process.argv[2], JSON.stringify(file, null, 2) + "\n");
