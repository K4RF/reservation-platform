package junsik.reservation.event.reservation.consumer;

import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.slf4j.event.Level;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.kafka.annotation.KafkaListener;
import org.springframework.stereotype.Component;

import junsik.reservation.event.reservation.ReservationEvent;
import junsik.reservation.global.observability.RequestLogs;
import junsik.reservation.service.reservation.ReservationEventIdempotencyService;
import junsik.reservation.service.reservation.ReservationEventProcessingResult;

@Component
@ConditionalOnProperty(
		name = "reservation.kafka.enabled",
		havingValue = "true",
		matchIfMissing = true
)
public class ReservationEventConsumer {

	private final ReservationEventIdempotencyService idempotencyService;

	public ReservationEventConsumer(ReservationEventIdempotencyService idempotencyService) {
		this.idempotencyService = idempotencyService;
	}

	@KafkaListener(
			topics = "${reservation.kafka.reservation-topic}",
			groupId = "${spring.kafka.consumer.group-id}"
	)
	public void consume(ConsumerRecord<String, ReservationEvent> record) {
		try (var scope = RequestLogs.scope(null)) { process(record); }
	}

	private void process(ConsumerRecord<String, ReservationEvent> record) {
		ReservationEvent event = record.value();
		if (event == null) {
			throw new IllegalArgumentException("event must not be null");
		}
		validateKey(record.key(), event);
		ReservationEventProcessingResult result = idempotencyService.process(event);
		RequestLogs.event(Level.INFO, "consumer.process",
				result == ReservationEventProcessingResult.DUPLICATE ? "duplicate" : "processed",
				event.metadata().eventId(), event.metadata().eventType().name());
	}

	private void validateKey(String key, ReservationEvent event) {
		if (!event.partitionKey().equals(key)) {
			throw new IllegalArgumentException("Kafka key must match the Reservation aggregate ID");
		}
	}
}
