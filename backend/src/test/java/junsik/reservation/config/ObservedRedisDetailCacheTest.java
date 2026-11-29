package junsik.reservation.config;

import static junsik.reservation.support.OperationalMeterTestConfiguration.count;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import java.nio.ByteBuffer;
import java.time.Duration;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Supplier;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.cache.Cache;
import org.springframework.data.redis.RedisConnectionFailureException;
import org.springframework.data.redis.cache.BatchStrategies;
import org.springframework.data.redis.cache.RedisCacheConfiguration;
import org.springframework.data.redis.cache.RedisCacheWriter;
import org.springframework.data.redis.connection.ReactiveKeyCommands;
import org.springframework.data.redis.connection.ReactiveRedisConnection;
import org.springframework.data.redis.connection.ReactiveRedisConnectionFactory;
import org.springframework.data.redis.connection.ReactiveStringCommands;
import org.springframework.data.redis.connection.RedisConnectionFactory;

import junsik.reservation.global.observability.OperationalMeters;
import reactor.core.publisher.Mono;
import reactor.core.publisher.Sinks;

class ObservedRedisDetailCacheTest {

	private static final String CACHE = "accommodation-detail";
	private final SimpleMeterRegistry registry = new SimpleMeterRegistry();
	private final OperationalMeters meters = new OperationalMeters(registry);
	private final RedisCacheConfiguration config = RedisCacheConfiguration.defaultCacheConfig();

	@AfterEach
	void closeRegistry() {
		registry.close();
	}

	@Test
	void waitsForAnActualAsyncAcknowledgementAndExplainsAFailedRedisCommand() {
		var pending = Sinks.<Long>one();
		var next = Sinks.<Long>one();
		var connection = mock(ReactiveRedisConnection.class);
		var strings = mock(ReactiveStringCommands.class);
		var keys = mock(ReactiveKeyCommands.class);
		var reactive = mock(ReactiveRedisConnectionFactory.class);
		when(reactive.getReactiveConnection()).thenReturn(connection);
		when(connection.stringCommands()).thenReturn(strings);
		when(connection.keyCommands()).thenReturn(keys);
		when(connection.closeLater()).thenReturn(Mono.empty());
		when(strings.set(any(ByteBuffer.class), any(ByteBuffer.class), any(), any())).thenReturn(Mono.just(true));
		when(keys.unlink(any(ByteBuffer.class))).thenReturn(pending.asMono(), next.asMono());
		when(keys.del(any(ByteBuffer.class))).thenReturn(Mono.just(1L));
		var factory = new CacheEvictionObservation(mock(RedisConnectionFactory.class), reactive);
		var writer = RedisCacheWriter.lockingRedisCacheWriter(factory, Duration.ofMillis(10),
				RedisCacheWriter.TtlFunction.just(Duration.ofSeconds(2)), BatchStrategies.scan(50))
				.withStatisticsCollector(new CacheDeletionStatistics(meters));
		var cache = new ObservedRedisDetailCache(CACHE, writer, config, meters);

		cache.evict(361L);
		assertThat(evictions("attempt")).isEqualTo(1);
		assertThat(evictions("success")).isZero();
		assertThat(evictions("failure")).isZero();
		assertThat(pending.tryEmitError(new RedisConnectionFailureException("synthetic")).isSuccess()).isTrue();
		assertThat(evictions("failure")).isEqualTo(1);
		assertThat(evictions("success")).isZero();

		cache.evict(362L);
		assertThat(evictions("attempt")).isEqualTo(2);
		assertThat(next.tryEmitValue(0L).isSuccess()).isTrue();
		assertThat(evictions("success")).isEqualTo(1);
		assertThat(evictions("failure")).isEqualTo(1);
	}

	@Test
	void aLateFillFailurePreservesReadThroughFallbackAndIsNotACacheMissOutcome() {
		var writer = mock(RedisCacheWriter.class);
		var cache = new ObservedRedisDetailCache(CACHE, writer, config, meters);
		var loadCount = new AtomicInteger();
		RedisConnectionFailureException failure = new RedisConnectionFailureException("synthetic");
		when(writer.get(eq(CACHE), any(), any(), any(Duration.class), anyBoolean())).thenAnswer(call -> {
			call.<Supplier<byte[]>>getArgument(2).get();
			throw failure;
		});
		assertThat(cache.get(361L, loadCount::incrementAndGet)).isEqualTo(2);
		assertThat(count(registry, "reservation.cache.lookup", "cache", CACHE, "outcome", "error")).isEqualTo(1);
		assertThat(count(registry, "reservation.cache.lookup", "cache", CACHE, "outcome", "miss")).isZero();
		assertThat(count(registry, "reservation.cache.errors", "cache", CACHE, "operation", "fill")).isEqualTo(1);
		assertThat(count(registry, "reservation.cache.load", "cache", CACHE, "source", "miss", "outcome", "success")).isEqualTo(1);
		assertThat(count(registry, "reservation.cache.load", "cache", CACHE, "source", "fallback", "outcome", "success")).isEqualTo(1);

		assertThatThrownBy(() -> cache.get(362L, () -> { throw new IllegalStateException("loader failed"); }))
				.isInstanceOf(Cache.ValueRetrievalException.class).hasCauseInstanceOf(IllegalStateException.class);
		assertThat(count(registry, "reservation.cache.load", "cache", CACHE, "source", "fallback", "outcome", "success")).isEqualTo(1);
	}

	private double evictions(String outcome) {
		return count(registry, "reservation.cache.eviction", "cache", CACHE, "outcome", outcome);
	}
}
