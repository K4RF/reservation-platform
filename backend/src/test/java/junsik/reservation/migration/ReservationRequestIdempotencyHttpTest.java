package junsik.reservation.migration;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.time.LocalDate;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Supplier;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;
import org.springframework.jdbc.core.JdbcTemplate;
import org.testcontainers.DockerClientFactory;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.mysql.MySQLContainer;
import org.testcontainers.utility.DockerImageName;

import junsik.reservation.BackendApplication;
import junsik.reservation.entity.room.RoomInventory;
import junsik.reservation.enums.MemberRole;
import junsik.reservation.enums.RoomInventoryErrorCode;
import junsik.reservation.event.reservation.OutboxReservationEventPublisher;
import junsik.reservation.event.reservation.ReservationEventPublisher;
import junsik.reservation.global.exception.BusinessException;
import junsik.reservation.repository.AccommodationRepository;
import junsik.reservation.repository.MemberRepository;
import junsik.reservation.repository.ReservationCreationClaimRepository;
import junsik.reservation.repository.RoomInventoryRepository;
import junsik.reservation.repository.RoomRepository;
import junsik.reservation.security.JwtTokenProvider;
import junsik.reservation.service.reservation.RedisReservationCreationLock;
import junsik.reservation.service.reservation.ReservationCreationLock;
import junsik.reservation.support.AccommodationFixture;
import junsik.reservation.support.MemberFixture;
import junsik.reservation.support.RoomFixture;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.ObjectMapper;

