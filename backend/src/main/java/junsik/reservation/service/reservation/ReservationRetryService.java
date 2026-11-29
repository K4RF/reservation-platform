package junsik.reservation.service.reservation;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.orm.ObjectOptimisticLockingFailureException;
import org.springframework.stereotype.Service;

import junsik.reservation.dto.reservation.request.CreateReservationRequest;
import junsik.reservation.dto.reservation.response.ReservationResponse;
import junsik.reservation.global.exception.BusinessException;
import junsik.reservation.global.observability.OperationalMeters;
import junsik.reservation.global.observability.OperationalMeters.Attempt;
import junsik.reservation.global.observability.OperationalMeters.Retry;

@Service
public class ReservationRetryService implements ReservationCreator {

	static final int MAX_ATTEMPTS = 3;

	private static final Logger log = LoggerFactory.getLogger(ReservationRetryService.class);

	private final ReservationService reservationService;
	private final OperationalMeters meters;

	@Autowired
	public ReservationRetryService(ReservationService reservationService, OperationalMeters meters) {
		this.reservationService = reservationService;
		this.meters = meters;
	}

	ReservationRetryService(ReservationService reservationService) {
		this(reservationService, new OperationalMeters(null));
	}

	@Override
	public ReservationResponse create(Long memberId, CreateReservationRequest request) {
		boolean trace = ReservationCreationMeasurement.LOGGER.isTraceEnabled();
		boolean measure = trace || meters.enabled();
		for (int attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
			if (attempt > 1) meters.retry(Retry.STARTED);
			long started = measure ? System.nanoTime() : 0L;
			Attempt outcome = Attempt.FAILURE;
			try {
				ReservationResponse response = reservationService.create(memberId, request);
				outcome = Attempt.RETURNED;
				return response;
			} catch (ObjectOptimisticLockingFailureException exception) {
				outcome = Attempt.CONFLICT;
				if (attempt == MAX_ATTEMPTS) {
					meters.retry(Retry.EXHAUSTED);
					throw exception;
				}
				log.warn(
						"Reservation inventory conflict. Retrying with a new transaction: attempt={}/{}",
						attempt + 1,
						MAX_ATTEMPTS
				);
			} catch (BusinessException rejection) {
				if (rejection.getErrorCode().getStatus().is4xxClientError()) outcome = Attempt.REJECTED;
				throw rejection;
			} finally {
				long elapsed = measure ? System.nanoTime() - started : 0;
				meters.transaction(elapsed, outcome);
				if (trace) {
					ReservationCreationMeasurement.LOGGER.trace(
							"LOAD_CREATION_TX attempt={} elapsedNs={} result={}",
							attempt, elapsed, switch (outcome) {
								case RETURNED -> "returned";
								case CONFLICT -> "conflict";
								default -> "error";
							}
					);
				}
			}
		}
		throw new IllegalStateException("Reservation retry loop completed without a result");
	}
}
