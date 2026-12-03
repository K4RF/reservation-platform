package junsik.reservation.repository;

import java.util.List;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import junsik.reservation.entity.reservation.ReservationOutboxEvent;

public interface ReservationOutboxEventRepository extends JpaRepository<ReservationOutboxEvent, Long> {

	// This entire read is a single committed snapshot: a successor cannot be visible
	// without its committed predecessor. In-progress publisher claims stay PENDING here.
	@Query(value = """
			SELECT candidate.id FROM reservation_outbox_events candidate
			WHERE candidate.status = 'PENDING'
			  AND NOT EXISTS (
			    SELECT 1 FROM reservation_outbox_events earlier
			    WHERE earlier.aggregate_type = candidate.aggregate_type
			      AND earlier.aggregate_id = candidate.aggregate_id
			      AND earlier.status = 'PENDING'
			      AND earlier.id < candidate.id
			  )
			ORDER BY candidate.poll_order_at, candidate.id
			LIMIT :limit
			""", nativeQuery = true)
	List<Long> findPendingHeadIds(@Param("limit") int limit);

	// Lock only IDs proven eligible by the snapshot, and recheck their current status.
	// Never reconstruct eligibility with a mixed current/snapshot read while claiming.
	@Query(value = """
			SELECT * FROM reservation_outbox_events
			WHERE id IN (:headIds) AND status = 'PENDING'
			ORDER BY poll_order_at, id LIMIT :limit FOR UPDATE SKIP LOCKED
			""", nativeQuery = true)
	List<ReservationOutboxEvent> claimPendingHeads(@Param("headIds") List<Long> headIds, @Param("limit") int limit);
}
