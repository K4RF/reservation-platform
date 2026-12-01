import { readFileSync, writeFileSync } from "node:fs";
import { dashboardUid, datasource, folder, rules, sections } from "./operations.mjs";

const provider = { apiVersion: 1, providers: [{ name: "reservation-operations", orgId: 1, folder,
  folderUid: "reservation-ops", type: "file", disableDeletion: false, allowUiUpdates: false,
  updateIntervalSeconds: 30, options: { path: "/var/lib/grafana/reservation-dashboards" } }] };
const panels = [];
let y = 0;
for (const [title, items] of sections) {
  panels.push({ id: panels.length + 1, type: "row", title, gridPos: { x: 0, y: y++, w: 24, h: 1 }, collapsed: false });
  for (const [index, item] of items.entries()) {
    panels.push({ id: panels.length + 1, type: "timeseries", title: item.title, description: item.description,
      datasource, gridPos: { x: index % 2 * 12, y: y + Math.floor(index / 2) * 8, w: 12, h: 8 },
      fieldConfig: { defaults: { unit: item.unit, noValue: "N/A", custom: { spanNulls: false } }, overrides: [] },
      targets: item.targets.map((target, i) => ({ ...target, datasource, refId: String.fromCharCode(65 + i), range: true })) });
  }
  y += Math.ceil(items.length / 2) * 8;
}
const dashboard = { uid: dashboardUid, title: "Reservation Platform · Operations", tags: ["reservation", "isolated"],
  schemaVersion: 41, timezone: "utc", editable: false, refresh: "30s", time: { from: "now-30m", to: "now" }, panels };

const expr = { type: "__expr__", uid: "__expr__" };
const relativeTimeRange = { from: 300, to: 0 };
const alertPanels = {
  scrape: "Scrape availability and age", "scrape-budget": "Scrape duration / last sample age",
  "mysql-stale": "MySQL collector freshness", "event-stale": "Oldest pending and collector freshness",
  "5xx": "HTTP server error ratio", latency: "HTTP latency p50 / p95 / p99",
  pool: "Hikari active / max", "pool-timeout": "Hikari pending / timeouts", "cache-lock": "Cache errors and fallback",
  "old-pending": "Oldest pending and collector freshness", "committed-lag": "Committed consumer lag", dlt: "Consumer retries and DLT",
};
const alerting = { apiVersion: 1, groups: [{ orgId: 1, name: "reservation-ops", folder, interval: "10s",
  rules: rules.map(r => ({ uid: "rp-" + r.id, title: r.title, condition: "B", for: r.hold,
    noDataState: "NoData", execErrState: "Error", isPaused: false,
    labels: { scope: "reservation-isolated", area: r.area },
    annotations: { summary: r.summary, runbook_url: "https://github.com/K4RF/reservation-platform/blob/develop/docs/observability/runbook.md#" + r.area,
      __dashboardUid__: dashboardUid, __panelId__: String(panels.find(p => p.title === alertPanels[r.id]).id) },
    data: [{ refId: "A", datasourceUid: datasource.uid, relativeTimeRange,
      model: { datasource, expr: r.expr, refId: "A", instant: true, range: false, intervalMs: 15000, maxDataPoints: 43200 } },
    { refId: "B", datasourceUid: expr.uid, relativeTimeRange: { from: 0, to: 0 },
      model: { datasource: expr, refId: "B", type: "threshold", expression: "A", conditions: [
        { evaluator: { type: "gt", params: [0.5] }, operator: { type: "and" },
          query: { params: ["B"] }, reducer: { type: "last", params: [] }, type: "query" },
      ] } }] })) }],
  // Match all Grafana alert names, including synthetic DatasourceError/NoData alerts.
  // Use a named sink so the config doesn't depend on Grafana's version-specific default receiver.
  // Triple isolation: universal mute, non-routable address, and SMTP off in Compose.
  contactPoints: [{ orgId: 1, name: "reservation-local-disabled",
    receivers: [{ uid: "rp-disabled", type: "email", disableResolveMessage: true,
      settings: { addresses: "notifications-disabled@reservation.invalid" } }] }],
  muteTimes: [{ orgId: 1, name: "reservation-always-muted", time_intervals: [{}] }],
  policies: [{ orgId: 1, receiver: "reservation-local-disabled", group_by: ["alertname"],
    routes: [{ receiver: "reservation-local-disabled", object_matchers: [["alertname", "=~", ".+"]],
      mute_time_intervals: ["reservation-always-muted"] }] }] };

function withRows(object, key) {
  const rows = object[key];
  const head = JSON.stringify({ ...object, [key]: [] }).slice(0, -3);
  return head + "[\n" + rows.map(row => "  " + JSON.stringify(row)).join(",\n") + "\n]}\n";
}
const group = alerting.groups[0];
const renderedAlerting = JSON.stringify({ ...alerting, groups: ["RULE_GROUP"] })
  .replace('"RULE_GROUP"', withRows(group, "rules").trim());
for (const [name, contents] of Object.entries({
  "dashboard-provider.json": JSON.stringify(provider, null, 2) + "\n",
  "dashboard.json": withRows(dashboard, "panels"),
  "alerting.json": renderedAlerting + "\n",
})) {
  const path = new URL(name, import.meta.url);
  if (process.argv.includes("--check")) {
    if (readFileSync(path, "utf8").replaceAll("\r\n", "\n") !== contents) throw new Error("Provisioning drift: " + name);
  } else writeFileSync(path, contents);
}
