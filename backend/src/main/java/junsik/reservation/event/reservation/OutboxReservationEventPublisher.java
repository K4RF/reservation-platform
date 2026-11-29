package junsik.reservation.event.reservation;

import java.util.Objects;

import org.slf4j.event.Level;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import junsik.reservation.entity.reservation.ReservationOutboxEvent;
import junsik.reservation.global.observability.RequestLogs;
import junsik.reservation.repository.ReservationOutboxEventRepository;

@Component
public class OutboxReservationEventPublisher implements ReservationEventPublisher {

	private final ReservationOutboxEventRepository outboxEventRepository;
	private final ReservationOutboxEventSerializer serializer;

	public OutboxReservationEventPublisher(
			ReservationOutboxEventRepository outboxEventRepository,
			ReservationOutboxEventSerializer serializer
	) {
		this.outboxEventRepository = outboxEventRepository;
		this.serializer = serializer;
	}

	@Override
	@Transactional(propagation = Propagation.MANDATORY)
	public void publish(ReservationEvent event) {
		ReservationEvent requiredEvent = Objects.requireNonNull(event, "event must not be null");
		String correlation = RequestLogs.current();
		var metadata = requiredEvent.metadata();
		if (TransactionSynchronizationManager.isSynchronizationActive()) {
			TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
				@Override public void afterCompletion(int status) {
					try (var scope = RequestLogs.scope(correlation)) {
						String outcome = status == STATUS_COMMITTED ? "commit" : status == STATUS_ROLLED_BACK ? "rollback" : "unknown";
						RequestLogs.event(Level.INFO, "outbox.record", outcome, metadata.eventId(), metadata.eventType().name());
					}
				}
			});
		}
		outboxEventRepository.save(ReservationOutboxEvent.create(
				requiredEvent,
				serializer.serialize(requiredEvent)
		));
	}
}
