package junsik.reservation.global.observability;

import java.sql.Connection;
import java.sql.SQLException;
import java.time.Clock;
import java.util.EnumMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;

public final class MysqlStatusCollector implements AutoCloseable {

	public static final String PREFIX = "reservation.mysql.";
	private static final long REFRESH_SECONDS = 15;
	private static final long MAX_AGE_SECONDS = 35;
	private static final String STATUS = """
			SELECT /*+ MAX_EXECUTION_TIME(900) */ VARIABLE_NAME, VARIABLE_VALUE
			FROM performance_schema.global_status
			WHERE VARIABLE_NAME IN ('Threads_connected','Threads_running','Innodb_row_lock_current_waits',
			  'Innodb_row_lock_waits','Innodb_row_lock_time','Slow_queries','Uptime')
			UNION ALL SELECT 'Max_connections', CAST(@@GLOBAL.max_connections AS CHAR)
			UNION ALL SELECT 'Select_count', CAST(COUNT_STAR AS CHAR)
			  FROM performance_schema.events_statements_summary_global_by_event_name WHERE EVENT_NAME = 'statement/sql/select'
			UNION ALL SELECT 'Select_time', CAST(SUM_TIMER_WAIT AS CHAR)
			  FROM performance_schema.events_statements_summary_global_by_event_name WHERE EVENT_NAME = 'statement/sql/select'
			UNION ALL SELECT 'Select_rows', CAST(SUM_ROWS_EXAMINED AS CHAR)
			  FROM performance_schema.events_statements_summary_global_by_event_name WHERE EVENT_NAME = 'statement/sql/select'
			""";

	private final ConnectionSource source;
	private final Clock clock;
	private final boolean collectPending;
	private volatile Pending pending = new Pending(Double.NaN, Double.NaN, Double.NaN, Double.NaN);
	private record Pending(double count, double blocked, double oldest, double lastSuccess) {}
	private final ScheduledExecutorService worker = Executors.newSingleThreadScheduledExecutor(task -> {
		Thread thread = new Thread(task, "mysql-status-collector");
		thread.setDaemon(true);
		return thread;
	});
	private volatile Reading snapshot = new Reading(Double.NaN, Double.NaN, Map.of());

	public MysqlStatusCollector(ConnectionSource source, Clock clock, MeterRegistry registry) {
		this(source, clock, registry, false);
	}

	public MysqlStatusCollector(ConnectionSource source, Clock clock, MeterRegistry registry, boolean collectPending) {
		this.source = source;
		this.clock = clock;
		this.collectPending = collectPending;
		if (collectPending) {
			Gauge.builder("reservation.outbox.pending", this, c -> c.pendingValue(Pending::count)).register(registry);
			Gauge.builder("reservation.outbox.blocked", this, c -> c.pendingValue(Pending::blocked)).register(registry);
			Gauge.builder("reservation.outbox.oldest.age.seconds", this, c -> c.pendingValue(sample ->
					sample.count == 0 ? 0 : Math.max(0, c.now() - sample.oldest))).register(registry);
			Gauge.builder("reservation.outbox.last.success.timestamp.seconds", this, c -> c.pending.lastSuccess).register(registry);
		}
		for (var metric : Status.values()) {
			gauge(registry, metric.meter, collector -> collector.value(metric));
		}
		gauge(registry, "collector.up", collector -> collector.fresh() ? 1 : 0);
		gauge(registry, "collector.last.success.timestamp.seconds", collector -> collector.snapshot.lastSuccess);
		gauge(registry, "collector.refresh.duration.seconds", collector -> collector.snapshot.duration);
	}

	private void gauge(MeterRegistry registry, String name, java.util.function.ToDoubleFunction<MysqlStatusCollector> read) {
		Gauge.builder(PREFIX + name, this, read).register(registry);
	}

	public void start() {
		worker.scheduleWithFixedDelay(this::refresh, 0, REFRESH_SECONDS, TimeUnit.SECONDS);
	}

	// One refresh at a time; a scrape only sees the last immutable result and never calls JDBC.
	synchronized void refresh() {
		long start = System.nanoTime();
		try {
			Map<Status, Double> values = read();
			snapshot = new Reading(clock.instant().toEpochMilli() / 1000d, elapsed(start), values);
		} catch (SQLException | RuntimeException unavailable) {
			// Never log server, SQL, or credentials from the exception or replace an outage with zero.
			snapshot = new Reading(snapshot.lastSuccess, elapsed(start), Map.of());
		}
		if (collectPending) refreshPending();
	}

