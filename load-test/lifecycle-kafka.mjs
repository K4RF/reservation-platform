import { setTimeout as delay } from "node:timers/promises";
import { rows } from "./lifecycle-verification.mjs";
import { kafkaLag } from "./metrics.mjs";

const source = "reservation.events.v1";
const dlt = source + ".dlt";
export const outageProducerMaxBlockMs = 5000;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
class AggregateOrderFailure extends Error {}
const kafka = (run, tool, args, options) => run.compose(["exec", "-T", "kafka", "/opt/kafka/bin/" + tool + ".sh",
  "--bootstrap-server", "kafka:29092", ...args], { label: "Isolated " + tool, timeout: 20_000, ...options });

export function lifecycleEvents(run, watermark) {
  if (!Number.isSafeInteger(watermark) || watermark < 0) throw new Error("Invalid Outbox watermark");
  return rows(run.sql("SELECT JSON_OBJECT('id',o.id,'aggregateId',o.aggregate_id,'eventId',o.event_id," +
    "'eventType',SUBSTRING(o.event_type,13),'status',o.status,'attempts',o.publish_attempts,'hasError',o.last_error IS NOT NULL," +
    "'pendingAgeMs',IF(o.status='PENDING',TIMESTAMPDIFF(MICROSECOND,o.created_at,UTC_TIMESTAMP(6))/1000,NULL)," +
    "'publishedMs',TIMESTAMPDIFF(MICROSECOND,o.created_at,o.published_at)/1000," +
    "'processedMs',TIMESTAMPDIFF(MICROSECOND,o.created_at,p.processed_at)/1000," +
    "'consumerMinusPublishedMs',TIMESTAMPDIFF(MICROSECOND,o.published_at,p.processed_at)/1000," +
    "'processedAt',CAST(p.processed_at AS CHAR)) FROM reservation_outbox_events o " +
    "LEFT JOIN processed_reservation_events p ON p.event_id=o.event_id AND p.aggregate_id=o.aggregate_id " +
    "AND p.event_type=o.event_type WHERE o.id>" + watermark + " ORDER BY o.id;"));
}

export function brokerOffsets(run) {
  const read = (topic) => {
    const output = kafka(run, "kafka-get-offsets", ["--topic", topic]);
    const result = output.split(/\r?\n/).map((line) => line.split(":")).sort((a, b) => Number(a[1]) - Number(b[1]));
    if (result.length !== 3 || result.some(([name, partition, off], i) =>
      name !== topic || Number(partition) !== i || !/^\d+$/.test(off) || !Number.isSafeInteger(Number(off))))
      throw new Error("Unexpected isolated topic offsets");
    return result.map(([, , offset]) => Number(offset));
  };
  return { source: read(source), dlt: read(dlt) };
}

export function verifyRetainedKafka(before, after) {
  if (!same(before, after) || before.group.length !== 3 ||
      !before.group.some(row => row.current > 0) || !before.topics.source.some(offset => offset > 0))
    throw new Error("Broker restart did not preserve topic metadata, end offsets and committed group offsets");
}

function brokerCheckpoint(run) {
  // Topic IDs distinguish retained logs from newly created topics with the same names.
  const ids = [source, dlt].map(topic => {
    const description = kafka(run, "kafka-topics", ["--describe", "--topic", topic]);
    const match = /\bTopicId:\s*([A-Za-z0-9_-]{22})\s+PartitionCount:\s*3\b/.exec(description);
    if (!match) throw new Error("Missing isolated topic ID or partition count");
    return match[1];
  });
  return { ids, topics: brokerOffsets(run), group: kafkaLag(run.compose, 20_000) };
}

