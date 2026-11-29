package junsik.reservation.config;

import org.springframework.data.redis.cache.CacheStatistics;
import org.springframework.data.redis.cache.CacheStatisticsCollector;

import junsik.reservation.global.observability.OperationalMeters;
import junsik.reservation.global.observability.OperationalMeters.Eviction;

record CacheDeletionStatistics(OperationalMeters meters) implements CacheStatisticsCollector {

	// DefaultRedisCacheWriter calls incDeletes only after its eviction has completed.
	@Override
	public void incDeletes(String name) { meters.eviction(name, Eviction.SUCCESS); }

	@Override
	public CacheStatistics getCacheStatistics(String name) {
		return CacheStatisticsCollector.none().getCacheStatistics(name);
	}

	@Override
	public void incPuts(String name) { }
	@Override
	public void incGets(String name) { }
	@Override
	public void incHits(String name) { }
	@Override
	public void incMisses(String name) { }
	@Override
	public void incDeletesBy(String name, int count) { }
	@Override
	public void incLockTime(String name, long nanos) { }
	@Override
	public void reset(String name) { }
}
