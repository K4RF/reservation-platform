package junsik.reservation.global.observability;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.security.SecureRandom;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.sql.SQLTransientConnectionException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.Base64;
import java.util.Properties;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import com.zaxxer.hikari.HikariConfig;
import com.zaxxer.hikari.HikariDataSource;
import com.zaxxer.hikari.metrics.micrometer.MicrometerMetricsTrackerFactory;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.testcontainers.DockerClientFactory;
import org.testcontainers.images.builder.Transferable;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.mysql.MySQLContainer;

@Testcontainers
class MysqlStatusCollectorIntegrationTest {

	private static final String PASSWORD = randomPassword();
	private static final String INIT = """
			CREATE USER 'observer'@'%%' IDENTIFIED BY '%1$s' REQUIRE SSL WITH MAX_USER_CONNECTIONS 1;
			GRANT SELECT ON performance_schema.global_status TO 'observer'@'%%';
			GRANT SELECT ON performance_schema.events_statements_summary_global_by_event_name TO 'observer'@'%%';
			CREATE USER 'no_grants'@'%%' IDENTIFIED BY '%1$s' REQUIRE SSL;
			""".formatted(PASSWORD);

	@Container
	static final MySQLContainer MYSQL = new MySQLContainer("mysql:8.4")
			.withCopyToContainer(Transferable.of(INIT), "/docker-entrypoint-initdb.d/observer.sql");

	private final SimpleMeterRegistry registry = new SimpleMeterRegistry();

	@AfterEach
	void closeRegistry() {
		registry.close();
	}

	@Test
	void readOnlyObserverReportsFreshSamplesAndOutageWithoutUsingTheBusinessPool() throws Exception {
		var clock = new MutableClock();
		try (var observer = new MysqlStatusCollector(() -> connect("observer", PASSWORD), clock, registry)) {
			assertThat(metric("collector.up")).isZero();
			assertThat(metric("connections.current")).isNaN();

			try (var connection = connect("observer", PASSWORD); var query = connection.createStatement()) {
				assertThatThrownBy(() -> query.execute("CREATE TABLE " + MYSQL.getDatabaseName() + ".forbidden_probe (id INT)"))
						.isInstanceOf(SQLException.class);
				assertThatThrownBy(() -> query.execute("SELECT * FROM mysql.user")).isInstanceOf(SQLException.class);
				assertThatThrownBy(() -> connect("observer", PASSWORD)).isInstanceOf(SQLException.class);
			}

			observer.refresh();
			assertThat(metric("collector.up")).isEqualTo(1);
			assertThat(metric("connections.current")).isPositive();
			assertThat(metric("connections.limit")).isGreaterThanOrEqualTo(metric("connections.current"));
			assertThat(metric("select.seconds.since.start")).isNotNaN().isNotNegative();
			assertThat(metric("slow.queries.since.start")).isNotNaN().isNotNegative();
			assertThat(metric("row.lock.wait.seconds.since.start")).isNotNaN().isNotNegative();
			double lastSuccess = metric("collector.last.success.timestamp.seconds");
			clock.advance(36);
			assertThat(metric("collector.up")).isZero();
			assertThat(metric("row.lock.waits.current")).isNaN();
			assertThat(metric("collector.last.success.timestamp.seconds")).isEqualTo(lastSuccess);
			observer.refresh();
			lastSuccess = metric("collector.last.success.timestamp.seconds");

			var docker = DockerClientFactory.instance().client();
			String ownedId = MYSQL.getContainerId();
			docker.pauseContainerCmd(ownedId).exec();
			try {
				clock.advance(2);
				observer.refresh();
				assertThat(metric("collector.up")).isZero();
				assertThat(metric("connections.current")).isNaN();
				assertThat(metric("collector.last.success.timestamp.seconds")).isEqualTo(lastSuccess);
				assertThat(metric("collector.refresh.duration.seconds")).isBetween(0.001, 5d);
				assertThatThrownBy(() -> connect(MYSQL.getUsername(), MYSQL.getPassword())).isInstanceOf(SQLException.class);
			} finally {
				docker.unpauseContainerCmd(ownedId).exec();
			}
			try (var business = connect(MYSQL.getUsername(), MYSQL.getPassword()); var query = business.createStatement()) {
				assertThat(query.execute("SELECT 1")).isTrue();
			}
			observer.refresh();
			assertThat(metric("collector.up")).isEqualTo(1);
			assertThat(metric("collector.last.success.timestamp.seconds")).isGreaterThan(lastSuccess);
		}
	}

