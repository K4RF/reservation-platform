import { performance } from "node:perf_hooks";
import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

const warmups = 5;
const samples = 30;
function check(ok, reason) {
  if (!ok) throw new Error("LiteAPI isolated benchmark: " + reason);
}
const hash = (value) => createHash("sha256").update(value).digest("hex");
function read(path, limit) {
  const metadata = lstatSync(path);
  check(
    metadata.isFile() && metadata.nlink === 1 && metadata.size <= limit,
    "unsafe backup file",
  );
  const bytes = readFileSync(path);
  check(bytes.length <= limit, "oversized backup file");
  return bytes;
}

export function readDemoBenchmarkBackup(local, id) {
  check(/^liteapi-backup-[A-Za-z0-9]{6}$/.test(id), "invalid backup ID");
  const dir = join(local, id);
  check(
    realpathSync(dir) === dir && lstatSync(dir).isDirectory(),
    "unsafe backup directory",
  );
  const manifest = JSON.parse(read(join(dir, "backup.json"), 16 * 1024));
  const proof = JSON.parse(read(join(dir, "verification.json"), 16 * 1024));
  const database = read(join(dir, "database.sql"), 4 * 1024 * 1024);
  const media = read(join(dir, "media.json"), 16 * 1024);
  check(
    manifest.version === 1 &&
      manifest.classification === "liteapi-isolated-text-pilot" &&
      manifest.publishable === false &&
      manifest.schema === 6 &&
      /^[a-f0-9]{64}$/.test(manifest.datasetSha256) &&
      manifest.sqlSha256 === hash(database) &&
      manifest.mediaSha256 === hash(media) &&
      media.toString() === "[]\n",
    "backup binding invalid",
  );
  check(
    proof.version === 1 &&
      proof.purpose === "pilot-import-and-restore" &&
      proof.schema === 6 &&
      proof.datasetSha256 === manifest.datasetSha256 &&
      proof.backupSha256 === manifest.sqlSha256 &&
      proof.independentRestore === true &&
      proof.productionReady === false &&
      proof.stays === 1 &&
      proof.dryRunWrites === 0 &&
      proof.duplicateWrites === 0 &&
      proof.restoredReplayWrites === 0 &&
      Number.isInteger(proof.rooms) &&
      proof.rooms > 0 &&
      proof.rooms <= 20 &&
      proof.mediaFiles === 0 &&
      proof.demo?.daysPerRoom === 180 &&
      proof.demo.replayWrites === 0 &&
      proof.demo.restored === true &&
      proof.demo.priceRows === 180 * proof.rooms &&
      proof.demo.inventoryRows === 180 * proof.rooms &&
      /^\d{4}-\d{2}-\d{2}$/.test(proof.demo.firstNight),
    "missing 180-day restore receipt",
  );
  const start = Date.parse(proof.demo.firstNight + "T00:00:00Z");
  check(Number.isFinite(start), "invalid demo window");
  const night = (offset) =>
    new Date(start + offset * 86_400_000).toISOString().slice(0, 10);
  check(
    night(0) === proof.demo.firstNight &&
      night(180) === proof.demo.endExclusive,
    "demo window mismatch",
  );
  return { dir, database, manifest, proof, night };
}

export function dumpIsolatedDemo(compose) {
  return compose([
    "exec",
    "-T",
    "mysql",
    "sh",
    "-c",
    'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysqldump -u root --single-transaction --skip-add-drop-table --set-gtid-purged=OFF --no-tablespaces --skip-triggers --skip-comments --hex-blob --order-by-primary "$MYSQL_DATABASE"',
  ]);
}

export function restoreSealedDemo({ backup, sql, compose, schema }) {
  check(
    sql("SELECT DATABASE()") === "reservation_integration" &&
      sql(
        "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE()",
      ) === "0",
    "benchmark requires an empty isolated database",
  );
  sql(backup.database.toString("utf8"));
  schema("inspect");
  check(
    hash(dumpIsolatedDemo(compose)) === backup.manifest.sqlSha256 &&
      Number(sql("SELECT COUNT(*) FROM room_daily_prices")) ===
        backup.proof.demo.priceRows &&
      Number(sql("SELECT COUNT(*) FROM room_inventories")) ===
        backup.proof.demo.inventoryRows &&
      sql("SELECT COUNT(*) FROM catalog_media") === "0",
    "benchmark restore differs from sealed backup",
  );
}

