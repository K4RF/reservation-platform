package junsik.reservation.cache;

import static junsik.reservation.support.AccommodationFixture.accommodation;
import static junsik.reservation.support.CatalogMediaFixture.image;
import static junsik.reservation.support.OperationalMeterTestConfiguration.count;
import static junsik.reservation.support.RoomFixture.room;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.awaitility.Awaitility.await;

import java.math.BigDecimal;
import java.time.Duration;
import java.util.Set;
import java.util.concurrent.TimeUnit;

import jakarta.persistence.EntityManager;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.cache.Cache;
import org.springframework.cache.CacheManager;
import org.springframework.context.annotation.Import;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import junsik.reservation.config.RedisCacheConfig;
import junsik.reservation.dto.accommodation.request.UpdateAccommodationStatusRequest;
import junsik.reservation.dto.room.request.UpdateRoomStatusRequest;
import junsik.reservation.dto.room.request.UpdateRoomRequest;
import junsik.reservation.dto.room.request.RoomMetadataRequest;
import junsik.reservation.dto.room.response.RoomResponse;
import junsik.reservation.entity.accommodation.Accommodation;
import junsik.reservation.entity.room.Room;
import junsik.reservation.enums.AccommodationStatus;
import junsik.reservation.enums.RoomStatus;
import junsik.reservation.repository.AccommodationRepository;
import junsik.reservation.repository.CatalogMediaRepository;
import junsik.reservation.repository.RoomRepository;
import junsik.reservation.service.accommodation.AccommodationService;
import junsik.reservation.service.room.RoomService;
import junsik.reservation.service.media.CatalogMediaCacheEviction;
import junsik.reservation.support.RedisIntegrationTestSupport;
import junsik.reservation.support.OperationalMeterTestConfiguration;
import tools.jackson.databind.ObjectMapper;

@SpringBootTest(properties = {
		"reservation.cache.enabled=true",
		"reservation.cache.detail-ttl=10m"
})
@Import(OperationalMeterTestConfiguration.class)
class RedisCacheInvalidationIntegrationTest extends RedisIntegrationTestSupport {

	@Autowired
	private SimpleMeterRegistry operationalRegistry;

	@Autowired
	private AccommodationService accommodationService;

	@Autowired
	private RoomService roomService;

	@Autowired
	private AccommodationRepository accommodationRepository;

	@Autowired
	private RoomRepository roomRepository;

	@Autowired
	private EntityManager entityManager;

	@Autowired
	private CacheManager cacheManager;

	@Autowired
	private StringRedisTemplate redisTemplate;

	@Autowired
	private PlatformTransactionManager transactionManager;

	@Autowired
	private CatalogMediaRepository mediaRepository;

	@Autowired
	private CatalogMediaCacheEviction mediaEviction;

	private TransactionTemplate transactionTemplate;

	@Autowired
	private ObjectMapper objectMapper;

	@BeforeEach
	void setUp() {
		transactionTemplate = new TransactionTemplate(transactionManager);
		clearCache(RedisCacheConfig.ACCOMMODATION_DETAIL_CACHE);
		clearCache(RedisCacheConfig.ROOM_DETAIL_CACHE);
	}

