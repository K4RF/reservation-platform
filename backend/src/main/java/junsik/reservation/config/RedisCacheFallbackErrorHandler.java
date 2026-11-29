package junsik.reservation.config;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.cache.Cache;
import org.springframework.cache.interceptor.CacheErrorHandler;

import junsik.reservation.global.observability.OperationalMeters;
import junsik.reservation.global.observability.OperationalMeters.CacheOperation;

public class RedisCacheFallbackErrorHandler implements CacheErrorHandler {

	private static final Logger log = LoggerFactory.getLogger(RedisCacheFallbackErrorHandler.class);
	private final OperationalMeters meters;

	RedisCacheFallbackErrorHandler(OperationalMeters meters) {
		this.meters = meters;
	}

	@Override
	public void handleCacheGetError(RuntimeException exception, Cache cache, Object key) {
		record(CacheOperation.GET, cache, exception);
	}

	@Override
	public void handleCachePutError(RuntimeException exception, Cache cache, Object key, Object value) {
		record(CacheOperation.PUT, cache, exception);
	}

	@Override
	public void handleCacheEvictError(RuntimeException exception, Cache cache, Object key) {
		if (!meters.enabled()) logFailure("evict", cache.getName(), exception);
	}

	@Override
	public void handleCacheClearError(RuntimeException exception, Cache cache) {
		record(CacheOperation.CLEAR, cache, exception);
	}

	private void record(CacheOperation operation, Cache cache, RuntimeException exception) {
		meters.cacheError(cache.getName(), operation);
		logFailure(operation.name(), cache.getName(), exception);
	}

	static void logFailure(String operation, String cache, Throwable exception) {
		log.warn(
				"Redis cache operation failed. operation={}, cache={}, causeType={}",
				operation,
				cache,
				exception.getClass().getSimpleName()
		);
	}
}
