import { plan } from "./k6/profiles.js";

export const OWNED = "reservation.load.run";
export const SERVICES = ["mysql", "redis", "kafka", "backend", "fixture"];
export const GRAFANA_PROVISIONING = {
  "/etc/grafana/provisioning/dashboards/reservation.yml": "dashboard-provider.yml",
  "/var/lib/grafana/reservation-dashboards/operations.json": "dashboard.json",
  "/etc/grafana/provisioning/alerting/reservation.json": "alerting.json",
};
export const MONITOR_IMAGES = {
  prometheus: "prom/prometheus:v3.13.5@sha256:aafa9d694e6a883c02db516d9f6e5b84e14195f49a2a6456a4cca815edda72b9",
  grafana: "grafana/grafana:13.3.2@sha256:81556409ba48b2b922e0adb69a2511337d8ba7578f11962eefa6149a2d815101",
};
export const servicesFor = (workload, monitoring, recovery) => [...SERVICES,
  ...(workload.creation === "peer" || recovery ? ["backend-peer"] : []), ...(monitoring ? Object.keys(MONITOR_IMAGES) : [])];
export const VOLUMES = ["mysql-data", "kafka-data", "kafka-config", "kafka-secrets", "media", "fixture-data"];
export const volumesFor = (services, recovery) => [...VOLUMES, ...(recovery === "aof" ? ["redis-data"] : []), ...Object.keys(MONITOR_IMAGES)
  .filter((service) => services.includes(service)).map((service) => service + "-data")];
