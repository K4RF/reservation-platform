package junsik.reservation.service.reservation;

import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.concurrent.TimeUnit;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.data.domain.PageRequest;
import org.springframework.kafka.support.SendResult;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import junsik.reservation.config.ReservationOutboxProperties;
import junsik.reservation.global.observability.EventMeters;
import junsik.reservation.entity.reservation.ReservationOutboxEvent;
import junsik.reservation.enums.ReservationOutboxStatus;
import junsik.reservation.event.reservation.KafkaReservationEventProducer;
import junsik.reservation.event.reservation.ReservationEvent;
import junsik.reservation.event.reservation.ReservationOutboxEventSerializer;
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

	private static final Logger log = LoggerFactory.getLogger(ReservationOutboxPublisher.class);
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

	@Transactional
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
		List<ReservationOutboxEvent> pendingEvents = outboxEventRepository.findBatchByStatusForUpdate(
				ReservationOutboxStatus.PENDING,
				PageRequest.of(0, properties.batchSize())
		);
		meters.batchSize(pendingEvents.size());
		for (ReservationOutboxEvent outboxEvent : pendingEvents) {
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
		try {
			ReservationEvent event = serializer.deserialize(
					outboxEvent.getEventType(),
					outboxEvent.getPayload()
			);
			long start = System.nanoTime();
			boolean acknowledged = false;
			SendResult<Object, Object> result;
			try {
				result = producer.send(event).get(properties.publishTimeout().toMillis(), TimeUnit.MILLISECONDS);
				acknowledged = true;
			} finally {
				meters.elapsed("outbox.send", acknowledged ? "ack" : "error", start);
				if (observe) {
					measurement.trace("LOAD_OUTBOX_SEND ack={} elapsedNs={}", acknowledged, System.nanoTime() - start);
				}
			}
			outboxEvent.markPublished(Instant.now(clock));
			meters.age("outbox.record.to.ack", outboxEvent.getCreatedAt(), outboxEvent.getPublishedAt());
			log.info(
					"Reservation Outbox event published: eventId={}, eventType={}, reservationId={}, topic={}, partition={}, offset={}",
					outboxEvent.getEventId(),
					outboxEvent.getEventType(),
					outboxEvent.getAggregateId(),
					result.getRecordMetadata().topic(),
					result.getRecordMetadata().partition(),
					result.getRecordMetadata().offset()
			);
			return true;
		} catch (InterruptedException exception) {
			Thread.currentThread().interrupt();
			recordFailure(outboxEvent, exception);
			return false;
		} catch (Exception exception) {
			recordFailure(outboxEvent, exception);
			return false;
		}
	}

	private void recordFailure(ReservationOutboxEvent outboxEvent, Exception exception) {
		meters.count("outbox.publication", "error", 1);
		String message = exception.getMessage() == null
				? exception.getClass().getSimpleName()
				: exception.getClass().getSimpleName() + ": " + exception.getMessage();
		outboxEvent.recordFailure(message);
		log.error(
				"Reservation Outbox event publish failed: eventId={}, eventType={}, reservationId={}, attempts={}",
				outboxEvent.getEventId(),
				outboxEvent.getEventType(),
				outboxEvent.getAggregateId(),
				outboxEvent.getPublishAttempts(),
				exception
		);
	}
}
