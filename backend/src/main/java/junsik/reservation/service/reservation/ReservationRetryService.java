package junsik.reservation.service.reservation;

import java.util.function.Supplier;

import org.slf4j.event.Level;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.orm.ObjectOptimisticLockingFailureException;
import org.springframework.stereotype.Service;

import junsik.reservation.dto.reservation.request.CreateReservationRequest;
import junsik.reservation.dto.reservation.response.ReservationResponse;
import junsik.reservation.global.exception.BusinessException;
import junsik.reservation.global.observability.OperationalMeters.Attempt;
import junsik.reservation.global.observability.OperationalMeters.Retry;
import junsik.reservation.global.observability.OperationalMeters;
import junsik.reservation.global.observability.RequestLogs;

@Service
public class ReservationRetryService implements ReservationCreator {

	static final int MAX_ATTEMPTS = 3;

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
		return retry(() -> reservationService.create(memberId, request));
	}

	ReservationResponse create(Long memberId, CreateReservationRequest request, ReservationCreationIntent intent) {
		return retry(() -> reservationService.createWithIntent(memberId, request, intent));
	}

	private ReservationResponse retry(Supplier<ReservationResponse> create) {
		boolean trace = ReservationCreationMeasurement.LOGGER.isTraceEnabled();
		boolean measure = trace || meters.enabled();
		for (int attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
			if (attempt > 1) meters.retry(Retry.STARTED);
			long started = measure ? System.nanoTime() : 0L;
			Attempt outcome = Attempt.FAILURE;
			try {
				ReservationResponse response = create.get();
				outcome = Attempt.RETURNED;
				return response;
			} catch (ObjectOptimisticLockingFailureException exception) {
				outcome = Attempt.CONFLICT;
				if (attempt == MAX_ATTEMPTS) {
					meters.retry(Retry.EXHAUSTED);
					throw exception;
				}
				int next = attempt + 1;
				RequestLogs.write(Level.WARN, "reservation.create", "retry", b -> b.addKeyValue("attempt", next));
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