@Testcontainers
@Timeout(115)
class ReservationRequestIdempotencyHttpTest {
	private static final String SCHEMA = "request_idempotency_fixture";
	@Container static final MySQLContainer MYSQL = new MySQLContainer("mysql:8.4").withDatabaseName(SCHEMA);
	@Container static final GenericContainer<?> REDIS = new GenericContainer<>(DockerImageName.parse("redis:7.4"))
			.withExposedPorts(6379);
	private static final LocalDate STAY = LocalDate.of(2036, 8, 21);
	private static final String PATH = "/api/v1/reservations";
	private final HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(4)).build();
	private final ObjectMapper json = new ObjectMapper();

	@Test
	void durableClaimAcrossTwoNodesAndRestartControlsHttpAndCommitOutcomes() throws Exception {
		var settings = new SchemaMigration.Settings(MYSQL.getJdbcUrl(), MYSQL.getUsername(), MYSQL.getPassword(), SCHEMA);
		assertThat(new SchemaMigration(settings).run("migrate")).isEqualTo("MANAGED_V3");
		String savedKey;
		String savedOwner;
		long savedId;
		try (var nodeA = start(); var nodeB = start()) {
			var fixture = fixture(nodeA);
			var jdbc = nodeA.getBean(JdbcTemplate.class);
			var gate = nodeA.getBean(Gate.class);
			var owner = fixture.token();
			var key = UUID.randomUUID().toString();
			var invalid = client.send(request(nodeA, PATH, owner).header("Idempotency-Key", key)
					.header("Idempotency-Key", key).POST(HttpRequest.BodyPublishers.ofString(body(fixture.room(), "Guest")))
					.header("Content-Type", "application/json").build(), HttpResponse.BodyHandlers.ofString());
			code(invalid, 400, "RESERVATION_010");
			code(get(nodeB, fixture.otherToken(), key), 404, "RESERVATION_012");
			assertThat(totals(jdbc, fixture)).containsExactly(0, 0, 0, 0);

			// Pause node A after its unique claim and Outbox insert but before commit.
			var pause = new Pause(new CountDownLatch(1), new CountDownLatch(1));
			gate.pause.set(pause);
			var first = client.sendAsync(post(nodeA, owner, key, body(fixture.room(), " Guest ")),
					HttpResponse.BodyHandlers.ofString());
			assertThat(pause.arrived.await(8, TimeUnit.SECONDS)).isTrue();
			try {
				code(get(nodeB, owner, key), 404, "RESERVATION_012");
				assertThat(totals(jdbc, fixture)).containsExactly(0, 0, 0, 0);
				var contender = client.sendAsync(post(nodeB, owner, key, body(fixture.otherRoom(), "Guest")),
						HttpResponse.BodyHandlers.ofString());
				// The other room's Redis lock is acquired while the original DB transaction still owns the key.
				var admission = nodeB.getBean(Gate.class).insideRoomLock;
				assertThat(admission.await(8, TimeUnit.SECONDS)).isTrue();
				assertThat(contender).isNotDone();
				pause.release.countDown();
				code(contender.get(15, TimeUnit.SECONDS), 409, "RESERVATION_011");
			} finally { pause.release.countDown(); }
			var created = first.get(12, TimeUnit.SECONDS);
			assertThat(created.statusCode()).isEqualTo(201);
			savedId = reservationId(created);
			savedOwner = owner;
			savedKey = key;
			var replay = send(post(nodeB, owner, key.toUpperCase(java.util.Locale.ROOT), body(fixture.room(), "Guest")));
			assertThat(replay.statusCode()).isEqualTo(200);
			assertThat(reservationId(replay)).isEqualTo(savedId);
			assertThat(replay.headers().firstValue("Location")).isEqualTo(created.headers().firstValue("Location"));
			code(send(post(nodeB, owner, key, body(fixture.room(), "Other guest"))), 409, "RESERVATION_011");
			code(get(nodeB, fixture.otherToken(), key), 404, "RESERVATION_012");
			assertThat(totals(jdbc, fixture)).containsExactly(1, 1, 1, 1);

			// Same literal key on a different member and a different key on the original member are independent.
			assertThat(send(post(nodeB, fixture.otherToken(), key, body(fixture.otherRoom(), "Guest"))).statusCode()).isEqualTo(201);
			String rollbackKey = UUID.randomUUID().toString();
			gate.failBeforeCommit.set(true);
			assertThat(send(post(nodeA, owner, rollbackKey, body(fixture.room(), "Guest"))).statusCode()).isEqualTo(500);
			code(get(nodeB, owner, rollbackKey), 404, "RESERVATION_012");
			assertThat(totals(jdbc, fixture)).containsExactly(2, 2, 2, 2);
			assertThat(send(post(nodeB, owner, rollbackKey, body(fixture.room(), "Guest"))).statusCode()).isEqualTo(201);

			// The client stops waiting before commit; recovery is GET only.
			var lost = new Pause(new CountDownLatch(1), new CountDownLatch(1));
			gate.pause.set(lost);
			var lostKey = UUID.randomUUID().toString();
			var abandoned = client.sendAsync(post(nodeA, owner, lostKey, body(fixture.room(), "Guest")),
					HttpResponse.BodyHandlers.discarding());
			try {
				assertThat(lost.arrived.await(8, TimeUnit.SECONDS)).isTrue();
				assertThat(abandoned.cancel(true)).isTrue();
			} finally { lost.release.countDown(); }
			assertThat(awaitResult(nodeB, owner, lostKey).statusCode()).isEqualTo(200);
			assertThat(totals(jdbc, fixture)).containsExactly(4, 4, 4, 4);

			// A synthetic Redis release acknowledgement failure occurs only after a real commit.
			String releaseKey = UUID.randomUUID().toString();
			gate.failAfterCommit.set(true);
			code(send(post(nodeA, owner, releaseKey, body(fixture.room(), "Guest"))), 503, "INVENTORY_013");
			assertThat(get(nodeB, owner, releaseKey).statusCode()).isEqualTo(200);
			assertThat(totals(jdbc, fixture)).containsExactly(5, 5, 5, 5);

			var docker = DockerClientFactory.instance().client();
			docker.pauseContainerCmd(REDIS.getContainerId()).exec();
			try {
				assertThat(get(nodeB, owner, releaseKey).statusCode()).isEqualTo(200);
				assertThat(send(post(nodeB, owner, releaseKey, body(fixture.room(), "Guest"))).statusCode()).isEqualTo(200);
			} finally {
				docker.unpauseContainerCmd(REDIS.getContainerId()).exec();
			}
			assertThat(totals(jdbc, fixture)).containsExactly(5, 5, 5, 5);

			// Expired bindings disappear, but the booking itself remains accessible. Reuse is a new explicit POST.
			jdbc.update("UPDATE reservation_creation_claims SET expires_at=TIMESTAMP '2020-01-01 00:00:00' WHERE member_id=? AND reservation_id=?",
					fixture.memberId(), reservationId(get(nodeB, owner, releaseKey)));
			code(get(nodeB, owner, releaseKey), 404, "RESERVATION_012");
			assertThat(send(post(nodeB, owner, releaseKey, body(fixture.room(), "Guest"))).statusCode()).isEqualTo(201);
			assertThat(totals(jdbc, fixture)).containsExactly(6, 6, 6, 5);
			jdbc.update("UPDATE reservation_creation_claims SET expires_at=TIMESTAMP '2020-01-01 00:00:00' WHERE member_id=? AND reservation_id=?",
					fixture.memberId(), reservationId(get(nodeB, owner, lostKey)));
			int removed = new TransactionTemplate(nodeA.getBean(PlatformTransactionManager.class)).execute(
					status -> nodeA.getBean(ReservationCreationClaimRepository.class).deleteExpiredBatch(java.time.Instant.now()));
			assertThat(removed).isOne();
			assertThat(totals(jdbc, fixture)).containsExactly(6, 6, 6, 4);
			assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM reservation_creation_claims WHERE reservation_id IS NULL",
					Integer.class)).isZero();
		}
		try (var restarted = start()) {
			var restored = get(restarted, savedOwner, savedKey);
			assertThat(restored.statusCode()).isEqualTo(200);
			assertThat(reservationId(restored)).isEqualTo(savedId);
			var cancel = send(request(restarted, PATH + "/" + savedId + "/cancel", savedOwner)
					.method("PATCH", HttpRequest.BodyPublishers.noBody()).build());
			assertThat(cancel.statusCode()).isEqualTo(200);
			var latest = get(restarted, savedOwner, savedKey);
			assertThat(json.readTree(latest.body()).get("status").asText()).isEqualTo("CANCELLED");
		}
	}

	private ConfigurableApplicationContext start() {
		return new SpringApplicationBuilder(BackendApplication.class, FixtureHooks.class).registerShutdownHook(false).run(
				"--server.address=127.0.0.1", "--server.port=0", "--spring.jpa.hibernate.ddl-auto=validate",
				"--spring.datasource.driver-class-name=com.mysql.cj.jdbc.Driver", "--spring.datasource.url=" + MYSQL.getJdbcUrl(),
				"--spring.datasource.username=" + MYSQL.getUsername(), "--spring.datasource.password=" + MYSQL.getPassword(),
				"--spring.data.redis.host=" + REDIS.getHost(), "--spring.data.redis.port=" + REDIS.getMappedPort(6379),
				"--reservation.kafka.enabled=true", "--reservation.kafka.outbox.enabled=true",
				"--reservation.kafka.outbox.scheduling-enabled=false", "--spring.kafka.listener.auto-startup=false",
				"--spring.kafka.admin.auto-create=false");
	}

	private Fixture fixture(ConfigurableApplicationContext context) {
		var members = context.getBean(MemberRepository.class);
		var a = members.saveAndFlush(MemberFixture.member("owner@example.test"));
		var b = members.saveAndFlush(MemberFixture.member("other@example.test"));
		var catalog = context.getBean(AccommodationRepository.class).saveAndFlush(AccommodationFixture.accommodation());
		var rooms = context.getBean(RoomRepository.class);
		var first = rooms.saveAndFlush(RoomFixture.room(catalog, "First", 2));
		var other = rooms.saveAndFlush(RoomFixture.room(catalog, "Second", 2));
		var inventories = context.getBean(RoomInventoryRepository.class);
		inventories.saveAndFlush(RoomInventory.create(first, STAY, 12));
		inventories.saveAndFlush(RoomInventory.create(other, STAY, 12));
		var tokens = context.getBean(JwtTokenProvider.class);
		return new Fixture(first.getId(), other.getId(), a.getId(),
				tokens.createAccessToken(a.getId(), MemberRole.USER), tokens.createAccessToken(b.getId(), MemberRole.USER));
	}

	private int[] totals(JdbcTemplate jdbc, Fixture fixture) {
		return new int[] {
				jdbc.queryForObject("SELECT COUNT(*) FROM reservations", Integer.class),
				jdbc.queryForObject("SELECT SUM(reserved_quantity) FROM room_inventories WHERE room_id IN (?,?)",
						Integer.class, fixture.room(), fixture.otherRoom()),
				jdbc.queryForObject("SELECT COUNT(*) FROM reservation_outbox_events", Integer.class),
				jdbc.queryForObject("SELECT COUNT(*) FROM reservation_creation_claims", Integer.class)
		};
	}

	private static String body(long room, String name) {
		return """
				{"roomId":%d,"guestCount":1,"checkInDate":"%s","checkOutDate":"%s",
				 "representativeGuest":{"name":"%s","email":"guest@example.test","phone":"010-1234-0000"}}
				""".formatted(room, STAY, STAY.plusDays(1), name);
	}

	private HttpResponse<String> awaitResult(ConfigurableApplicationContext app, String owner, String key) throws Exception {
		for (int i = 0; i < 30; i++) {
			var result = get(app, owner, key);
			if (result.statusCode() == 200) return result;
			code(result, 404, "RESERVATION_012");
			Thread.sleep(50);
		}
		throw new AssertionError("The interrupted client did not recover its committed result");
	}

	private HttpRequest post(ConfigurableApplicationContext app, String token, String key, String requestBody) {
		return request(app, PATH, token).header("Idempotency-Key", key).header("Content-Type", "application/json")
				.POST(HttpRequest.BodyPublishers.ofString(requestBody)).build();
	}

	private HttpResponse<String> get(ConfigurableApplicationContext app, String token, String key) throws Exception {
		return send(request(app, PATH + "/creation-result", token).header("Idempotency-Key", key).GET().build());
	}

	private HttpRequest.Builder request(ConfigurableApplicationContext app, String path, String token) {
		return HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + app.getEnvironment().getProperty("local.server.port") + path))
				.timeout(Duration.ofSeconds(20)).header("Authorization", "Bearer " + token);
	}

	private HttpResponse<String> send(HttpRequest request) throws Exception {
		return client.send(request, HttpResponse.BodyHandlers.ofString());
	}

	private long reservationId(HttpResponse<String> response) {
		return json.readTree(response.body()).get("reservationId").asLong();
	}

	private void code(HttpResponse<String> response, int status, String code) {
		assertThat(response.statusCode()).isEqualTo(status);
		assertThat(json.readTree(response.body()).get("code").asText()).isEqualTo(code);
	}

	private record Fixture(long room, long otherRoom, long memberId, String token, String otherToken) {}
	private record Pause(CountDownLatch arrived, CountDownLatch release) {}

	static class Gate {
		final AtomicReference<Pause> pause = new AtomicReference<>();
		final AtomicBoolean failBeforeCommit = new AtomicBoolean();
		final AtomicBoolean failAfterCommit = new AtomicBoolean();
		final CountDownLatch insideRoomLock = new CountDownLatch(1);
	}

	@TestConfiguration(proxyBeanMethods = false)
	static class FixtureHooks {
		@Bean Gate gate() { return new Gate(); }

		@Bean @Primary ReservationEventPublisher pausingPublisher(OutboxReservationEventPublisher publisher, Gate gate) {
			return event -> {
				publisher.publish(event);
				if (gate.failBeforeCommit.getAndSet(false)) throw new IllegalStateException("Synthetic rollback after outbox insert");
				var pause = gate.pause.getAndSet(null);
				if (pause == null) return;
				pause.arrived().countDown();
				try {
					if (!pause.release().await(15, TimeUnit.SECONDS)) throw new IllegalStateException("Fixture release timeout");
				} catch (InterruptedException interrupted) {
					Thread.currentThread().interrupt();
					throw new IllegalStateException("Fixture interrupted", interrupted);
				}
			};
		}

		@Bean @Primary ReservationCreationLock faultingLock(RedisReservationCreationLock actual, Gate gate) {
			return new ReservationCreationLock() {
				@Override public <T> T execute(Long roomId, Supplier<T> work) {
					return actual.execute(roomId, () -> {
						gate.insideRoomLock.countDown();
						T committed = work.get();
						if (gate.failAfterCommit.getAndSet(false)) {
							throw new BusinessException(RoomInventoryErrorCode.LOCK_SERVICE_UNAVAILABLE);
						}
						return committed;
					});
				}
			};
		}
	}
}
