package junsik.reservation.entity.reservation;

import java.time.Instant;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Index;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;

@Entity
@Table(name = "reservation_creation_claims",
		uniqueConstraints = @UniqueConstraint(name = "uk_creation_claim_member_key", columnNames = {"member_id", "key_hash"}),
		indexes = @Index(name = "idx_creation_claim_expiry", columnList = "expires_at,id"))
public class ReservationCreationClaim {
	@Id
	@GeneratedValue(strategy = GenerationType.IDENTITY)
	private Long id;
	@Column(name = "member_id", nullable = false)
	private Long memberId;
	@Column(name = "key_hash", length = 64, nullable = false)
	private String keyHash;
	@Column(name = "fingerprint", length = 64, nullable = false)
	private String fingerprint;
	@Column(name = "reservation_id")
	private Long reservationId;
	@Column(name = "expires_at", nullable = false)
	private Instant expiresAt;

	protected ReservationCreationClaim() {}

	public ReservationCreationClaim(Long memberId, String keyHash, String fingerprint, Instant expiresAt) {
		this.memberId = memberId;
		this.keyHash = keyHash;
		this.fingerprint = fingerprint;
		this.expiresAt = expiresAt;
	}

	public void complete(Long reservationId, Instant expiresAt) {
		this.reservationId = reservationId;
		this.expiresAt = expiresAt;
	}

	public String getFingerprint() { return fingerprint; }
	public Long getReservationId() { return reservationId; }
}