	@Test
	void ignoresPreMetadataKeysAndRefreshesMetadataOnlyAfterCommit() {
		CachedFixture fixture = createCachedFixture();
		String oldKey = "reservation:cache:v2:room-detail::" + fixture.roomId();
		String oldJson = redisTemplate.opsForValue().get(fixture.roomCacheKey());
		assertThat(oldJson).isNotNull().doesNotContain("\"metadata\"");
		assertThat(objectMapper.readValue(oldJson, RoomResponse.class).metadata()).isNull();
		redisTemplate.opsForValue().set(oldKey, oldJson, Duration.ofMinutes(1));
		try {
			transactionTemplate.executeWithoutResult(status -> {
				roomService.update(fixture.roomId(), metadataUpdate("새 전망"));
				assertThat(redisTemplate.opsForValue().get(fixture.roomCacheKey())).isEqualTo(oldJson);
			});
			assertKeyEventuallyAbsent(fixture.roomCacheKey());
			assertThat(redisTemplate.hasKey(oldKey)).isTrue();
			assertThat(roomService.getById(fixture.roomId()).metadata().view()).isEqualTo("새 전망");
			assertThat(redisTemplate.opsForValue().get(fixture.roomCacheKey())).contains("새 전망");

			transactionTemplate.executeWithoutResult(status -> {
				roomService.update(fixture.roomId(), metadataUpdate("롤백 전망"));
				entityManager.flush();
				status.setRollbackOnly();
			});
			assertThat(redisTemplate.opsForValue().get(fixture.roomCacheKey())).contains("새 전망");
			String persistedView = transactionTemplate.execute(status ->
					roomRepository.findById(fixture.roomId()).orElseThrow().getMetadata().getView());
			assertThat(persistedView).isEqualTo("새 전망");
		} finally {
			redisTemplate.delete(oldKey);
		}
	}

	private UpdateRoomRequest metadataUpdate(String view) {
		return new UpdateRoomRequest("Updated Room", 2, BigDecimal.TEN, Set.of(),
				new RoomMetadataRequest(null, null, null, view));
	}

	@Test
	void defersMultipleCacheEvictionsUntilTransactionCommit() {
		CachedFixture fixture = createCachedFixture();
		double attempted = evictions("attempt");
		double succeeded = evictions("success");

		transactionTemplate.executeWithoutResult(status -> {
			accommodationService.updateStatus(
					fixture.accommodationId(),
					new UpdateAccommodationStatusRequest(AccommodationStatus.INACTIVE)
			);
			roomService.updateStatus(
					fixture.roomId(),
					new UpdateRoomStatusRequest(RoomStatus.INACTIVE)
			);

			assertThat(redisTemplate.hasKey(fixture.accommodationCacheKey())).isTrue();
			assertThat(redisTemplate.hasKey(fixture.roomCacheKey())).isTrue();
			assertThat(evictions("attempt")).isEqualTo(attempted);
		});

		assertKeyEventuallyAbsent(fixture.accommodationCacheKey());
		assertKeyEventuallyAbsent(fixture.roomCacheKey());
		assertThat(evictions("attempt") - attempted).isEqualTo(2);
		await().atMost(Duration.ofSeconds(4)).untilAsserted(() -> assertThat(evictions("success") - succeeded).isEqualTo(2));
		entityManager.clear();
		assertThat(accommodationService.getById(fixture.accommodationId()).status())
				.isEqualTo(AccommodationStatus.INACTIVE);
		assertThat(roomService.getById(fixture.roomId()).status()).isEqualTo(RoomStatus.INACTIVE);
	}

	@Test
	void keepsDatabaseAndCacheValuesWhenTransactionRollsBack() {
		CachedFixture fixture = createCachedFixture();
		double attempted = evictions("attempt");

		assertThatThrownBy(() -> transactionTemplate.executeWithoutResult(status -> {
			accommodationService.updateStatus(
					fixture.accommodationId(),
					new UpdateAccommodationStatusRequest(AccommodationStatus.INACTIVE)
			);
			roomService.updateStatus(
					fixture.roomId(),
					new UpdateRoomStatusRequest(RoomStatus.INACTIVE)
			);
			throw new IllegalStateException("force rollback after cache eviction was requested");
		})).isInstanceOf(IllegalStateException.class);

		assertThat(redisTemplate.hasKey(fixture.accommodationCacheKey())).isTrue();
		assertThat(redisTemplate.hasKey(fixture.roomCacheKey())).isTrue();
		assertThat(evictions("attempt")).isEqualTo(attempted);
		entityManager.clear();
		assertThat(accommodationService.getById(fixture.accommodationId()).status())
				.isEqualTo(AccommodationStatus.ACTIVE);
		assertThat(roomService.getById(fixture.roomId()).status()).isEqualTo(RoomStatus.ACTIVE);
		assertThat(accommodationRepository.findById(fixture.accommodationId()).orElseThrow().getStatus())
				.isEqualTo(AccommodationStatus.ACTIVE);
		assertThat(roomRepository.findById(fixture.roomId()).orElseThrow().getStatus())
				.isEqualTo(RoomStatus.ACTIVE);
	}

