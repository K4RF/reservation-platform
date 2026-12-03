package junsik.reservation.service.reservation;

import java.time.Clock;
import java.util.List;
import java.util.Optional;

import org.springframework.stereotype.Service;

import junsik.reservation.dto.reservation.request.CreateReservationRequest;
import junsik.reservation.dto.reservation.response.ReservationResponse;
import junsik.reservation.enums.ReservationErrorCode;
import junsik.reservation.global.exception.BusinessException;
import junsik.reservation.repository.ReservationCreationClaimRepository;

/** Owner-scoped durable lookup; a committed result can be recovered without acquiring a Redis lock. */
@Service
public class ReservationCreationResults {
	public static final String KEY_HEADER = "Idempotency-Key";

	private final ReservationCreationClaimRepository claims;
	private final ReservationService reservations;
	private final ReservationRetryService retry;
	private final ReservationCreationCoordinator coordinator;
	private final Clock clock;

	public ReservationCreationResults(ReservationCreationClaimRepository claims, ReservationService reservations,
			ReservationRetryService retry, ReservationCreationCoordinator coordinator, Clock clock) {
		this.claims = claims;
		this.reservations = reservations;
		this.retry = retry;
		this.coordinator = coordinator;
		this.clock = clock;
	}

	public Outcome submit(Long memberId, CreateReservationRequest request, List<String> keys) {
		if (keys == null) return new Outcome(coordinator.create(memberId, request), true);
		var intent = ReservationCreationIntent.forRequest(ReservationCreationIntent.parse(keys), request);
		var existing = committed(memberId, intent.keyHash(), intent.fingerprint());
		if (existing.isPresent()) return new Outcome(existing.get(), false);
		try {
			return new Outcome(coordinator.createWithLock(request.roomId(), () -> retry.create(memberId, request, intent)), true);
		} catch (ClaimConflict collision) {
			// This runs after the losing transaction rolled back. It sees the winner's commit, not uncommitted state.
			return new Outcome(committed(memberId, intent.keyHash(), intent.fingerprint())
					.orElseThrow(collision::integrityFailure), false);
		}
	}

	public ReservationResponse lookup(Long memberId, List<String> keys) {
		return committed(memberId, ReservationCreationIntent.hash(ReservationCreationIntent.parse(keys)), null)
				.orElseThrow(() -> new BusinessException(ReservationErrorCode.CREATION_RESULT_UNAVAILABLE));
	}

	private Optional<ReservationResponse> committed(Long memberId, String keyHash, String expected) {
		return claims.findByMemberIdAndKeyHashAndExpiresAtAfter(memberId, keyHash, clock.instant()).map(claim -> {
			if (expected != null && !expected.equals(claim.getFingerprint())) {
				throw new BusinessException(ReservationErrorCode.IDEMPOTENCY_CONFLICT);
			}
			if (claim.getReservationId() == null) throw new IllegalStateException("Committed creation claim has no result");
			return reservations.getById(memberId, claim.getReservationId());
		});
	}

	public record Outcome(ReservationResponse reservation, boolean created) {}

	static final class ClaimConflict extends RuntimeException {
		private final org.springframework.dao.DataIntegrityViolationException integrityFailure;

		ClaimConflict(org.springframework.dao.DataIntegrityViolationException integrityFailure) {
			super("Reservation creation claim collision");
			this.integrityFailure = integrityFailure;
		}

		org.springframework.dao.DataIntegrityViolationException integrityFailure() { return integrityFailure; }
	}
}