export const K6 = "grafana/k6:2.0.0@sha256:a33a0cfdc4d2483d6b7a3a22e726a499ff2831a671a49239104cd34a9937523c";
export const hostEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(path|pathext|systemroot|systemdrive|windir|comspec|home|homedrive|homepath|userprofile|appdata|localappdata|programdata|programfiles(?:\(x86\))?|programw6432|temp|tmp|tmpdir|lang)$/i.test(key)));
export const projectOf = (id) => "reservation-load-" + id;
export function validateId(id) {
  if (!/^[a-f0-9]{24}$/.test(id)) throw new Error("Expected the exact generated 24-character run ID");
  return id;
}
export function checkStay(date, now = Date.now()) {
  const ms = Date.parse(date + "T00:00:00Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(ms) ||
      new Date(ms).toISOString().slice(0, 10) !== date || ms - now < 9 * 86400000 || ms - now > 150 * 86400000)
    throw new Error("The stay start must be a real YYYY-MM-DD between 9 and 150 days from now");
}
export function checkOutboxPoll(profile, value) {
  if (value !== undefined && (!["lifecycle-write", "lifecycle-history"].includes(profile) ||
      !["1s", "250ms"].includes(value)))
    throw new Error("Outbox poll comparison requires lifecycle-write/history and 1s or 250ms");
}
function checkMonitoring(profile, value) {
  if (value !== undefined && (value !== "on" || profile === "create-peer"))
    throw new Error("Monitoring requires --monitoring=on and one backend");
}
function checkHttpMetrics(profile, monitoring, value) {
  if (value !== undefined && (monitoring !== "on" || !["read-heavy", "mixed", "final-mixed", "create-hot", "create-distributed"].includes(profile) ||
      !["base", "histogram"].includes(value)))
    throw new Error("HTTP metric verification requires a supported monitored read/mixed/creation profile");
}
function checkRecovery(profile, cache, monitoring, value) {
  if (value !== undefined && (!["volatile", "aof"].includes(value) || profile !== "lifecycle-broker-down" ||
      cache !== "warm" || monitoring !== "on"))
    throw new Error("Recovery requires lifecycle-broker-down, warm cache, monitoring and volatile or aof policy");
  if (profile === "lifecycle-broker-down" && cache === "warm" && value === undefined)
    throw new Error("Broker outage with warm cache is reserved for the recovery comparison");
}
function checkRequestKey(profile, value) {
  if (value !== undefined && (profile !== "lifecycle-write" || value !== "on"))
    throw new Error("Synthetic request keys require lifecycle-write and --request-key=on");
}
export function argumentsFor([action, ...args]) {
  if (!["prepare", "run", "stop", "reset", "cleanup", "monitor-check", "dashboard-check", "alerts-check", "fault-check"].includes(action))
    throw new Error("See load-test/README.md for supported commands");
  const supported = action === "prepare" ?
    ["confirm", "seed", "stay", "profile", "cache", "room", "catalog-size", "outbox-poll", "monitoring", "http-metrics", "recovery", "request-key"] :
    action === "fault-check" ? ["confirm", "fault"] : ["confirm"];
  const id = action === "prepare" ? null : validateId(args.shift());
  const values = {};
  while (args.length) {
    const [key, value, extra] = args.shift().split("=");
    if (!key.startsWith("--") || !supported.includes(key.slice(2)) || !value ||
        extra !== undefined || Object.hasOwn(values, key.slice(2))) throw new Error("Unsupported or repeated option");
    values[key.slice(2)] = value;
  }
  if (values.confirm !== (id ?? "isolated"))
    throw new Error("Explicit confirmation required (--confirm=isolated or --confirm=<run ID>)");
  if (action === "fault-check") {
    if (!["mysql", "redis"].includes(values.fault)) throw new Error("Expected --fault=mysql or --fault=redis");
    return { action, id, fault: values.fault };
  }
  if (action !== "prepare") return { action, id };
  const { seed, stay, profile = "baseline", cache = "warm", room = "distributed" } = values;
  if (!/^[1-9]\d{0,5}$/.test(seed)) throw new Error("Expected integer --seed=1..999999");
  checkStay(stay);
  const catalogSize = values["catalog-size"];
  const outboxPoll = values["outbox-poll"];
  const monitoring = values.monitoring;
  const httpMetrics = values["http-metrics"];
  checkOutboxPoll(profile, outboxPoll);
  checkMonitoring(profile, monitoring);
  checkHttpMetrics(profile, monitoring, httpMetrics);
  const recovery = values.recovery;
  checkRecovery(profile, cache, monitoring, recovery);
  const requestKey = values["request-key"];
  checkRequestKey(profile, requestKey);
  return { action, seed: Number(seed), stay, profile, cache, room, catalogSize, outboxPoll, monitoring, httpMetrics, recovery, requestKey,
    workload: plan(profile, cache, room, catalogSize) };
}
export function checkManifest(value, id, engine, requireIdentities = true) {
  if (!value || value.schema !== 1 || value.id !== id || value.project !== projectOf(id) ||
      value.engine !== engine || !/^[a-f0-9]{40}$/.test(value.source) || !/^[a-f0-9]{64}$/.test(value.jarSha256) ||
      !Number.isInteger(value.seed) || value.seed < 1 || value.seed > 999999 ||
      !/^\d{4}-\d{2}-\d{2}$/.test(value.stay) ||
      !["preparing", "prepared", "running", "passed", "failed"].includes(value.state) ||
      JSON.stringify(plan(value.profile, value.cache, value.room, value.catalogSize)) !== JSON.stringify(value.workload))
    throw new Error("Invalid run manifest or wrong Docker engine");
  checkOutboxPoll(value.profile, value.outboxPoll);
  checkMonitoring(value.profile, value.monitoring);
  checkHttpMetrics(value.profile, value.monitoring, value.httpMetrics);
  checkRecovery(value.profile, value.cache, value.monitoring, value.recovery);
  checkRequestKey(value.profile, value.requestKey);
  if (requireIdentities && ["prepared", "running", "passed"].includes(value.state) &&
      (!/^sha256:[a-f0-9]{64}$/.test(value.generatorImage) ||
        !/^[a-f0-9]{64}$/.test(value.harnessSha256) ||
        !/^[a-f0-9]{64}$/.test(value.network) ||
        servicesFor(value.workload, value.monitoring, value.recovery).some((service) => !/^[a-f0-9]{64}$/.test(value.resources?.[service])) ||
        (value.monitoring && Object.keys(MONITOR_IMAGES).some((svc) => !/^sha256:[a-f0-9]{64}$/.test(value.images?.[svc])))))
    throw new Error("Missing manifest resource identities");
  return value;
}