function readSource(run, start, end) {
  return start.flatMap((offset, partition) => {
    const count = end[partition] - offset;
    if (!Number.isSafeInteger(count) || count < 0 || count > 200)
      throw new Error("Measured Kafka offset window is invalid");
    if (!count) return [];
    const raw = kafka(run, "kafka-console-consumer", ["--topic", source, "--partition", String(partition),
      "--offset", String(offset), "--max-messages", String(count), "--timeout-ms", "8000",
      ...["partition", "offset", "headers", "key"].flatMap((name) => ["--formatter-property", "print." + name + "=true"])]);
    const lines = raw.split(/\r?\n/);
    if (lines.length !== count) throw new Error("Could not read the bounded Kafka offset window");
    return lines.map((line, i) => {
      const [part, off, headers, key, payload, ...extra] = line.split("\t");
      if (part !== "Partition:" + partition || off !== "Offset:" + (offset + i) || extra.length ||
          !/^[1-9]\d*$/.test(key) || !/^__TypeId__:junsik\.reservation\.event\.reservation\.Reservation(Created|Changed|Cancelled)Event$/.test(headers))
        throw new Error("Unexpected Broker record format");
      const metadata = JSON.parse(payload)?.metadata;
      return { partition, offset: offset + i, key, eventId: metadata?.eventId,
        aggregateId: metadata?.aggregateId, eventType: metadata?.eventType?.replace(/^RESERVATION_/, ""),
        headers, payload };
    });
  });
}

export function matchEventOrder(events, messages, allowDuplicates) {
  const duplicates = [];
  const byEvent = Map.groupBy(messages, (message) => message.eventId);
  const scoped = new Set(events.map((event) => event.eventId));
  if (messages.some((message) => !scoped.has(message.eventId))) throw new Error("Unexpected event in source window");
  const aggregates = Map.groupBy(events, (e) => e.aggregateId);
  for (const batch of aggregates.values()) {
    let previous;
    for (const event of batch) {
      const hits = byEvent.get(event.eventId) ?? [];
      if (!hits.length || (!allowDuplicates && hits.length > 1) ||
          hits.some((hit) => hit.key !== String(event.aggregateId) || hit.aggregateId !== event.aggregateId ||
            hit.eventType !== event.eventType || hit.partition !== hits[0].partition))
        throw new Error("Source key, type, partition or event ID differs from Outbox");
      if (previous && previous.partition !== hits[0].partition)
        throw new Error("Aggregate ordering cannot be verified across different partitions");
      if (previous && previous.offset >= hits[0].offset)
        throw new AggregateOrderFailure("Aggregate first delivery is out of order");
      previous = hits[0];
      if (hits.length > 1) duplicates.push({ eventId: event.eventId, count: hits.length });
    }
  }
  return duplicates;
}

