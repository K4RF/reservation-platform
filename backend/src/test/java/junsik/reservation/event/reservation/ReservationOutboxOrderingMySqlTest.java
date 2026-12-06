package junsik.reservation.event.reservation;

import static junsik.reservation.support.AccommodationFixture.accommodation;
import static junsik.reservation.support.MemberFixture.member;
import static junsik.reservation.support.RoomFixture.room;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.awaitility.Awaitility.await;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.timeout;

import java.math.BigDecimal;
import java.time.Duration;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

import org.apache.kafka.clients.consumer.ConsumerConfig;
import org.apache.kafka.clients.consumer.KafkaConsumer;
import org.apache.kafka.common.TopicPartition;
import org.apache.kafka.common.serialization.StringDeserializer;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.redisson.api.RedissonClient;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.kafka.core.DefaultKafkaProducerFactory;
import org.springframework.kafka.support.SendResult;
import org.springframework.kafka.test.EmbeddedKafkaBroker;
import org.springframework.kafka.test.context.EmbeddedKafka;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

import junsik.reservation.repository.ReservationOutboxEventRepository;
import junsik.reservation.config.ReservationKafkaProperties;
import junsik.reservation.config.ReservationOutboxProperties;
import junsik.reservation.global.observability.EventMeters;
import junsik.reservation.dto.reservation.request.CreateReservationRequest;
import junsik.reservation.dto.reservation.request.RepresentativeGuestRequest;
import junsik.reservation.dto.reservation.request.UpdateReservationScheduleRequest;
import junsik.reservation.entity.room.RoomInventory;
import junsik.reservation.enums.ReservationStatus;
import junsik.reservation.repository.AccommodationRepository;
import junsik.reservation.repository.MemberRepository;
import junsik.reservation.repository.RoomInventoryRepository;
import junsik.reservation.repository.RoomRepository;
import junsik.reservation.service.reservation.ReservationService;
import junsik.reservation.service.reservation.ReservationEventAuditLogService;
import junsik.reservation.service.reservation.ReservationOutboxPublisher;
import junsik.reservation.support.MySqlIntegrationTestSupport;
import tools.jackson.databind.ObjectMapper;

@SpringBootTest(properties = {
		"spring.jpa.hibernate.ddl-auto=create",
		"reservation.kafka.enabled=true",
		"reservation.kafka.outbox.enabled=true",
		"reservation.kafka.outbox.scheduling-enabled=false",
		"reservation.kafka.outbox.batch-size=1",
		"reservation.kafka.outbox.publish-timeout=4s",
		"spring.kafka.consumer.group-id=ordering-mysql-fixture"
})
@EmbeddedKafka(partitions = 3, topics = ReservationOutboxOrderingMySqlTest.TOPIC,
		bootstrapServersProperty = "spring.kafka.bootstrap-servers")
@DirtiesContext
class ReservationOutboxOrderingMySqlTest extends MySqlIntegrationTestSupport {
	static final String TOPIC = "reservation.events.v1";
	private static final Instant TIME = Instant.parse("2024-01-01T00:00:00Z");
	private static final LocalDate STAY = LocalDate.of(2031, 2, 3);
	private static final String NUMBER = "RSV-20310203-0000000000000001";
	private static final BigDecimal PRICE = new BigDecimal("1000.00");

	@Autowired ReservationOutboxPublisher publisher;
	@Autowired ReservationEventPublisher recorder;
	@Autowired ReservationOutboxEventRepository outbox;
	@Autowired JdbcTemplate jdbc;
	@Autowired PlatformTransactionManager transactions;
	@Autowired KafkaTemplate<Object, Object> kafka;
	@Autowired EmbeddedKafkaBroker broker;
	@Autowired ObjectMapper json;
	@Autowired ReservationOutboxEventSerializer serializer;
	@Autowired ReservationKafkaProperties kafkaProperties;
	@Autowired ReservationOutboxProperties outboxProperties;
	@Autowired EventMeters meters;
	@Autowired ReservationService reservations;
	@Autowired AccommodationRepository accommodations;
	@Autowired RoomRepository rooms;
	@Autowired MemberRepository members;
	@Autowired RoomInventoryRepository inventories;
	@MockitoSpyBean KafkaReservationEventProducer producer;
	@MockitoBean ReservationEventAuditLogService audit;
	@MockitoBean RedissonClient redisson;