function sameSource(actual, expected) {
  const normalize = (s) => {
    const p = (s ?? "").replaceAll("\\", "/")
      .replace(/^\/(?:run\/desktop\/mnt\/host|host_mnt)\/([a-z])\//i, "$1:/");
    return /^[a-z]:\//i.test(p) ? p.toLowerCase() : p;
  };
  return normalize(actual) === normalize(expected);
}

export function checkResource(record, expectedId, kind, services = SERVICES, monitorSources = {}, recovery) {
  const project = projectOf(expectedId);
  const labels = kind === "container" ? record.Config.Labels : record.Labels;
  if (labels?.[OWNED] !== expectedId || labels?.["com.docker.compose.project"] !== project)
    throw new Error("Foreign " + kind + " in run scope");
  if (kind === "network" && (record.Name !== project + "_default" || !record.Internal || record.Driver !== "bridge"))
    throw new Error("Run network is not a private bridge");
  if (kind === "volume" && (!volumesFor(services, recovery).some((name) => record.Name === project + "_" + name) ||
      record.Driver !== "local" || Object.keys(record.Options ?? {}).length))
    throw new Error("Unexpected storage in run scope");
  if (kind === "container") {
    const service = labels["com.docker.compose.service"];
    const suffix = service === "k6" ? "k6" : service + "-1";
    const bindTargets = { backend: ["/app.jar", "/Observe.java"],
      "backend-peer": ["/app.jar", "/Observe.java"],
      fixture: ["/fixture.mjs", "/catalog-cases.mjs", "/detail-cases.mjs", "/stay-cases.mjs", "/creation-cases.mjs",
        "/lifecycle-cases.mjs"],
      k6: ["/scripts", "/results"] };
    const monitoring = services.includes("prometheus");
    const monitorBinds = !monitoring ? {} : {
      backend: { "/run/monitoring/scrape.secret": monitorSources.scrape,
        "/run/monitoring/mysql.secret": monitorSources.mysql },
      prometheus: { "/run/monitoring/scrape.secret": monitorSources.scrape,
        "/etc/prometheus/prometheus.yml": monitorSources.prometheus },
      grafana: { "/run/monitoring/grafana.secret": monitorSources.grafana,
        "/etc/grafana/provisioning/datasources/reservation.yml": monitorSources.datasource,
        ...Object.fromEntries(Object.keys(GRAFANA_PROVISIONING).map(dest => [dest, monitorSources.provisioning?.[dest]])) },
    }[service] ?? {};
    const mounts = record.Mounts ?? [];
    const monitorVolumes = { prometheus: "/prometheus", grafana: "/var/lib/grafana" };
    const aof = recovery === "aof";
    if (service === "redis" && recovery &&
        (JSON.stringify(record.Config.Cmd) !== JSON.stringify(aof ?
          ["redis-server", "--save", "", "--appendonly", "yes", "--appendfsync", "everysec"] :
          ["redis-server", "--save", "", "--appendonly", "no"]) ||
          (aof ? (Object.hasOwn(record.HostConfig.Tmpfs ?? {}, "/data") ||
            !mounts.some((m) => m.Type === "volume" && m.Destination === "/data")) :
            !Object.hasOwn(record.HostConfig.Tmpfs ?? {}, "/data"))))
      throw new Error("Unexpected Redis persistence policy");
    if (![...services, "k6"].includes(service) || record.Name !== "/" + project + "-" + suffix ||
        record.HostConfig.NetworkMode !== project + "_default" ||
        Object.keys(record.NetworkSettings?.Networks ?? {}).some((name) => name !== project + "_default") ||
        Object.keys(record.HostConfig.PortBindings ?? {}).length ||
        record.HostConfig.Privileged || record.HostConfig.PublishAllPorts ||
        (Object.hasOwn(MONITOR_IMAGES, service) && (record.Config.Image !== MONITOR_IMAGES[service] ||
          !mounts.some((m) => m.Type === "volume" && m.Destination === monitorVolumes[service]))) ||
        Object.keys(monitorBinds).some((dest) => !mounts.some((m) => m.Type === "bind" && m.Destination === dest)) ||
        mounts.some((m) => {
          if (m.Type === "volume") {
            if (service === "redis" || m.Name === project + "_redis-data")
              return service !== "redis" || !aof || m.Name !== project + "_redis-data" || m.Destination !== "/data" || !m.RW;
            if (Object.hasOwn(monitorVolumes, service))
              return m.Name !== project + "_" + service + "-data" || m.Destination !== monitorVolumes[service] || !m.RW;
            return !VOLUMES.some((v) => m.Name === project + "_" + v);
          }
          if (m.Type === "bind") {
            if (Object.hasOwn(monitorBinds, m.Destination))
              return !monitorBinds[m.Destination] || m.RW || !sameSource(m.Source, monitorBinds[m.Destination]);
            return !bindTargets[service]?.includes(m.Destination) || (m.Destination !== "/results" && m.RW);
          }
          return m.Type !== "tmpfs" || service !== "redis" || m.Destination !== "/data";
        }))
      throw new Error("Unexpected service, host exposure, or mount in run scope");
  }
}