export async function benchmarkRestoredDemo({
  backup,
  sql,
  compose,
  schema,
  scratch,
  apiOrigin,
  startBackend,
}) {
  restoreSealedDemo({ backup, sql, compose, schema });
  const media = join(scratch, "media");
  mkdirSync(media, { mode: 0o700 });
  await startBackend(media, true);
  const stayId = Number(
    sql(
      "SELECT accommodation_id FROM catalog_import_mappings WHERE provider='liteapi' AND entity_kind='ACCOMMODATION';",
    ),
  );
  const result = await measureLiteApiCatalog({
    sql,
    stayId,
    roomCount: backup.proof.rooms,
    night: backup.night,
    get: async (route) => {
      const response = await fetch(apiOrigin + route, {
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      if (response.status !== 200) {
        await response.body?.cancel();
        check(false, "benchmark HTTP failed");
      }
      return response.json();
    },
  });
  const results = mkdtempSync(
    join(dirname(backup.dir), "liteapi-performance-"),
  );
  writeFileSync(
    join(results, "performance.json"),
    JSON.stringify(
      {
        ...result,
        datasetSha256: backup.manifest.datasetSha256,
        backupSha256: backup.manifest.sqlSha256,
        demo: backup.proof.demo,
      },
      null,
      2,
    ) + "\n",
    { flag: "wx", mode: 0o600, flush: true },
  );
  console.log(
    JSON.stringify({ ...result, evidence: ".local/" + basename(results) }),
  );
}
export function sqlKind(sql) {
  const text = sql.replaceAll("`", "").trim();
  if (/^with\s+active_locations\s+as\s*\(/i.test(text)) return "suggestion";
  if (!/^select\s/i.test(text)) return null;
  const match = /\bfrom\s+(accommodations|rooms)\b/i.exec(text);
  if (!match) return null;
  return (
    match[1].toLowerCase() +
    (/^select\s+count\s*\(/i.test(text)
      ? "-count"
      : /^select\s+distinct(?:row)?\s+(?:\w+\s*\.\s*)?time_zone\b/i.test(text)
        ? "-time-zone"
        : "-content")
  );
}
const lines = (value) =>
  value ? value.split(/\r?\n/).map((line) => JSON.parse(line)) : [];
const metrics = ["calls", "timerPs", "rowsExamined"];
function snapshot(sql) {
  return lines(
    sql(`
SELECT JSON_OBJECT('id',DIGEST,'text',DIGEST_TEXT,'calls',COUNT_STAR,'timerPs',SUM_TIMER_WAIT,'rowsExamined',SUM_ROWS_EXAMINED)
FROM performance_schema.events_statements_summary_by_digest
WHERE SCHEMA_NAME='reservation_integration' AND DIGEST IS NOT NULL;
`),
  )
    .map(({ id, text, ...stats }) => ({ id, kind: sqlKind(text), ...stats }))
    .filter((row) => row.kind);
}
function delta(before, after) {
  const prior = new Map(before.map((row) => [row.id, row]));
  const totals = {};
  for (const { id, kind, ...values } of after) {
    const change = Object.fromEntries(
      metrics.map((key) => [key, values[key] - (prior.get(id)?.[key] ?? 0)]),
    );
    check(
      metrics.every((key) => change[key] >= 0),
      "SQL statistics reset",
    );
    if (!change.calls) continue;
    const aggregate = (totals[kind] ??= {
      calls: 0,
      timerPs: 0,
      rowsExamined: 0,
    });
    for (const key of metrics) aggregate[key] += change[key];
  }
  return Object.fromEntries(
    Object.entries(totals).map(([kind, { calls, timerPs, rowsExamined }]) => [
      kind,
      { calls, rowsExamined, sqlMs: Number((timerPs / 1e9).toFixed(3)) },
    ]),
  );
}
function percentile(values, quantile) {
  const sorted = [...values].sort((a, b) => a - b);
  return Number(sorted[Math.ceil(sorted.length * quantile) - 1].toFixed(3));
}

async function representativePlans(sql, invoke, contentKind, countKind) {
  const [output, enabled] = sql(
    "SELECT @@global.log_output, @@global.general_log;",
  ).split("\t");
  check(
    ["FILE", "TABLE", "FILE,TABLE", "TABLE,FILE", "NONE"].includes(output) &&
      enabled === "0",
    "unexpected isolated SQL trace configuration",
  );
  let since;
  try {
    since = sql(
      "SET GLOBAL log_output='TABLE'; SET GLOBAL general_log=ON; SELECT DATE_FORMAT(NOW(6),'%Y-%m-%d %H:%i:%s.%f');",
    );
    check(
      /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{6}$/.test(since),
      "invalid trace boundary",
    );
    await invoke();
  } finally {
    sql(`SET GLOBAL general_log=OFF; SET GLOBAL log_output='${output}';`);
  }
  const selected = lines(
    sql(`
SELECT JSON_OBJECT('statementHex',HEX(argument)) FROM mysql.general_log
WHERE event_time >= '${since}' AND user_host LIKE 'reservation_integration[%'
  AND command_type IN ('Query','Execute')
  ORDER BY event_time;`),
  );
  const results = {};
  for (const kind of [contentKind, countKind].filter(Boolean)) {
    const statements = selected
      .map(({ statementHex }) =>
        typeof statementHex === "string" &&
        /^(?:[A-F0-9]{2})+$/i.test(statementHex)
          ? Buffer.from(statementHex, "hex").toString("utf8").trim()
          : null,
      )
      .filter((text) => text && sqlKind(text) === kind);
    check(
      statements.length === 1 && !statements[0].includes(";"),
      "expected one safe traced SELECT for " + kind,
    );
    const explain = sql("EXPLAIN ANALYZE " + statements[0]);
    const iterators = [
      ...explain.matchAll(
        /actual time=([\d.]+)\.\.([\d.]+) rows=([\d.]+) loops=(\d+)/g,
      ),
    ];
    check(iterators.length > 0, "EXPLAIN ANALYZE lacked execution evidence");
    const [, first, last, rows, loops] = iterators[0];
    results[kind] = {
      firstRowMs: Number(first),
      lastRowMs: Number(last),
      resultRows: Number(rows),
      loops: Number(loops),
      iterators: iterators.length,
    };
  }
  return results;
}

// Called only in the runner-owned restored stack after sealing the inactive backup.
export async function measureLiteApiCatalog({
  sql,
  get,
  stayId,
  roomCount,
  night,
}) {
  check(
    Number.isSafeInteger(stayId) &&
      stayId > 0 &&
      roomCount > 0 &&
      roomCount <= 20 &&
      sql("SELECT DATABASE()") === "reservation_integration",
    "isolated target required",
  );
  check(
    sql("SELECT COUNT(*) FROM accommodations") === "1" &&
      Number(sql("SELECT COUNT(*) FROM rooms")) === roomCount,
    "unexpected catalog scope",
  );
  check(
    sql(
      `UPDATE accommodations SET status='ACTIVE' WHERE id=${stayId} AND status='INACTIVE'; SELECT ROW_COUNT();`,
    ) === "1",
    "test activation refused",
  );
  check(
    Number(
      sql(
        `UPDATE rooms SET status='ACTIVE' WHERE accommodation_id=${stayId} AND status='INACTIVE'; SELECT ROW_COUNT();`,
      ),
    ) === roomCount,
    "test room activation refused",
  );
  const query = new URLSearchParams({
    status: "ACTIVE",
    city: "서울",
    page: "0",
    size: "1",
  });
  const dates = new URLSearchParams({
    checkInDate: night(1),
    checkOutDate: night(3),
    guestCount: "1",
  });
  const invokes = [
    [
      "locationSuggestion",
      "/api/v1/accommodations/locations/suggestions?" +
        new URLSearchParams({ q: "서울" }),
      (x) => Array.isArray(x) && x.length > 0,
      "suggestion",
    ],
    [
      "locationSearch",
      "/api/v1/accommodations?" + query,
      (x) =>
        x.totalElements === 1 && x.content?.[0]?.accommodationId === stayId,
      "accommodations-content",
      "accommodations-count",
    ],
    [
      "datedSearch",
      "/api/v1/accommodations?" + query + "&" + dates,
      (x) =>
        x.totalElements === 1 && x.content?.[0]?.accommodationId === stayId,
      "accommodations-content",
      "accommodations-count",
    ],
    [
      "roomAvailability",
      `/api/v1/accommodations/${stayId}/rooms/available?size=1&` + dates,
      (x) =>
        x.totalElements === roomCount &&
        x.content?.[0]?.accommodationId === stayId,
      "rooms-content",
      "rooms-count",
    ],
  ];
  const results = {};
  for (const [name, path, validate, content, count] of invokes) {
    const invoke = async () =>
      check(validate(await get(path)), "incorrect result for " + name);
    for (let n = 0; n < warmups; n++) await invoke();
    const before = snapshot(sql);
    const durations = [];
    for (let n = 0; n < samples; n++) {
      const start = performance.now();
      await invoke();
      durations.push(performance.now() - start);
    }
    const db = delta(before, snapshot(sql));
    check(
      db[content]?.calls === samples &&
        (!count || db[count]?.calls === samples),
      "request and SQL digest counts differ for " + name,
    );
    results[name] = {
      requests: samples,
      httpMs: {
        p50: percentile(durations, 0.5),
        p95: percentile(durations, 0.95),
      },
      db,
      explain: await representativePlans(sql, invoke, content, count),
    };
  }
  return {
    version: 1,
    scope: "single-stay-isolated-demo-baseline",
    warmups,
    samples,
    rooms: roomCount,
    cases: results,
  };
}
