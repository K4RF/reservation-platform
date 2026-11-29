package junsik.reservation.service.reservation;

import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;

import org.redisson.api.RLock;
import org.redisson.api.RedissonClient;
import org.redisson.client.RedisException;
import org.slf4j.event.Level;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

import junsik.reservation.config.ReservationLockProperties;
import junsik.reservation.enums.RoomInventoryErrorCode;
import junsik.reservation.global.exception.BusinessException;
import junsik.reservation.global.observability.OperationalMeters.Acquire;
import junsik.reservation.global.observability.OperationalMeters.Release;
import junsik.reservation.global.observability.OperationalMeters;
import junsik.reservation.global.observability.RequestLogs;

@Component
public class RedisReservationCreationLock implements ReservationCreationLock {

	private static final String KEY_PREFIX = "reservation:lock:room:";

	private final RedissonClient redissonClient;
	private final ReservationLockProperties properties;
	private final OperationalMeters meters;

	@Autowired
	public RedisReservationCreationLock(
			RedissonClient redissonClient,
			ReservationLockProperties properties,
			OperationalMeters meters
	) {
		this.redissonClient = redissonClient;
		this.properties = properties;
		this.meters = meters;
	}

	RedisReservationCreationLock(RedissonClient redissonClient, ReservationLockProperties properties) {
		this(redissonClient, properties, new OperationalMeters(null));
	}

	@Override
	public <T> T execute(Long roomId, Supplier<T> operation) {
		try {
			return executeLocked(roomId, operation);
		} catch (InterruptedException exception) {
			Thread.currentThread().interrupt();
			throw new BusinessException(RoomInventoryErrorCode.LOCK_ACQUISITION_FAILED, exception);
		} catch (RedisException exception) {
			RequestLogs.write(Level.WARN, "reservation.lock", "redis_failure", b -> b.addKeyValue("errorCode", "INVENTORY_013"));
			throw new BusinessException(RoomInventoryErrorCode.LOCK_SERVICE_UNAVAILABLE, exception);
		}
	}

	private <T> T executeLocked(Long roomId, Supplier<T> operation) throws InterruptedException {
		boolean trace = ReservationCreationMeasurement.LOGGER.isTraceEnabled();
		boolean measure = trace || meters.enabled();
		long waitStarted = measure ? System.nanoTime() : 0;
		long waitFinished;
		Acquire acquisition = Acquire.FAILURE;
		RLock lock;
		try {
			lock = redissonClient.getLock(keyFor(roomId));
			acquisition = lock.tryLock(properties.waitTime().toMillis(), properties.leaseTime().toMillis(),
					TimeUnit.MILLISECONDS) ? Acquire.ACQUIRED : Acquire.TIMEOUT;
		} catch (InterruptedException interrupted) {
			acquisition = Acquire.INTERRUPTED;
			throw interrupted;
		} catch (RedisException unavailable) {
			acquisition = Acquire.REDIS_FAILURE;
			throw unavailable;
		} finally {
			waitFinished = measure ? System.nanoTime() : 0;
			meters.lockWait(waitStarted, waitFinished, acquisition);
			if (trace && acquisition != Acquire.ACQUIRED) {
				trace(waitFinished - waitStarted, false, 0, false, false);
			}
		}
		if (acquisition == Acquire.TIMEOUT) {
			RequestLogs.write(Level.WARN, "reservation.lock", "timeout", b -> b.addKeyValue("errorCode", "INVENTORY_012"));
			throw new BusinessException(RoomInventoryErrorCode.LOCK_ACQUISITION_FAILED);
		}
		try {
			return operation.get();
		} finally {
			Release release = Release.FAILURE;
			boolean owned = false;
			try {
				if ((owned = lock.isHeldByCurrentThread())) {
					lock.unlock();
					release = Release.RELEASED;
				} else {
					release = Release.OWNERSHIP_LOST;
				}
			} catch (IllegalMonitorStateException lost) {
				release = Release.OWNERSHIP_LOST;
				throw lost;
			} catch (RedisException unavailable) {
				release = Release.REDIS_FAILURE;
				throw unavailable;
			} finally {
				long releasedAt = measure ? System.nanoTime() : 0;
				meters.lockHold(waitFinished, releasedAt, release);
				if (trace) {
					trace(waitFinished - waitStarted, true, releasedAt - waitFinished, owned, release == Release.RELEASED);
				}
			}
		}
	}

	private void trace(long wait, boolean acquired, long hold, boolean owned, boolean released) {
		ReservationCreationMeasurement.LOGGER.trace("LOAD_CREATION_LOCK waitNs={} acquired={} holdNs={} owned={} released={}",
				wait, acquired, hold, owned, released);
	}

	String keyFor(Long roomId) {
		return KEY_PREFIX + "{" + roomId + "}";
	}
}
