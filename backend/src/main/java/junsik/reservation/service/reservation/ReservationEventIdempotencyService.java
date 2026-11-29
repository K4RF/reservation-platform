package junsik.reservation.service.reservation;

import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.stereotype.Service;

import junsik.reservation.event.reservation.ReservationEvent;
import junsik.reservation.global.observability.EventMeters;
import java.time.Clock;
import junsik.reservation.repository.ProcessedReservationEventRepository;

@Service
public class ReservationEventIdempotencyService {

	private final ReservationEventProcessingTransaction processingTransaction;
	private final ProcessedReservationEventRepository processedEventRepository;
	private final EventMeters meters;
	private final Clock clock;

	public ReservationEventIdempotencyService(
			ReservationEventProcessingTransaction processingTransaction,
			ProcessedReservationEventRepository processedEventRepository, EventMeters meters, Clock clock
	) {
		this.processingTransaction = processingTransaction;
		this.processedEventRepository = processedEventRepository;
		this.meters = meters;
		this.clock = clock;
	}

	public ReservationEventProcessingResult process(ReservationEvent event) {
		long start = System.nanoTime();
		String outcome = "failure";
		try {
			var result = processOnce(event);
			outcome = result == ReservationEventProcessingResult.PROCESSED ? "processed" : "duplicate";
			meters.age("consumer.event.age", event.metadata().occurredAt(), clock.instant());
			return result;
		} finally {
			meters.elapsed("consumer.processing", outcome, start);
		}
	}

	private ReservationEventProcessingResult processOnce(ReservationEvent event) {
		try {
			processingTransaction.process(event);
			return ReservationEventProcessingResult.PROCESSED;
		} catch (DataIntegrityViolationException exception) {
			if (processedEventRepository.existsByEventId(event.metadata().eventId())) {
				return ReservationEventProcessingResult.DUPLICATE;
			}
			throw exception;
		}
	}
}
