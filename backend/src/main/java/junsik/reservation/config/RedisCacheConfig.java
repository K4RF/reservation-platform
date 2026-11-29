package junsik.reservation.config;

import java.util.Map;

import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.cache.CacheManager;
import org.springframework.cache.annotation.CachingConfigurer;
import org.springframework.cache.annotation.EnableCaching;
import org.springframework.cache.interceptor.CacheErrorHandler;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.data.redis.cache.BatchStrategies;
import org.springframework.data.redis.cache.RedisCache;
import org.springframework.data.redis.cache.RedisCacheConfiguration;
import org.springframework.data.redis.cache.RedisCacheManager;
import org.springframework.data.redis.cache.RedisCacheWriter;
import org.springframework.data.redis.connection.RedisConnectionFactory;
import org.springframework.data.redis.connection.ReactiveRedisConnectionFactory;
import org.springframework.data.redis.serializer.JacksonJsonRedisSerializer;
import org.springframework.data.redis.serializer.RedisSerializationContext.SerializationPair;

import junsik.reservation.dto.accommodation.response.AccommodationResponse;
import junsik.reservation.dto.room.response.RoomResponse;
import junsik.reservation.global.observability.OperationalMeters;
import tools.jackson.databind.ObjectMapper;

@EnableCaching
@Configuration
@ConditionalOnProperty(
		name = "reservation.cache.enabled",
		havingValue = "true",
		matchIfMissing = true
)
@EnableConfigurationProperties(ReservationCacheProperties.class)
public class RedisCacheConfig implements CachingConfigurer {

	public static final String ACCOMMODATION_DETAIL_CACHE = "accommodation-detail";
	public static final String ROOM_DETAIL_CACHE = "room-detail";
	private static final String MEDIA_KEY_PREFIX = "reservation:cache:v2:";
	private static final String ROOM_METADATA_KEY_PREFIX = "reservation:cache:v3:";
	private final OperationalMeters meters;

	public RedisCacheConfig(OperationalMeters meters) {
		this.meters = meters;
	}

	public static String keyPrefix(String cacheName) {
		return (ROOM_DETAIL_CACHE.equals(cacheName) ? ROOM_METADATA_KEY_PREFIX : MEDIA_KEY_PREFIX)
				+ cacheName + "::";
	}

	@Bean
	CacheManager cacheManager(
			RedisConnectionFactory connectionFactory,
			ObjectMapper objectMapper,
			ReservationCacheProperties properties
	) {
		RedisCacheConfiguration defaults = RedisCacheConfiguration.defaultCacheConfig()
				.disableCachingNullValues()
				.computePrefixWith(RedisCacheConfig::keyPrefix)
				.entryTtl(properties.detailTtl());
		Map<String, RedisCacheConfiguration> cacheConfigurations = Map.of(
				ACCOMMODATION_DETAIL_CACHE,
				withJsonValue(defaults, objectMapper, AccommodationResponse.class),
				ROOM_DETAIL_CACHE,
				withJsonValue(defaults, objectMapper, RoomResponse.class)
		);
		RedisConnectionFactory writerConnections = meters.enabled() &&
				connectionFactory instanceof ReactiveRedisConnectionFactory reactive
				? new CacheEvictionObservation(connectionFactory, reactive) : connectionFactory;
		RedisCacheWriter writer = RedisCacheWriter.lockingRedisCacheWriter(
				writerConnections,
				properties.missLockRetryInterval(),
				RedisCacheWriter.TtlFunction.just(properties.missLockTtl()),
				BatchStrategies.scan(1_000)
		);
		RedisCacheWriter cacheWriter = meters.enabled()
				? writer.withStatisticsCollector(new CacheDeletionStatistics(meters)) : writer;

		var manager = new RedisCacheManager(cacheWriter, defaults, false, cacheConfigurations) {
			@Override
			protected RedisCache createRedisCache(String name,
					RedisCacheConfiguration config) {
				return meters.enabled() ? new ObservedRedisDetailCache(name, cacheWriter, config, meters)
						: super.createRedisCache(name, config);
			}
		};
		manager.setTransactionAware(true);
		return manager;
	}

	@Override
	@Bean
	public CacheErrorHandler errorHandler() {
		return new RedisCacheFallbackErrorHandler(meters);
	}

	private <T> RedisCacheConfiguration withJsonValue(
			RedisCacheConfiguration configuration,
			ObjectMapper objectMapper,
			Class<T> valueType
	) {
		JacksonJsonRedisSerializer<T> serializer = new JacksonJsonRedisSerializer<>(
				objectMapper,
				valueType
		);
		return configuration.serializeValuesWith(SerializationPair.fromSerializer(serializer));
	}
}