	private void refreshPending() {
		// Indexed PENDING range and LIMIT bound work independent of published history. Never take row locks.
		try (var connection = source.open(); var statement = connection.createStatement();
				var row = statement.executeQuery("""
					SELECT /*+ MAX_EXECUTION_TIME(900) */ COUNT(*),
					       COUNT(*) - COUNT(DISTINCT aggregate_type, aggregate_id), UNIX_TIMESTAMP(MIN(created_at))
					FROM (SELECT created_at, aggregate_type, aggregate_id FROM reservation_load.reservation_outbox_events
					      FORCE INDEX (idx_reservation_outbox_status_created)
					      WHERE status='PENDING' ORDER BY created_at LIMIT 10001) bounded
					""")) {
			if (!row.next()) throw new SQLException("Missing pending snapshot");
			int count = row.getInt(1);
			pending = new Pending(count > 10000 ? Double.NaN : count,
					count > 10000 ? Double.NaN : row.getInt(2), row.getDouble(3), now());
		} catch (SQLException | RuntimeException failure) {
			pending = new Pending(Double.NaN, Double.NaN, Double.NaN, pending.lastSuccess);
		}
	}

	private double now() { return clock.instant().toEpochMilli() / 1000d; }

	private double pendingValue(java.util.function.ToDoubleFunction<Pending> read) {
		Pending sample = pending;
		double now = now();
		if (now < sample.lastSuccess || now - sample.lastSuccess > MAX_AGE_SECONDS) return Double.NaN;
		return read.applyAsDouble(sample);
	}

	private Map<Status, Double> read() throws SQLException {
		Map<Status, Double> values = new EnumMap<>(Status.class);
		try (var connection = source.open(); var statement = connection.createStatement()) {
			statement.setMaxRows(Status.values().length + 1);
			try (var result = statement.executeQuery(STATUS)) {
				while (result.next()) {
					Status status = Status.valueOf(result.getString(1).toUpperCase(Locale.ROOT));
					double value = result.getDouble(2);
					if (result.wasNull() || !Double.isFinite(value) || value < 0 ||
							values.put(status, value / status.scale) != null) {
						throw new IllegalStateException("Invalid status sample");
					}
				}
			}
		}
		if (values.size() != Status.values().length) {
			throw new IllegalStateException("Incomplete status sample");
		}
		return Map.copyOf(values);
	}

	private double value(Status status) {
		Reading reading = snapshot;
		return fresh(reading) ? reading.values.get(status) : Double.NaN;
	}

	private boolean fresh() {
		return fresh(snapshot);
	}

	private boolean fresh(Reading reading) {
		double age = clock.instant().toEpochMilli() / 1000d - reading.lastSuccess;
		return !reading.values.isEmpty() && age >= 0 && age <= MAX_AGE_SECONDS;
	}

	private double elapsed(long start) {
		return (System.nanoTime() - start) / 1_000_000_000d;
	}

	@Override
	public void close() {
		worker.shutdownNow();
	}

	@FunctionalInterface
	public interface ConnectionSource {
		Connection open() throws SQLException;
	}

	private record Reading(double lastSuccess, double duration, Map<Status, Double> values) {
	}

	private enum Status {
		THREADS_CONNECTED("connections.current", 1),
		THREADS_RUNNING("threads.running", 1),
		INNODB_ROW_LOCK_CURRENT_WAITS("row.lock.waits.current", 1),
		INNODB_ROW_LOCK_WAITS("row.lock.waits.since.start", 1),
		INNODB_ROW_LOCK_TIME("row.lock.wait.seconds.since.start", 1_000),
		SLOW_QUERIES("slow.queries.since.start", 1),
		UPTIME("uptime.seconds", 1),
		MAX_CONNECTIONS("connections.limit", 1),
		SELECT_COUNT("select.count.since.start", 1),
		SELECT_TIME("select.seconds.since.start", 1_000_000_000_000d),
		SELECT_ROWS("select.rows.examined.since.start", 1);

		private final String meter;
		private final double scale;

		Status(String meter, double scale) {
			this.meter = meter;
			this.scale = scale;
		}
	}
}
