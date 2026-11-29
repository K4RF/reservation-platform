package junsik.reservation.config;

import java.util.concurrent.Callable;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;

import org.springframework.data.redis.cache.RedisCache;
import org.springframework.data.redis.cache.RedisCacheConfiguration;
import org.springframework.data.redis.cache.RedisCacheWriter;

import junsik.reservation.global.observability.OperationalMeters;
import junsik.reservation.global.observability.OperationalMeters.CacheOperation;
import junsik.reservation.global.observability.OperationalMeters.Eviction;
import junsik.reservation.global.observability.OperationalMeters.LoadSource;
import junsik.reservation.global.observability.OperationalMeters.Lookup;

final class ObservedRedisDetailCache extends RedisCache {

	private final OperationalMeters meters;

	ObservedRedisDetailCache(String name, RedisCacheWriter writer, RedisCacheConfiguration config,
			OperationalMeters meters) {
		super(name, writer, config);
		this.meters = meters;
	}

	@Override
	public <T> T get(Object key, Callable<T> loader) {
		// Let the real locking writer perform its double-check and coalescing.
		boolean[] loaded = {false};
		try {
			T result = super.get(key, () -> {
				loaded[0] = true;
				return meters.load(getName(), LoadSource.MISS, loader);
			});
			meters.lookup(getName(), loaded[0] ? Lookup.MISS : Lookup.HIT);
			return result;
		} catch (ValueRetrievalException loaderFailure) {
			meters.lookup(getName(), Lookup.MISS);
			throw loaderFailure;
		} catch (RuntimeException cacheFailure) {
			meters.lookup(getName(), Lookup.ERROR);
			// A failure after the loader entered may be serialization, inline SET, or cache-lock release.
			CacheOperation operation = loaded[0] ? CacheOperation.FILL : CacheOperation.GET;
			meters.cacheError(getName(), operation);
			RedisCacheFallbackErrorHandler.logFailure(operation.name(), getName(), cacheFailure);
			try {
				// Same behavior as AbstractCacheInvoker's existing synchronous error-handler fallback.
				return meters.load(getName(), LoadSource.FALLBACK, loader);
			} catch (Exception fallbackFailure) {
				throw new ValueRetrievalException(key, loader, cacheFailure);
			}
		}
	}

	@Override
	public void evict(Object key) {
		meters.eviction(getName(), Eviction.ATTEMPT);
		Consumer<Throwable> failure = evictionFailure();
		try {
			CacheEvictionObservation.observe(() -> super.evict(key), failure);
		} catch (RuntimeException error) {
			failure.accept(error);
			throw error;
		}
	}

	@Override
	public boolean evictIfPresent(Object key) {
		meters.eviction(getName(), Eviction.ATTEMPT);
		try {
			return super.evictIfPresent(key);
		} catch (RuntimeException error) {
			evictionFailure().accept(error);
			throw error;
		}
	}

	private Consumer<Throwable> evictionFailure() {
		AtomicBoolean reported = new AtomicBoolean();
		return failure -> {
			if (reported.compareAndSet(false, true)) {
				meters.eviction(getName(), Eviction.FAILURE);
				meters.cacheError(getName(), CacheOperation.EVICT);
				RedisCacheFallbackErrorHandler.logFailure("evict", getName(), failure);
			}
		};
	}
}