export async function verifyBroker(run, { m, before, events, drain, canary, report }) {
  run.resources(true);
  if (events.some((e) => e.status !== "PUBLISHED" || !e.processedAt || !Number.isFinite(e.publishedMs) ||
      !Number.isFinite(e.processedMs) || e.publishedMs < 0 || e.processedMs < 0))
    throw new Error("Missing durable Publisher/Consumer evidence");
  const after = brokerOffsets(run);
  const messages = readSource(run, before.source, after.source);
  const locations = messages.map(({ headers: _headers, payload: _payload, ...location }) => location);
  const dltRecords = after.dlt.reduce((sum, offset, part) => sum + offset - before.dlt[part], 0);
  const result = { before, after, locations, dltRecords,
    expected: events.map(({ id, aggregateId, eventId, eventType }) => ({ outboxId: id, key: String(aggregateId), eventId, eventType })) };
  try {
    if (!same(before.dlt, after.dlt)) throw new Error("Unexpected Dead Letter Topic entries");
    result.duplicates = matchEventOrder(events, messages, m.workload.lifecycle === "broker-down");
    result.orderVerified = true;
  } catch (error) {
    // Retain sanitized offsets/types even when an actual ordering/contract violation fails the run.
    const classification = m.workload.lifecycle === "broker-down" && error instanceof AggregateOrderFailure ?
      "broker_recovery_ordering_failure" : "broker_verification_failure";
    report("lifecycle-broker.json", { ...result, orderVerified: false, classification, validationError: error.message });
    throw error;
  }
  if (!canary) return result;
  const record = messages.find((entry) => entry.eventType === "CREATED");
  if (!record) throw new Error("Missing duplicate delivery probe record");
  // One intentional Kafka duplicate (not a reservation write replay); preserve bytes, key and type header.
  kafka(run, "kafka-console-producer", ["--topic", source, "--sync", "--reader-property", "parse.headers=true",
    "--reader-property", "parse.key=true", "--producer-property", "acks=all"],
  { input: [record.headers, record.key, record.payload].join("\t") + "\n" });
  const finalOffsets = brokerOffsets(run);
  const repeated = readSource(run, after.source, finalOffsets.source);
  if (repeated.length !== 1 || !same(after.dlt, finalOffsets.dlt) ||
      !["partition", "key", "eventId", "headers", "payload"].every((k) => record[k] === repeated[0][k]))
    throw new Error("Duplicate probe did not produce exactly the same record");
  const settled = await drain(run);
  if (!same(events, lifecycleEvents(run, m.lifecycleWatermark)) ||
      !same(finalOffsets.dlt, brokerOffsets(run).dlt))
    throw new Error("Repeated event changed durable evidence or went to DLT");
  result.duplicateProbe = { eventId: record.eventId, partition: record.partition, originalOffset: record.offset,
    repeatedOffset: repeated[0].offset, sameLedger: true, lag: settled.lag };
  return result;
}

export async function kafkaOutage(run, m, measure, report) {
  const owned = m.resources.kafka;
  if (run.resources(true).services.kafka?.Id !== owned) throw new Error("Unsafe broker outage scope");
  const evidence = { stopped: false, restored: false, pending: [], producerMaxBlockMs: outageProducerMaxBlockMs };
  const appNames = ["backend-peer", "backend"];
  const appsStopped = [];
  const appCommand = (name, action) => {
    const state = run.resources();
    const app = state.services[name];
    if (app?.Id !== m.resources[name] || state.services.k6?.State.Running)
      throw new Error("Unsafe Backend restart scope");
    if (action === "stop" && app.State.Running)
      run.docker(["stop", "--time", "20", app.Id], { label: "Stop owned " + name });
    if (action === "start" && !app.State.Running)
      run.docker(["start", app.Id], { label: "Restart owned " + name });
    if (run.resources().services[name]?.State.Running !== (action === "start"))
      throw new Error("Unexpected Backend state after " + action);
  };
  const requireOwned = () => {
    const broker = run.resources().services.kafka;
    if (broker?.Id !== owned) throw new Error("Owned Kafka instance was replaced");
    return broker;
  };
  try {
    if (m.recovery) evidence.before = brokerCheckpoint(run);
    run.docker(["stop", "--time", "5", owned], { label: "Stop owned broker only" });
    if (requireOwned().State.Running) throw new Error("Owned broker did not stop");
    evidence.stopped = true;
    evidence.startedAt = new Date().toISOString();
    const code = await measure();
    const deadline = Date.now() + 28_000;
    do {
      evidence.pending = lifecycleEvents(run, m.lifecycleWatermark);
      if (evidence.pending.length === 3 && evidence.pending.every((e) => e.status === "PENDING" && !e.processedAt) &&
          evidence.pending.some((e) => e.attempts > 0 && e.hasError)) {
        if (m.monitoring) {
          const deadline = Date.now() + 22_000;
          do {
            evidence.telemetry = run.faultSignals("kafka");
            if (evidence.telemetry.metrics.pending === 3 && evidence.telemetry.metrics.blocked === 2) break;
            await delay(1500);
          } while (Date.now() < deadline);
          if (evidence.telemetry.metrics.pending !== 3 || evidence.telemetry.metrics.blocked !== 2)
            throw new Error("No bounded observation of three pending rows and two blocked successors");
        }
        if (m.recovery) {
          for (const name of appNames) {
            appsStopped.push(name); // Keep track even if stop inspection subsequently fails.
            appCommand(name, "stop");
          }
          evidence.appsStopped = lifecycleEvents(run, m.lifecycleWatermark).map(({ eventId, status, processedAt }) =>
            ({ eventId, status, processedAt }));
          if (!same(evidence.appsStopped, evidence.pending.map(({ eventId, status, processedAt }) =>
            ({ eventId, status, processedAt })))) throw new Error("Durable PENDING changed after Backend stop");
        }
        return code;
      }
      await delay(750);
    } while (Date.now() < deadline);
    throw new Error("No bounded observation of committed PENDING with a recorded publish failure");
  } finally {
    try {
      if (!requireOwned().State.Running) {
        evidence.restartRequestedAt = new Date().toISOString();
        run.docker(["start", owned], { label: "Restart the same owned broker" });
      }
      const deadline = Date.now() + 40_000;
      do {
        if (requireOwned().State.Health?.Status === "healthy") {
          evidence.restored = true;
          evidence.healthyAt = new Date().toISOString();
          break;
        }
        await delay(1000);
      } while (Date.now() < deadline);
      if (!evidence.restored) throw new Error("Owned broker restart did not recover");
      if (appsStopped.length === appNames.length) {
        evidence.after = brokerCheckpoint(run);
        verifyRetainedKafka(evidence.before, evidence.after);
        evidence.persistenceVerified = true;
      }
    } finally {
      try {
        if (evidence.restored && appsStopped.length) {
          evidence.appRestartAt = new Date().toISOString();
          for (const name of appsStopped.reverse()) appCommand(name, "start");
          run.fixture("ready");
          if (appsStopped.includes("backend-peer")) run.fixture("ready-peer");
          run.resources(true);
          evidence.appsReadyAt = new Date().toISOString();
        }
      } finally {
        report("lifecycle-outage.json", evidence);
      }
    }
  }
}

