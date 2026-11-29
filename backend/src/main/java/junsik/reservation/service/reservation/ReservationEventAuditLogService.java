package junsik.reservation.service.reservation;

import org.slf4j.event.Level;
import org.springframework.stereotype.Service;

import junsik.reservation.event.reservation.ReservationCancelledEvent;
import junsik.reservation.event.reservation.ReservationChangedEvent;
import junsik.reservation.event.reservation.ReservationCreatedEvent;
import junsik.reservation.event.reservation.ReservationEvent;
import junsik.reservation.global.observability.RequestLogs;

@Service
public class ReservationEventAuditLogService {

	public void recordCreated(ReservationCreatedEvent event) {
		record(event);
	}

	public void recordChanged(ReservationChangedEvent event) {
		record(event);
	}

	public void recordCancelled(ReservationCancelledEvent event) {
		record(event);
	}

	private void record(ReservationEvent event) {
		RequestLogs.event(Level.DEBUG, "consumer.audit", "attempt", event.metadata().eventId(), event.metadata().eventType().name());
	}
}