	private double evictions(String outcome) {
		return count(operationalRegistry, "reservation.cache.eviction", "cache",
				RedisCacheConfig.ACCOMMODATION_DETAIL_CACHE, "outcome", outcome)
				+ count(operationalRegistry, "reservation.cache.eviction", "cache",
						RedisCacheConfig.ROOM_DETAIL_CACHE, "outcome", outcome);
	}

	@Test
	void mediaChangesEvictOnlyAfterCommitAndRollbackKeepsCachedSnapshot() {
		CachedFixture fixture = createCachedFixture();
		transactionTemplate.executeWithoutResult(status -> {
			mediaRepository.save(image(
					accommodationRepository.findById(fixture.accommodationId()).orElseThrow(), 0));
			mediaEviction.accommodationChanged(fixture.accommodationId());
			assertThat(redisTemplate.hasKey(fixture.accommodationCacheKey())).isTrue();
			status.setRollbackOnly();
		});
		assertThat(accommodationService.getById(fixture.accommodationId()).images()).isEmpty();
		assertThat(redisTemplate.hasKey(fixture.accommodationCacheKey())).isTrue();
		transactionTemplate.executeWithoutResult(status -> {
			mediaRepository.save(image(
					accommodationRepository.findById(fixture.accommodationId()).orElseThrow(), 0));
			mediaRepository.save(image(
					roomRepository.findById(fixture.roomId()).orElseThrow(), 0));
			mediaEviction.accommodationChanged(fixture.accommodationId());
			mediaEviction.roomChanged(fixture.roomId());
			assertThat(redisTemplate.hasKey(fixture.accommodationCacheKey())).isTrue();
		});
		assertKeyEventuallyAbsent(fixture.accommodationCacheKey());
		assertKeyEventuallyAbsent(fixture.roomCacheKey());
		assertThat(accommodationService.getById(fixture.accommodationId()).images()).hasSize(1);
		assertThat(roomService.getById(fixture.roomId()).images()).hasSize(1);
	}

	private CachedFixture createCachedFixture() {
		Accommodation accommodation = accommodationRepository.saveAndFlush(accommodation());
		Room room = roomRepository.saveAndFlush(room(accommodation));
		entityManager.clear();
		accommodationService.getById(accommodation.getId());
		roomService.getById(room.getId());
		String accommodationCacheKey = cacheKey(
				RedisCacheConfig.ACCOMMODATION_DETAIL_CACHE,
				accommodation.getId()
		);
		String roomCacheKey = cacheKey(RedisCacheConfig.ROOM_DETAIL_CACHE, room.getId());
		assertThat(redisTemplate.hasKey(accommodationCacheKey)).isTrue();
		assertThat(redisTemplate.hasKey(roomCacheKey)).isTrue();
		return new CachedFixture(
				accommodation.getId(),
				room.getId(),
				accommodationCacheKey,
				roomCacheKey
		);
	}

	private void clearCache(String cacheName) {
		Cache cache = cacheManager.getCache(cacheName);
		assertThat(cache).isNotNull();
		cache.clear();
	}

	private String cacheKey(String cacheName, Long id) {
		return RedisCacheConfig.keyPrefix(cacheName) + id;
	}

	private void assertKeyEventuallyAbsent(String key) {
		long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(2);
		while (Boolean.TRUE.equals(redisTemplate.hasKey(key)) && System.nanoTime() < deadline) {
			try {
				Thread.sleep(20L);
			} catch (InterruptedException exception) {
				Thread.currentThread().interrupt();
				throw new IllegalStateException("Interrupted while waiting for cache eviction", exception);
			}
		}
		assertThat(redisTemplate.hasKey(key)).isFalse();
	}

	private record CachedFixture(
			Long accommodationId,
			Long roomId,
			String accommodationCacheKey,
			String roomCacheKey
	) {
	}
}
