package junsik.reservation.config;

import java.time.Clock;

import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import junsik.reservation.repository.ReservationCreationClaimRepository;

@Configuration(proxyBeanMethods = false)
@EnableScheduling
@ConditionalOnProperty(name = "reservation.idempotency.cleanup-enabled", havingValue = "true", matchIfMissing = true)
class ReservationCreationClaimCleanup {
	private final ReservationCreationClaimRepository claims;
	private final Clock clock;

	ReservationCreationClaimCleanup(ReservationCreationClaimRepository claims, Clock clock) {
		this.claims = claims;
		this.clock = clock;
	}

	@Scheduled(initialDelayString = "5m", fixedDelayString = "5m")
	@Transactional(isolation = Isolation.READ_COMMITTED)
	public void deleteExpiredBatch() {
		claims.deleteExpiredBatch(clock.instant());
	}
}
