package junsik.reservation.service.reservation;

import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.TimeUnit;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.slf4j.event.Level;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import junsik.reservation.config.ReservationOutboxProperties;
import junsik.reservation.entity.reservation.ReservationOutboxEvent;
import junsik.reservation.event.reservation.KafkaReservationEventProducer;
import junsik.reservation.event.reservation.ReservationEvent;
import junsik.reservation.event.reservation.ReservationOutboxEventSerializer;
import junsik.reservation.global.observability.EventMeters;
import junsik.reservation.global.observability.RequestLogs;
import junsik.reservation.repository.ReservationOutboxEventRepository;

@Service
@ConditionalOnProperty(
		name = {
				"reservation.kafka.enabled",
				"reservation.kafka.outbox.enabled"
		},
		havingValue = "true",
		matchIfMissing = true
)
public class ReservationOutboxPublisher {

	private static final Logger measurement = LoggerFactory.getLogger("reservation.lifecycle.measurement");

	private final ReservationOutboxEventRepository outboxEventRepository;
	private final ReservationOutboxEventSerializer serializer;
	private final KafkaReservationEventProducer producer;
	private final ReservationOutboxProperties properties;
	private final Clock clock;
	private final EventMeters meters;

	public ReservationOutboxPublisher(
			ReservationOutboxEventRepository outboxEventRepository,
			ReservationOutboxEventSerializer serializer,
			KafkaReservationEventProducer producer,
			ReservationOutboxProperties properties,
			Clock clock, EventMeters meters
	) {
		this.outboxEventRepository = outboxEventRepository;
		this.serializer = serializer;
		this.producer = producer;
		this.properties = properties;
		this.clock = clock;
		this.meters = meters;
	}

	@Transactional(isolation = Isolation.READ_COMMITTED)
	public int publishPendingBatch() {
		boolean observe = measurement.isTraceEnabled();
		long begin = System.nanoTime();
		var published = new java.util.concurrent.atomic.AtomicInteger();
		if (TransactionSynchronizationManager.isSynchronizationActive()) {
			TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
				@Override
				public void afterCompletion(int status) {
					String outcome = status == STATUS_COMMITTED ? "commit" : status == STATUS_ROLLED_BACK ? "rollback" : "unknown";
					meters.elapsed("outbox.poll", outcome, begin);
					if (published.get() > 0) meters.count("outbox.published.rows", outcome, published.get());
				}
			});
		}
		int limit = properties.batchSize();
		// Look ahead one batch so a competing publisher can skip locked heads, not their successors.
		var headIds = outboxEventRepository.findPendingHeadIds((int) Math.min(2L * limit, Integer.MAX_VALUE));
		List<ReservationOutboxEvent> pendingEvents = headIds.isEmpty() ? List.of()
				: outboxEventRepository.claimPendingHeads(headIds, limit);
		meters.batchSize(pendingEvents.size());
		for (ReservationOutboxEvent outboxEvent : pendingEvents) {
			if (Thread.currentThread().isInterrupted()) break;
			if (publish(outboxEvent, observe)) {
				published.incrementAndGet();
			}
		}
		if (observe && !pendingEvents.isEmpty() && TransactionSynchronizationManager.isSynchronizationActive()) {
			int rows = pendingEvents.size();
			TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
				@Override
				public void afterCompletion(int status) {
					measurement.trace("LOAD_OUTBOX_BATCH rows={} published={} committed={} elapsedNs={}",
							rows, published.get(), status == STATUS_COMMITTED, System.nanoTime() - begin);
				}
			});
		}
		return published.get();
	}

	private boolean publish(ReservationOutboxEvent outboxEvent, boolean observe) {
		outboxEvent.recordAttempt(Instant.now(clock));
		meters.count("outbox.publication", "attempt", 1);
		ReservationEvent event;
		try {
			event = serializer.deserialize(
					outboxEvent.getEventType(),
					outboxEvent.getPayload()
			);
			var metadata = event.metadata();
			if (!outboxEvent.getEventId().equals(metadata.eventId())
					|| !outboxEvent.getAggregateType().equals(metadata.aggregateType())
					|| !outboxEvent.getAggregateId().equals(metadata.aggregateId())
					|| outboxEvent.getEventType() != metadata.eventType()
					|| outboxEvent.getEventVersion() != metadata.schemaVersion()) {
				throw new IllegalArgumentException("Outbox record and event contract disagree");
			}
		} catch (RuntimeException invalid) {
			recordFailure(outboxEvent, Failure.INVALID_CONTRACT);
			return false;
		}
		try {
			long start = System.nanoTime();
			boolean acknowledged = false;
			try {
				producer.send(event).get(properties.publishTimeout().toMillis(), TimeUnit.MILLISECONDS);
				acknowledged = true;
			} finally {
				meters.elapsed("outbox.send", acknowledged ? "ack" : "error", start);
				if (observe) {
					measurement.trace("LOAD_OUTBOX_SEND ack={} elapsedNs={}", acknowledged, System.nanoTime() - start);
				}
			}
			outboxEvent.markPublished(Instant.now(clock));
			meters.age("outbox.record.to.ack", outboxEvent.getCreatedAt(), outboxEvent.getPublishedAt());
			RequestLogs.event(Level.INFO, "outbox.send", "ack", outboxEvent.getEventId(), outboxEvent.getEventType().name());
			return true;
		} catch (InterruptedException exception) {
			Thread.currentThread().interrupt();
			recordFailure(outboxEvent, Failure.INTERRUPTED);
			return false;
		} catch (TimeoutException exception) {
			// An eventual ACK from this future does not publish the DB row or release its successors.
			recordFailure(outboxEvent, Failure.ACK_TIMEOUT);
			return false;
		} catch (Exception exception) {
			recordFailure(outboxEvent, Failure.SEND_ERROR);
			return false;
		}
	}

	private void recordFailure(ReservationOutboxEvent outboxEvent, Failure failure) {
		meters.count("outbox.publication", "error", 1);
		String reason = failure.name().toLowerCase(java.util.Locale.ROOT);
		meters.count("outbox.head.failure", reason, 1);
		outboxEvent.recordFailure(reason);
		RequestLogs.write(Level.WARN, "outbox.send", "failed", fields -> {
			fields.addKeyValue("causeType", reason).addKeyValue("eventType", outboxEvent.getEventType().name());
			try { fields.addKeyValue("eventId", outboxEvent.getEventId()); }
			catch (IllegalArgumentException invalidId) { /* Never log the malformed value. */ }
		});
	}

	private enum Failure { INVALID_CONTRACT, ACK_TIMEOUT, INTERRUPTED, SEND_ERROR }
}
