package junsik.reservation.repository;

import java.time.Instant;
import java.util.Optional;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;

import junsik.reservation.entity.reservation.ReservationCreationClaim;

public interface ReservationCreationClaimRepository extends JpaRepository<ReservationCreationClaim, Long> {
	Optional<ReservationCreationClaim> findByMemberIdAndKeyHashAndExpiresAtAfter(
			Long memberId, String keyHash, Instant now);
	boolean existsByMemberIdAndKeyHashAndExpiresAtLessThanEqual(Long memberId, String keyHash, Instant now);

	@Modifying
	@Query("delete from ReservationCreationClaim c where c.memberId = :memberId and c.keyHash = :keyHash and c.expiresAt <= :now")
	int deleteExpiredKey(Long memberId, String keyHash, Instant now);

	// Delete with the expiry predicate in the same statement, including when a second node runs cleanup.
	@Modifying
	@Query(value = "DELETE FROM reservation_creation_claims WHERE expires_at <= :now ORDER BY expires_at, id LIMIT 500",
			nativeQuery = true)
	int deleteExpiredBatch(Instant now);
}