	@BeforeEach
	void clearFixtureOutbox() {
		outbox.deleteAll();
	}

	@Test
	void lockedHeadDoesNotReleaseSuccessorsAndAnotherPublisherCanProgressDuringLateAck() throws Exception {
		var chain = chain(430L);
		var independent = created(431L, TIME.plusSeconds(3));
		record(chain.created, chain.changed, chain.cancelled, independent);
		assertThat(id(chain.created)).isLessThan(id(chain.changed));
		assertThat(id(chain.changed)).isLessThan(id(chain.cancelled));
		// Domain timestamps intentionally run backward. Ordering comes from the durable identity, not occurredAt.
		var inSend = new CountDownLatch(1);
		var lateAck = new CompletableFuture<SendResult<Object, Object>>();
		doAnswer(invocation -> {
			inSend.countDown();
			return lateAck;
		}).doCallRealMethod().when(producer).send(chain.created);
		try (var workers = Executors.newFixedThreadPool(2)) {
			var firstPoll = workers.submit(publisher::publishPendingBatch);
			assertThat(inSend.await(8, TimeUnit.SECONDS)).isTrue();
			var concurrentPoll = workers.submit(publisher::publishPendingBatch);
			assertThat(concurrentPoll.get(3, TimeUnit.SECONDS)).isOne();
			assertThat(status(independent)).isEqualTo("PUBLISHED");
			assertThat(attempts(chain.changed)).isZero();
			assertThat(attempts(chain.cancelled)).isZero();
			assertThat(firstPoll.get(6, TimeUnit.SECONDS)).isZero();
		}
		assertThat(lastError(chain.created)).isEqualTo("ack_timeout");
		lateAck.complete(kafka.send(TOPIC, chain.created.partitionKey(), chain.created).get(6, TimeUnit.SECONDS));
		assertThat(status(chain.created)).isEqualTo("PENDING");
		assertThat(attempts(chain.changed)).isZero();
		assertThat(publisher.publishPendingBatch()).isOne(); // retries only the head first
		assertThat(publisher.publishPendingBatch()).isOne();
		assertThat(publisher.publishPendingBatch()).isOne();
		assertThat(publisher.publishPendingBatch()).isZero();
		assertDelivery(chain, 2);
	}

	@Test
	void afterBrokerAckButDatabaseRollbackTheNextPublisherRetriesTheSameHead() {
		var chain = chain(440L);
		record(chain.created, chain.changed, chain.cancelled);
		new TransactionTemplate(transactions).executeWithoutResult(status -> {
			assertThat(publisher.publishPendingBatch()).isOne(); // broker ACK reached the publisher
			status.setRollbackOnly();
		});
		assertThat(status(chain.created)).isEqualTo("PENDING");
		assertThat(attempts(chain.created)).isZero();
		assertThat(attempts(chain.changed)).isZero();
		var factory = new DefaultKafkaProducerFactory<Object, Object>(kafka.getProducerFactory().getConfigurationProperties());
		try {
			// Simulate replacement, including a new Kafka producer client without the prior producer session.
			var replacement = new ReservationOutboxPublisher(outbox, serializer,
					new KafkaReservationEventProducer(new KafkaTemplate<>(factory), kafkaProperties),
					outboxProperties, Clock.systemUTC(), meters);
			var transaction = new TransactionTemplate(transactions);
			transaction.setIsolationLevel(TransactionDefinition.ISOLATION_READ_COMMITTED);
			for (int i = 0; i < 3; i++) {
				assertThat(transaction.<Integer>execute(status -> replacement.publishPendingBatch())).isOne();
			}
		} finally { factory.destroy(); }
		assertDelivery(chain, 2);
		assertThat(outbox.findAll()).allMatch(row -> row.getPublishedAt() != null);
	}

