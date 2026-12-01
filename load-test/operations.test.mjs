import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { argumentsFor, checkResource, GRAFANA_PROVISIONING, MONITOR_IMAGES, OWNED, projectOf, servicesFor } from "./config.mjs";
import { dashboardUid, datasource, rules, sections } from "../infra/observability/operations.mjs";

const read = file => JSON.parse(readFileSync(new URL("../infra/observability/" + file, import.meta.url)));
test("deterministic provisioned panels and Grafana-only alert rule wiring", () => {
  execFileSync(process.execPath, ["infra/observability/render-operations.mjs", "--check"]);
  const dashboard = read("dashboard.json");
  const alerts = read("alerting.json");
  assert.equal(dashboard.uid, dashboardUid);
  assert.deepEqual(dashboard.panels.filter(p => p.type === "timeseries").map(p => p.title),
    sections.flatMap(([, items]) => items.map(p => p.title)));
  const provisioned = alerts.groups.flatMap(g => g.rules);
  assert.equal(new Set(provisioned.map(r => r.uid)).size, rules.length);
  for (const rule of provisioned) {
    assert.equal(rule.noDataState, "NoData");
    assert.equal(rule.execErrState, "Error");
    assert.equal(rule.data[0].datasourceUid, datasource.uid);
    assert.equal(rule.data[0].model.instant, true);
    assert.match(rule.annotations.runbook_url, /\/runbook\.md#[a-z]+$/);
    assert.ok(dashboard.panels.some(panel => panel.type === "timeseries" && String(panel.id) === rule.annotations.__panelId__));
  }
  assert.deepEqual(alerts.muteTimes[0].time_intervals, [{}]);
  assert.deepEqual(alerts.policies[0].routes[0].object_matchers, [["alertname", "=~", ".+"]]);
  assert.equal(alerts.contactPoints.length, 1);
  assert.match(alerts.contactPoints[0].receivers[0].settings.addresses, /\.invalid$/);
  assert.match(readFileSync(new URL("../infra/observability/compose.yaml", import.meta.url), "utf8"), /GF_SMTP_ENABLED: "false"/);
  assert.deepEqual(Object.values(GRAFANA_PROVISIONING), ["dashboard-provider.json", "dashboard.json", "alerting.json"]);
});

test("check commands require confirmation for the exact manifest and never take a target", () => {
  const id = "a".repeat(24);
  for (const action of ["dashboard-check", "alerts-check"]) {
    assert.deepEqual(argumentsFor([action, id, "--confirm=" + id]), { action, id });
    assert.throws(() => argumentsFor([action, id, "--confirm=isolated"]));
    assert.throws(() => argumentsFor([action, id, "--confirm=" + id, "--target=other"]));
  }
});

test("each provisioned Grafana path is an exact read-only bind", () => {
  const id = "a".repeat(24);
  const project = projectOf(id);
  const provisioning = Object.fromEntries(Object.entries(GRAFANA_PROVISIONING).map(([dest, file]) => [dest, "/config/" + file]));
  const sources = { grafana: "/owned/grafana.secret", datasource: "/config/datasource.yml", provisioning };
  const mount = (Destination, Source) => ({ Type: "bind", RW: false, Destination, Source });
  const grafana = {
    Name: "/" + project + "-grafana-1",
    Config: { Image: MONITOR_IMAGES.grafana, Labels: { [OWNED]: id, "com.docker.compose.project": project,
      "com.docker.compose.service": "grafana" } },
    HostConfig: { NetworkMode: project + "_default" },
    Mounts: [{ Type: "volume", RW: true, Destination: "/var/lib/grafana", Name: project + "_grafana-data" },
      mount("/run/monitoring/grafana.secret", sources.grafana),
      mount("/etc/grafana/provisioning/datasources/reservation.yml", sources.datasource),
      ...Object.entries(provisioning).map(([dest, file]) => mount(dest, file))],
  };
  const validate = value => checkResource(value, id, "container", servicesFor({}, "on"), sources);
  assert.doesNotThrow(() => validate(grafana));
  for (const Destination of Object.keys(provisioning)) {
    const modified = structuredClone(grafana);
    const entry = modified.Mounts.find(item => item.Destination === Destination);
    entry.RW = true;
    assert.throws(() => validate(modified), /mount/);
    entry.RW = false;
    entry.Source = "/unowned/other.json";
    assert.throws(() => validate(modified), /mount/);
  }
});