export function lifecycleTimings(log, events) {
  const stats = (samples) => {
    const s = samples.sort((a, b) => a - b);
    if (!s.length) return { count: 0 };
    const p = (fraction) => Number(s[Math.ceil(s.length * fraction) - 1].toFixed(3));
    return { count: s.length, min: Number(s[0].toFixed(3)), p50: p(0.50), p95: p(0.95), max: p(1) };
  };
  const sends = [...log.matchAll(/LOAD_OUTBOX_SEND ack=(true|false) elapsedNs=(\d+)/g)];
  const batches = [...log.matchAll(/LOAD_OUTBOX_BATCH rows=(\d+) published=(\d+) committed=(true|false) elapsedNs=(\d+)/g)];
  const collect = (name) => stats(events.map((row) => row[name]).filter(Number.isFinite));
  return {
    brokerAckWaitMs: stats(sends.filter(([, ack]) => ack === "true").map(([, , ns]) => Number(ns) / 1e6)),
    brokerFailedWaitMs: stats(sends.filter(([, ack]) => ack === "false").map(([, , ns]) => Number(ns) / 1e6)),
    committedNonemptyBatchMs: stats(batches.filter(([, , , ok]) => ok === "true").map(([, , , , ns]) => Number(ns) / 1e6)),
    rolledBackBatchCount: batches.filter(([, , , ok]) => ok === "false").length,
    publishedRowsInCommittedBatches: batches.filter(([, , , ok]) => ok === "true").reduce((n, [, , rows]) => n + Number(rows), 0),
    outboxToPublishedTimestampMs: collect("publishedMs"), outboxToProcessedTimestampMs: collect("processedMs"),
    consumerTimestampMinusPublishedTimestampMs: collect("consumerMinusPublishedMs"),
    attempts: events.map(({ id, attempts }) => ({ id, attempts })),
  };
}