	@Test
	void aPoisonHeadBlocksOnlyItsOwnAggregateWithoutCountingTheFollowersAsAttempts() {
		var chain = chain(450L);
		var independent = created(451L, TIME.plusSeconds(3));
		record(chain.created, chain.changed, chain.cancelled, independent);
		jdbc.update("UPDATE reservation_outbox_events SET payload = ? WHERE id = ?", "{", id(chain.created));
		assertThat(publisher.publishPendingBatch()).isZero();
		assertThat(lastError(chain.created)).isEqualTo("invalid_contract");
		assertThat(publisher.publishPendingBatch()).isOne();
		assertThat(status(independent)).isEqualTo("PUBLISHED");
		assertThat(status(chain.created)).isEqualTo("PENDING");
		assertThat(attempts(chain.changed)).isZero();
		assertThat(attempts(chain.cancelled)).isZero();
	}

	@Test
	void concurrentCancelWaitsForTheScheduleCommitAndUsesItsNewInventoryAndPrice() throws Exception {
		var owner = members.saveAndFlush(member("ordering-" + UUID.randomUUID() + "@example.test"));
		var room = rooms.saveAndFlush(room(accommodations.saveAndFlush(accommodation())));
		for (int d = 0; d < 3; d++) inventories.saveAndFlush(RoomInventory.create(room, STAY.plusDays(d), 1));
		var reservation = reservations.create(owner.getId(), new CreateReservationRequest(room.getId(), 1, STAY,
				STAY.plusDays(1), new RepresentativeGuestRequest("Fixture", "fixture@example.test", "010-1111-2222")));
		var changedIdAllocated = new CountDownLatch(1);
		var allowCommit = new CountDownLatch(1);
		var cancellationStarted = new CountDownLatch(1);
		try (var workers = Executors.newFixedThreadPool(2)) {
			var change = workers.submit(() -> new TransactionTemplate(transactions).execute(status -> {
				var result = reservations.updateSchedule(owner.getId(), reservation.reservationId(),
						new UpdateReservationScheduleRequest(STAY.plusDays(1), STAY.plusDays(3)));
				changedIdAllocated.countDown();
				try {
					if (!allowCommit.await(8, TimeUnit.SECONDS)) throw new IllegalStateException("Fixture timed out");
				} catch (InterruptedException interrupted) {
					Thread.currentThread().interrupt();
					throw new IllegalStateException(interrupted);
				}
				return result;
			}));
			try {
				assertThat(changedIdAllocated.await(5, TimeUnit.SECONDS)).isTrue();
				var cancel = workers.submit(() -> {
					cancellationStarted.countDown();
					return reservations.cancel(owner.getId(), reservation.reservationId());
				});
				assertThat(cancellationStarted.await(5, TimeUnit.SECONDS)).isTrue();
				assertThatThrownBy(() -> cancel.get(250, TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
				allowCommit.countDown();
				var changed = change.get(7, TimeUnit.SECONDS);
				var cancelled = cancel.get(7, TimeUnit.SECONDS);
				assertThat(cancelled.totalAmount()).isEqualByComparingTo(changed.totalAmount());
				assertThat(cancelled.status()).isEqualTo(ReservationStatus.CANCELLED);
			} finally { allowCommit.countDown(); }
		}
		assertThat(jdbc.queryForList("SELECT event_type FROM reservation_outbox_events WHERE aggregate_id=? ORDER BY id",
				String.class, reservation.reservationId())).containsExactly(
						"RESERVATION_CREATED", "RESERVATION_CHANGED", "RESERVATION_CANCELLED");
		assertThat(jdbc.queryForObject("SELECT SUM(reserved_quantity) FROM room_inventories WHERE room_id=?",
				Integer.class, room.getId())).isZero();
	}

	private void assertDelivery(Chain chain, int createdCopies) {
		var ids = List.of(chain.created.metadata().eventId(), chain.changed.metadata().eventId(),
				chain.cancelled.metadata().eventId());
		var records = readRecords(ids, createdCopies + 2);
		assertThat(records).extracting(Delivery::partition).containsOnly(records.getFirst().partition());
		assertThat(records).extracting(Delivery::key).containsOnly(chain.created.partitionKey());
		assertThat(records.stream().map(Delivery::eventId).distinct()).containsExactlyElementsOf(ids);
		assertThat(records.stream().filter(item -> item.eventId().equals(ids.getFirst()))).hasSize(createdCopies);
		verify(audit, timeout(8_000).times(1)).recordCreated(chain.created);
		verify(audit, timeout(8_000).times(1)).recordChanged(chain.changed);
		verify(audit, timeout(8_000).times(1)).recordCancelled(chain.cancelled);
		await().atMost(Duration.ofSeconds(8)).untilAsserted(() -> assertThat(jdbc.queryForObject(
				"SELECT COUNT(*) FROM processed_reservation_events WHERE event_id IN (?, ?, ?)", Integer.class,
				ids.get(0).toString(), ids.get(1).toString(), ids.get(2).toString())).isEqualTo(3));
	}

	private List<Delivery> readRecords(List<UUID> expected, int count) {
		Map<String, Object> configs = Map.of(
				ConsumerConfig.BOOTSTRAP_SERVERS_CONFIG, broker.getBrokersAsString(),
				ConsumerConfig.ENABLE_AUTO_COMMIT_CONFIG, false);
		try (var reader = new KafkaConsumer<>(configs, new StringDeserializer(), new StringDeserializer())) {
			var partitions = List.of(new TopicPartition(TOPIC, 0), new TopicPartition(TOPIC, 1), new TopicPartition(TOPIC, 2));
			reader.assign(partitions);
			reader.seekToBeginning(partitions);
			var records = new ArrayList<Delivery>();
			long deadline = System.nanoTime() + Duration.ofSeconds(8).toNanos();
			while (records.size() < count && System.nanoTime() < deadline) {
				for (var record : reader.poll(Duration.ofMillis(200))) {
					var id = UUID.fromString(json.readTree(record.value()).path("metadata").path("eventId").asText());
					if (expected.contains(id)) records.add(new Delivery(record.partition(), record.offset(), record.key(), id));
				}
			}
			assertThat(records).hasSize(count);
			return records.stream().sorted(Comparator.comparingLong(Delivery::offset)).toList();
		}
	}

	private void record(ReservationEvent... events) {
		new TransactionTemplate(transactions).executeWithoutResult(status -> {
			for (var event : events) recorder.publish(event);
		});
	}

	private long id(ReservationEvent event) {
		return jdbc.queryForObject("SELECT id FROM reservation_outbox_events WHERE event_id=?", Long.class, key(event));
	}

	private String status(ReservationEvent event) {
		return jdbc.queryForObject("SELECT status FROM reservation_outbox_events WHERE event_id=?", String.class, key(event));
	}

	private String lastError(ReservationEvent event) {
		return jdbc.queryForObject("SELECT last_error FROM reservation_outbox_events WHERE event_id=?", String.class, key(event));
	}

	private int attempts(ReservationEvent event) {
		return jdbc.queryForObject("SELECT publish_attempts FROM reservation_outbox_events WHERE event_id=?", Integer.class, key(event));
	}

	private String key(ReservationEvent event) { return event.metadata().eventId().toString(); }

	private static Chain chain(long id) {
		return new Chain(created(id, TIME.plusSeconds(2)),
				ReservationChangedEvent.create(id, TIME.plusSeconds(1), new ReservationChangedPayload(
						NUMBER, 1L, 1L, STAY, STAY.plusDays(1), STAY.plusDays(1), STAY.plusDays(2), PRICE)),
				ReservationCancelledEvent.create(id, TIME, new ReservationCancelledPayload(
						NUMBER, 1L, 1L, STAY.plusDays(1), STAY.plusDays(2), TIME, BigDecimal.ZERO, PRICE)));
	}

	private static ReservationCreatedEvent created(long id, Instant time) {
		return ReservationCreatedEvent.create(id, time, new ReservationCreatedPayload(
				NUMBER, 1L, 1L, 1, STAY, STAY.plusDays(1), PRICE));
	}

	private record Chain(ReservationCreatedEvent created, ReservationChangedEvent changed, ReservationCancelledEvent cancelled) {}
	private record Delivery(int partition, long offset, String key, UUID eventId) {}
}
