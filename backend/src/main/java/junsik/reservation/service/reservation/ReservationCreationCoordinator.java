package junsik.reservation.service.reservation;

import java.util.function.Supplier;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.orm.ObjectOptimisticLockingFailureException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import junsik.reservation.dto.reservation.request.CreateReservationRequest;
import junsik.reservation.dto.reservation.response.ReservationResponse;
import junsik.reservation.global.exception.BusinessException;
import junsik.reservation.global.observability.OperationalMeters;
import junsik.reservation.global.observability.OperationalMeters.Creation;

@Service
public class ReservationCreationCoordinator {

	private final ReservationCreationLock creationLock;
	private final ReservationCreator reservationCreator;
	private final OperationalMeters meters;

	@Autowired
	public ReservationCreationCoordinator(
			ReservationCreationLock creationLock,
			ReservationCreator reservationCreator,
			OperationalMeters meters
	) {
		this.creationLock = creationLock;
		this.reservationCreator = reservationCreator;
		this.meters = meters;
	}

	ReservationCreationCoordinator(ReservationCreationLock creationLock, ReservationCreator reservationCreator) {
		this(creationLock, reservationCreator, new OperationalMeters(null));
	}

	public ReservationResponse create(Long memberId, CreateReservationRequest request) {
		return createWithLock(request.roomId(), () -> reservationCreator.create(memberId, request));
	}

	ReservationResponse createWithLock(Long roomId, Supplier<ReservationResponse> create) {
		if (!meters.enabled()) {
			return creationLock.execute(roomId, create);
		}
		boolean[] knownCommit = {false};
		try {
			ReservationResponse result = creationLock.execute(roomId, () -> {
				ReservationResponse response = create.get();
				// The real creator has returned through ReservationService's transaction proxy.
				if (!TransactionSynchronizationManager.isActualTransactionActive()) {
					knownCommit[0] = true;
					meters.committed();
				} else if (TransactionSynchronizationManager.isSynchronizationActive()) {
					TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
						@Override
						public void afterCommit() {
							meters.committed();
						}
					});
				}
				return response;
			});
			meters.creation(knownCommit[0] ? Creation.COMMITTED : Creation.PENDING_TRANSACTION);
			return result;
		} catch (RuntimeException failure) {
			meters.creation(knownCommit[0] ? Creation.COMMITTED_WITH_RELEASE_ERROR : failureOutcome(failure));
			throw failure;
		}
	}

	private Creation failureOutcome(RuntimeException failure) {
		if (failure instanceof ObjectOptimisticLockingFailureException ||
				failure instanceof ReservationCreationResults.ClaimConflict ||
				(failure instanceof BusinessException business && business.getErrorCode().getStatus().is4xxClientError())) {
			return Creation.REJECTED;
		}
		return Creation.SYSTEM_FAILURE;
	}
}
