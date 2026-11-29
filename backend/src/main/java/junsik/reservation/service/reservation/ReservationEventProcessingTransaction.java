package junsik.reservation.service.reservation;

import java.time.Clock;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import junsik.reservation.global.observability.EventMeters;

import junsik.reservation.entity.reservation.ProcessedReservationEvent;
import junsik.reservation.event.reservation.ReservationEvent;
import junsik.reservation.event.reservation.handler.ReservationEventHandlerRegistry;
import junsik.reservation.repository.ProcessedReservationEventRepository;

@Service
public class ReservationEventProcessingTransaction {

	private final ProcessedReservationEventRepository processedEventRepository;
	private final ReservationEventHandlerRegistry handlerRegistry;
	private final Clock clock;
	private final EventMeters meters;

	public ReservationEventProcessingTransaction(
			ProcessedReservationEventRepository processedEventRepository,
			ReservationEventHandlerRegistry handlerRegistry,
			Clock clock, EventMeters meters
	) {
		this.processedEventRepository = processedEventRepository;
		this.handlerRegistry = handlerRegistry;
		this.clock = clock;
		this.meters = meters;
	}

	@Transactional
	public void process(ReservationEvent event) {
		processedEventRepository.saveAndFlush(
				ProcessedReservationEvent.create(event, clock.instant())
		);
		long start = System.nanoTime();
		boolean handled = false;
		try {
			handlerRegistry.handle(event);
			handled = true;
		} finally {
			meters.elapsed("consumer.handler", handled ? "returned" : "failure", start);
		}
		TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
			@Override
			public void afterCommit() {
				meters.count("consumer.ledger", "commit", 1);
			}
		});
	}
}