	@Test
	void deniedStatusGrantsLeaveTheSampleUnavailableWithoutBreakingBusinessReads() throws Exception {
		try (var observer = new MysqlStatusCollector(() -> connect("no_grants", PASSWORD), Clock.systemUTC(), registry)) {
			observer.refresh();
			assertThat(metric("collector.up")).isZero();
			assertThat(metric("collector.last.success.timestamp.seconds")).isNaN();
			assertThat(metric("slow.queries.since.start")).isNaN();
			try (var business = connect(MYSQL.getUsername(), MYSQL.getPassword())) {
				assertThat(business.isValid(2)).isTrue();
			}
		}
	}

	@Test
	void hikariNativeMetersRecordSaturationTimeoutAndRecoveryAgainstMysql() throws Exception {
		var config = new HikariConfig();
		config.setPoolName("OwnedSingleConnection");
		config.setJdbcUrl(MYSQL.getJdbcUrl());
		config.setUsername(MYSQL.getUsername());
		config.setPassword(MYSQL.getPassword());
		config.setMaximumPoolSize(1);
		config.setConnectionTimeout(3500);
		config.setMetricsTrackerFactory(new MicrometerMetricsTrackerFactory(registry));
		try (var pool = new HikariDataSource(config); var caller = Executors.newSingleThreadExecutor()) {
			try (var held = pool.getConnection()) {
				assertThat(held.isValid(1)).isTrue();
				var blocked = caller.submit(() -> {
					try (var unexpected = pool.getConnection()) {
						return unexpected.isValid(1);
					}
				});
				awaitPending(registry);
				assertThat(registry.get("hikaricp.connections.active").gauge().value()).isEqualTo(1);
				assertThat(registry.get("hikaricp.connections.max").gauge().value()).isEqualTo(1);
				assertThatThrownBy(() -> blocked.get(6, TimeUnit.SECONDS))
						.isInstanceOf(ExecutionException.class).hasCauseInstanceOf(SQLTransientConnectionException.class);
				assertThat(registry.get("hikaricp.connections.timeout").counter().count()).isEqualTo(1);
			}
			try (var recovered = pool.getConnection()) {
				assertThat(recovered.isValid(1)).isTrue();
			}
			assertThat(registry.get("hikaricp.connections.acquire").timer().count()).isGreaterThanOrEqualTo(2);
			assertThat(registry.get("hikaricp.connections.usage").timer().count()).isGreaterThanOrEqualTo(2);
			assertThat(registry.get("hikaricp.connections.creation").timer()).isNotNull();
		}
	}

	private void awaitPending(MeterRegistry meters) throws InterruptedException {
		var pending = meters.get("hikaricp.connections.pending").gauge();
		long deadline = System.nanoTime() + Duration.ofSeconds(3).toNanos();
		while (pending.value() == 0 && System.nanoTime() < deadline) {
			Thread.sleep(20);
		}
		assertThat(pending.value()).isEqualTo(1);
	}

	private double metric(String suffix) {
		return registry.get(MysqlStatusCollector.PREFIX + suffix).gauge().value();
	}

	private static Connection connect(String user, String password) throws SQLException {
		var props = new Properties();
		props.setProperty("user", user);
		props.setProperty("password", password);
		props.setProperty("sslMode", "REQUIRED");
		props.setProperty("connectTimeout", "1000");
		props.setProperty("socketTimeout", "1500");
		return DriverManager.getConnection("jdbc:mysql://" + MYSQL.getHost() + ":" + MYSQL.getMappedPort(3306) + "/", props);
	}

	private static String randomPassword() {
		byte[] bytes = new byte[32];
		new SecureRandom().nextBytes(bytes);
		return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
	}

	private static final class MutableClock extends Clock {
		private Instant now = Instant.parse("2026-11-29T00:00:00Z");

		void advance(long seconds) { now = now.plusSeconds(seconds); }

		@Override
		public ZoneId getZone() { return ZoneOffset.UTC; }

		@Override
		public Clock withZone(ZoneId zone) { return Clock.fixed(now, zone); }

		@Override
		public Instant instant() { return now; }
	}
}
