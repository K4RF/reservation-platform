// #380 split the poll into a snapshot SELECT and a conditional locking claim.
// Empty polls still run the first query, and legitimately never run the second.
const fields = { polls: "COUNT_STAR", statementPs: "SUM_TIMER_WAIT", rowsSent: "SUM_ROWS_SENT", rowsExamined: "SUM_ROWS_EXAMINED" };
const metricsFor = phase => Object.entries(fields).map(([key, column]) =>
  `'${key}', COALESCE(SUM(IF(phase='${phase}',${column},0)),0)`).join(", ");
const pollSql = `
SELECT JSON_OBJECT(
  'sampledAtMs', ROUND(UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3))*1000),
  'head', JSON_OBJECT(${metricsFor("head")}),
  'claim', JSON_OBJECT(${metricsFor("claim")})
) FROM (
  SELECT CASE WHEN UPPER(DIGEST_TEXT) LIKE 'SELECT % FROM %RESERVATION_OUTBOX_EVENTS%NOT EXISTS %'
    THEN 'head' ELSE 'claim' END AS phase, ${Object.values(fields).join(", ")}
  FROM performance_schema.events_statements_summary_by_digest
  WHERE SCHEMA_NAME='reservation_load' AND (
    UPPER(DIGEST_TEXT) LIKE 'SELECT % FROM %RESERVATION_OUTBOX_EVENTS%NOT EXISTS %'
    OR UPPER(DIGEST_TEXT) LIKE 'SELECT % FROM %RESERVATION_OUTBOX_EVENTS% FOR UPDATE SKIP LOCKED%')
) outbox_statements;
`;
export const pollSnapshot = (sql) => JSON.parse(sql(pollSql));

export function pollDelta(before, after) {
  const timestamp = value => Number.isSafeInteger(value) && value >= 0;
  if (!timestamp(before.sampledAtMs) || !timestamp(after.sampledAtMs) || before.sampledAtMs >= after.sampledAtMs)
    throw new Error("Invalid Outbox poll window");
  const wallMs = after.sampledAtMs - before.sampledAtMs;
  const measure = phase => {
    const delta = Object.fromEntries(Object.keys(fields).map(key => {
      const a = before[phase]?.[key], b = after[phase]?.[key];
      if (!timestamp(a) || !timestamp(b) || b < a) throw new Error("Invalid Outbox poll counters");
      return [key, b - a];
    }));
    const { polls, statementPs, rowsSent, rowsExamined } = delta;
    return { polls, pollsPerSecond: polls * 1000 / wallMs, statementMs: statementPs / 1e9, rowsSent, rowsExamined };
  };
  const head = measure("head"), claim = measure("claim");
  if (!head.polls) throw new Error("Missing timed Outbox candidate query evidence");
  return { wallMs, head, claim };
}
