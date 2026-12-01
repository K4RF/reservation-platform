// Runs only inside the manifest-owned fixture; returns bounded summaries, never raw headers/series.
export async function operationsProbe(password, mode) {
  const auth = "Basic " + Buffer.from("reservation-observer:" + password).toString("base64");
  async function get(base, path) {
    const result = await fetch(base + path, {
      redirect: "error", signal: AbortSignal.timeout(5000),
      headers: base.includes("grafana") ? { Authorization: auth } : {},
    });
    if (!result.ok) throw new Error("Operations endpoint unavailable");
    return result.json();
  }
  const grafana = "http://grafana:3000";
  const fetchGrafana = path => get(grafana, path);
  if (mode === "states") {
    const data = await fetchGrafana("/api/prometheus/grafana/api/v1/rules");
    if (data.status !== "success") throw new Error("Alert states unavailable");
    const states = {};
    for (const group of data.data.groups.filter(g => g.name === "reservation-ops")) {
      for (const r of group.rules) {
        const key = { "Reservation target scrape unavailable": "scrape", "Sustained HTTP p95 latency": "latency" }[r.name];
        if (key) states[key] = { state: r.state, health: r.health,
          alerts: [...new Set(r.alerts.map(a => a.labels.alertname))].sort() };
      }
    }
    if (!states.scrape || !states.latency) throw new Error("Provisioned alert states missing");
    return states;
  }
  const [{ dashboard, meta }, rules, policy] = await Promise.all([
    fetchGrafana("/api/dashboards/uid/reservation-operations"),
    fetchGrafana("/api/v1/provisioning/alert-rules"),
    fetchGrafana("/api/v1/provisioning/policies"),
  ]);
  const panels = dashboard.panels.filter(p => p.type === "timeseries");
  if (!meta.provisioned || panels.length !== 26 || rules.length !== 12 ||
      rules.some(r => r.data[0].datasourceUid !== "reservation-prometheus" || r.isPaused ||
        r.noDataState !== "NoData" || r.execErrState !== "Error") ||
      policy.routes?.[0]?.mute_time_intervals?.[0] !== "reservation-always-muted")
    throw new Error("Grafana provisioning mismatch");
  const panelEvidence = [];
  const q = async expression => {
    const body = await get("http://prometheus:9090", "/api/v1/query?query=" + encodeURIComponent(expression));
    if (body.status !== "success" || body.data.resultType !== "vector") throw new Error("PromQL returned an unexpected result");
    return body.data.result.map(row => Number(row.value[1])).filter(Number.isFinite);
  };
  for (const panel of panels) {
    const series = await Promise.all(panel.targets.map(t => q(t.expr)));
    panelEvidence.push({ id: panel.id, title: panel.title,
      targets: series.map(values => ({ count: values.length, ...(values.length === 1 ? { value: values[0] } : {}) })) });
  }
  await Promise.all(rules.map(rule => q(rule.data[0].model.expr)));
  return { dashboardUid: dashboard.uid, panels: panelEvidence, rules: rules.length, externalNotifications: false };
}
