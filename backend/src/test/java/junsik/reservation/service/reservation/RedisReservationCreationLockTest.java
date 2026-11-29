package junsik.reservation.service.reservation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static junsik.reservation.support.OperationalMeterTestConfiguration.count;

import java.time.Duration;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.redisson.api.RLock;
import org.redisson.api.RedissonClient;
import org.redisson.client.RedisException;

import io.micrometer.core.instrument.config.MeterFilter;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import junsik.reservation.config.ReservationLockProperties;
import junsik.reservation.enums.RoomInventoryErrorCode;
import junsik.reservation.global.exception.BusinessException;
import junsik.reservation.global.observability.OperationalMeters;

@ExtendWith(MockitoExtension.class)
class RedisReservationCreationLockTest {

	private static final Long ROOM_ID = 7L;
	private static final long WAIT_MILLIS = 3_000L;
	private static final long LEASE_MILLIS = 30_000L;

	@Mock
	private RedissonClient redissonClient;

	@Mock
	private RLock lock;

	private RedisReservationCreationLock creationLock;
	private final SimpleMeterRegistry registry = new SimpleMeterRegistry();

	@BeforeEach
	void setUp() {
		ReservationLockProperties properties = new ReservationLockProperties(
				Duration.ofMillis(WAIT_MILLIS),
				Duration.ofSeconds(30)
		);
		creationLock = new RedisReservationCreationLock(redissonClient, properties, new OperationalMeters(registry));
		when(redissonClient.getLock("reservation:lock:room:{7}")).thenReturn(lock);
	}

	@AfterEach
	void clearInterruptedFlag() {
		Thread.interrupted();
		registry.close();
	}

	@Test
	void executesOperationAndUnlocksOwnedLock() throws InterruptedException {
		when(lock.tryLock(WAIT_MILLIS, LEASE_MILLIS, TimeUnit.MILLISECONDS)).thenReturn(true);
		when(lock.isHeldByCurrentThread()).thenReturn(true);

		String result = creationLock.execute(ROOM_ID, () -> "completed");

		assertThat(result).isEqualTo("completed");
		verify(lock).unlock();
		assertThat(waitCount("acquired")).isEqualTo(1);
		assertThat(holdCount("released")).isEqualTo(1);
	}

	@Test
	void unlocksOwnedLockWhenOperationFails() throws InterruptedException {
		IllegalStateException failure = new IllegalStateException("reservation failed");
		when(lock.tryLock(WAIT_MILLIS, LEASE_MILLIS, TimeUnit.MILLISECONDS)).thenReturn(true);
		when(lock.isHeldByCurrentThread()).thenReturn(true);

		assertThatThrownBy(() -> creationLock.execute(ROOM_ID, () -> {
			throw failure;
		})).isSameAs(failure);
		verify(lock).unlock();
	}

	@Test
	void doesNotUnlockWhenCurrentThreadLostOwnership() throws InterruptedException {
		when(lock.tryLock(WAIT_MILLIS, LEASE_MILLIS, TimeUnit.MILLISECONDS)).thenReturn(true);
		when(lock.isHeldByCurrentThread()).thenReturn(false);

		assertThat(creationLock.execute(ROOM_ID, () -> "completed"))
				.isEqualTo("completed");
		verify(lock, never()).unlock();
		assertThat(waitCount("acquired")).isEqualTo(1);
		assertThat(holdCount("ownership_lost")).isEqualTo(1);
	}

	@Test
	void rejectsRequestWhenLockWaitTimeExpires() throws InterruptedException {
		when(lock.tryLock(WAIT_MILLIS, LEASE_MILLIS, TimeUnit.MILLISECONDS)).thenReturn(false);

		assertLockAcquisitionFailure();
		verify(lock, never()).unlock();
		assertThat(waitCount("timeout")).isEqualTo(1);
		assertThat(holdCount("released")).isZero();
	}

	@Test
	void restoresInterruptedFlagAndRejectsRequest() throws InterruptedException {
		when(lock.tryLock(WAIT_MILLIS, LEASE_MILLIS, TimeUnit.MILLISECONDS))
				.thenThrow(new InterruptedException());

		assertLockAcquisitionFailure();
		assertThat(Thread.currentThread().isInterrupted()).isTrue();
		verify(lock, never()).unlock();
		assertThat(waitCount("interrupted")).isEqualTo(1);
	}

	@Test
	void rejectsRequestWhenRedisFailsDuringAcquisition() throws InterruptedException {
		RedisException failure = new RedisException("redis unavailable");
		when(lock.tryLock(WAIT_MILLIS, LEASE_MILLIS, TimeUnit.MILLISECONDS)).thenThrow(failure);

		assertLockServiceUnavailable(failure);
		verify(lock, never()).unlock();
		assertThat(waitCount("redis_failure")).isEqualTo(1);
	}

	@Test
	void rejectsRequestWhenRedisFailsDuringRelease() throws InterruptedException {
		RedisException failure = new RedisException("redis unavailable");
		when(lock.tryLock(WAIT_MILLIS, LEASE_MILLIS, TimeUnit.MILLISECONDS)).thenReturn(true);
		when(lock.isHeldByCurrentThread()).thenThrow(failure);

		assertLockServiceUnavailable(failure);
		verify(lock, never()).unlock();
		assertThat(waitCount("acquired")).isEqualTo(1);
		assertThat(waitCount("redis_failure")).isZero();
		assertThat(holdCount("redis_failure")).isEqualTo(1);
	}

	@Test
	void recordingFailureCannotChangeTheResponseOrSuppressOwnerUnlock() throws InterruptedException {
		registry.config().meterFilter(new MeterFilter() {
			@Override
			public io.micrometer.core.instrument.Meter.Id map(io.micrometer.core.instrument.Meter.Id id) {
				throw new IllegalStateException("synthetic registry failure");
			}
		});
		when(lock.tryLock(WAIT_MILLIS, LEASE_MILLIS, TimeUnit.MILLISECONDS)).thenReturn(true);
		when(lock.isHeldByCurrentThread()).thenReturn(true);
		assertThat(creationLock.execute(ROOM_ID, () -> "completed")).isEqualTo("completed");
		verify(lock).unlock();
	}

	private double waitCount(String outcome) {
		return count(registry, "reservation.creation.lock.wait", "outcome", outcome);
	}

	private double holdCount(String outcome) {
		return count(registry, "reservation.creation.lock.hold", "outcome", outcome);
	}

	private void assertLockAcquisitionFailure() {
		assertThatThrownBy(() -> creationLock.execute(ROOM_ID, () -> "not executed"))
				.isInstanceOf(BusinessException.class)
				.satisfies(exception -> assertThat(((BusinessException) exception).getErrorCode())
						.isEqualTo(RoomInventoryErrorCode.LOCK_ACQUISITION_FAILED));
	}

	private void assertLockServiceUnavailable(RedisException cause) {
		assertThatThrownBy(() -> creationLock.execute(ROOM_ID, () -> "not executed"))
				.isInstanceOf(BusinessException.class)
				.hasCause(cause)
				.satisfies(exception -> assertThat(((BusinessException) exception).getErrorCode())
						.isEqualTo(RoomInventoryErrorCode.LOCK_SERVICE_UNAVAILABLE));
	}
}
