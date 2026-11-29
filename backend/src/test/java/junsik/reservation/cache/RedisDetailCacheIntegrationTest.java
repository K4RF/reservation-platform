package junsik.reservation.cache;

import static junsik.reservation.support.AccommodationFixture.accommodation;
import static junsik.reservation.support.CatalogMediaFixture.image;
import static junsik.reservation.support.OperationalMeterTestConfiguration.count;
import static junsik.reservation.support.RoomFixture.room;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;

import java.math.BigDecimal;
import java.time.LocalTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import jakarta.persistence.EntityManager;
import jakarta.persistence.EntityManagerFactory;

import org.hibernate.SessionFactory;
import org.hibernate.stat.Statistics;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.cache.Cache;
import org.springframework.cache.CacheManager;
import org.springframework.context.annotation.Import;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import junsik.reservation.config.RedisCacheConfig;
import junsik.reservation.dto.accommodation.request.AccommodationSearchRequest;
import junsik.reservation.dto.accommodation.request.UpdateAccommodationRequest;
import junsik.reservation.dto.accommodation.request.UpdateAccommodationStatusRequest;
import junsik.reservation.dto.accommodation.response.AccommodationResponse;
import junsik.reservation.dto.room.request.UpdateRoomRequest;
import junsik.reservation.dto.room.request.UpdateRoomStatusRequest;
import junsik.reservation.dto.room.response.RoomResponse;
import junsik.reservation.entity.accommodation.Accommodation;
import junsik.reservation.entity.room.Room;
import junsik.reservation.enums.AccommodationAmenity;
import junsik.reservation.enums.AccommodationStatus;
import junsik.reservation.enums.RoomAmenity;
import junsik.reservation.enums.RoomStatus;
import junsik.reservation.repository.AccommodationRepository;
import junsik.reservation.repository.CatalogMediaRepository;
import junsik.reservation.repository.RoomRepository;
import junsik.reservation.service.accommodation.AccommodationService;
import junsik.reservation.service.room.RoomService;
import junsik.reservation.support.RedisIntegrationTestSupport;
import junsik.reservation.support.OperationalMeterTestConfiguration;

@SpringBootTest(properties = {
		"reservation.cache.enabled=true",
		"reservation.cache.detail-ttl=10m",
		"spring.jpa.properties.hibernate.generate_statistics=true"
})
@Import(OperationalMeterTestConfiguration.class)
class RedisDetailCacheIntegrationTest extends RedisIntegrationTestSupport {

	@Autowired
	private SimpleMeterRegistry operationalRegistry;

	@Autowired
	private AccommodationService accommodationService;

	@Autowired
	private RoomService roomService;

	@MockitoSpyBean
	private AccommodationRepository accommodationRepository;

	@Autowired
	private CatalogMediaRepository mediaRepository;

	@Autowired
	private RoomRepository roomRepository;

	@Autowired
	private EntityManager entityManager;

	@Autowired
	private EntityManagerFactory entityManagerFactory;

	@Autowired
	private CacheManager cacheManager;

	@Autowired
	private StringRedisTemplate redisTemplate;

	private Statistics statistics;

	@BeforeEach
	void setUp() {
		statistics = entityManagerFactory.unwrap(SessionFactory.class).getStatistics();
		statistics.setStatisticsEnabled(true);
		clearCache(RedisCacheConfig.ACCOMMODATION_DETAIL_CACHE);
		clearCache(RedisCacheConfig.ROOM_DETAIL_CACHE);
	}

	@Test
	void returnsAccommodationAndRoomFromRedisWithoutAnotherDatabaseQuery() {
		Accommodation accommodation = accommodationRepository.saveAndFlush(accommodation());
		Room room = roomRepository.saveAndFlush(room(accommodation));
		mediaRepository.saveAllAndFlush(List.of(
				image(accommodation, 0), image(room, 0)));
		redisTemplate.opsForValue().set("reservation:cache:accommodation-detail::" + accommodation.getId(),
				"{}", java.time.Duration.ofMinutes(1));
		entityManager.clear();

		AccommodationResponse firstAccommodation = accommodationService.getById(accommodation.getId());
		RoomResponse firstRoom = roomService.getById(room.getId());
		assertThat(firstAccommodation.images()).hasSize(1);
		assertThat(firstRoom.images()).hasSize(1);
		assertThat(statistics.getPrepareStatementCount()).isPositive();
		assertThat(redisTemplate.hasKey(cacheKey(
				RedisCacheConfig.ACCOMMODATION_DETAIL_CACHE,
				accommodation.getId()
		))).isTrue();
		assertThat(redisTemplate.hasKey(cacheKey(
				RedisCacheConfig.ROOM_DETAIL_CACHE,
				room.getId()
		))).isTrue();

		entityManager.clear();
		statistics.clear();
		AccommodationResponse cachedAccommodation = accommodationService.getById(accommodation.getId());
		RoomResponse cachedRoom = roomService.getById(room.getId());

		assertThat(cachedAccommodation).isEqualTo(firstAccommodation);
		assertThat(cachedRoom).isEqualTo(firstRoom);
		assertThat(statistics.getPrepareStatementCount()).isZero();
	}

	@Test
	void searchBypassesWarmDetailMediaSnapshot() {
		Accommodation owner = accommodationRepository.saveAndFlush(accommodation());
		assertThat(accommodationService.getById(owner.getId()).images()).isEmpty();
		var image = mediaRepository.saveAndFlush(image(owner, 0));
		var request = new AccommodationSearchRequest(
				owner.getName(), null, null, null, null, null, null, null, null, null,
				null, null, null, null, 0, 100, null, null);
		assertThat(accommodationService.getAll(request).content()).filteredOn(item -> item.accommodationId().equals(owner.getId()))
				.singleElement().satisfies(item -> assertThat(item.representativeImage().mediaId()).isEqualTo(image.getId()));
		// This deliberate repository-level fixture mutation does not invoke #273's eviction hook.
		assertThat(accommodationService.getById(owner.getId()).images()).isEmpty();
	}

	@Test
	void coalescesConcurrentMissesForTheSameAccommodation() throws Exception {
		Accommodation accommodation = accommodationRepository.saveAndFlush(accommodation());
		entityManager.clear();
		statistics.clear();
		clearInvocations(accommodationRepository);
		String detail = RedisCacheConfig.ACCOMMODATION_DETAIL_CACHE;
		double hits = count(operationalRegistry, "reservation.cache.lookup", "cache", detail, "outcome", "hit");
		double misses = count(operationalRegistry, "reservation.cache.lookup", "cache", detail, "outcome", "miss");
		double loads = count(operationalRegistry, "reservation.cache.load", "cache", detail, "source", "miss", "outcome", "success");
		int requestCount = 20;
		CountDownLatch ready = new CountDownLatch(requestCount);
		CountDownLatch start = new CountDownLatch(1);

		try (ExecutorService executor = Executors.newFixedThreadPool(requestCount)) {
			List<Future<AccommodationResponse>> futures = new ArrayList<>();
			for (int index = 0; index < requestCount; index++) {
				futures.add(executor.submit(() -> {
					ready.countDown();
					start.await();
					return accommodationService.getById(accommodation.getId());
				}));
			}
			assertThat(ready.await(5, TimeUnit.SECONDS)).isTrue();
			start.countDown();

			for (Future<AccommodationResponse> future : futures) {
				assertThat(future.get(5, TimeUnit.SECONDS).accommodationId())
						.isEqualTo(accommodation.getId());
			}
		}

		verify(accommodationRepository, times(1)).findById(accommodation.getId());
		assertThat(count(operationalRegistry, "reservation.cache.lookup", "cache", detail, "outcome", "hit") - hits)
				.isEqualTo(requestCount - 1);
		assertThat(count(operationalRegistry, "reservation.cache.lookup", "cache", detail, "outcome", "miss") - misses)
				.isEqualTo(1);
		assertThat(count(operationalRegistry, "reservation.cache.load", "cache", detail, "source", "miss", "outcome", "success") - loads)
				.isEqualTo(1);
		assertThat(statistics.getPrepareStatementCount()).isPositive();
		assertThat(redisTemplate.hasKey(cacheKey(
				RedisCacheConfig.ACCOMMODATION_DETAIL_CACHE,
				accommodation.getId()
		))).isTrue();
	}

	@Test
	void reloadsAccommodationFromDatabaseAfterTtlExpires() throws InterruptedException {
		String detail = RedisCacheConfig.ACCOMMODATION_DETAIL_CACHE;
		double misses = count(operationalRegistry, "reservation.cache.lookup", "cache", detail, "outcome", "miss");
		Accommodation accommodation = accommodationRepository.saveAndFlush(accommodation());
		entityManager.clear();
		accommodationService.getById(accommodation.getId());
		String key = cacheKey(RedisCacheConfig.ACCOMMODATION_DETAIL_CACHE, accommodation.getId());
		Long initialTtl = redisTemplate.getExpire(key, TimeUnit.MILLISECONDS);
		assertThat(initialTtl).isPositive().isLessThanOrEqualTo(600_000L);
		assertThat(redisTemplate.expire(key, 100L, TimeUnit.MILLISECONDS)).isTrue();

		Thread.sleep(250L);
		assertThat(redisTemplate.hasKey(key)).isFalse();

		entityManager.clear();
		statistics.clear();
		accommodationService.getById(accommodation.getId());

		assertThat(statistics.getPrepareStatementCount()).isPositive();
		assertThat(count(operationalRegistry, "reservation.cache.lookup", "cache", detail, "outcome", "miss") - misses)
				.isEqualTo(2);
	}

	@Test
	void evictsDetailCachesAfterInformationUpdates() {
		Accommodation accommodation = accommodationRepository.saveAndFlush(accommodation());
		Room room = roomRepository.saveAndFlush(room(accommodation));
		entityManager.clear();
		accommodationService.getById(accommodation.getId());
		roomService.getById(room.getId());
		String accommodationKey = cacheKey(
				RedisCacheConfig.ACCOMMODATION_DETAIL_CACHE,
				accommodation.getId()
		);
		String roomKey = cacheKey(RedisCacheConfig.ROOM_DETAIL_CACHE, room.getId());

		accommodationService.update(
				accommodation.getId(),
				new UpdateAccommodationRequest(
						"Updated Accommodation",
						"Updated description",
						"대한민국",
						"서울특별시",
						"강남구",
						"Updated address",
						Set.of(AccommodationAmenity.PARKING),
						LocalTime.of(15, 0),
						LocalTime.of(11, 0),
						"Asia/Seoul"
				)
		);
		roomService.update(
				room.getId(),
				new UpdateRoomRequest(
						"Updated Room",
						4,
						new BigDecimal("150000.00"),
						Set.of(RoomAmenity.WIFI), null
				)
		);

		assertKeyEventuallyAbsent(accommodationKey);
		assertKeyEventuallyAbsent(roomKey);
		entityManager.clear();
		assertThat(accommodationService.getById(accommodation.getId()).name())
				.isEqualTo("Updated Accommodation");
		assertThat(roomService.getById(room.getId()).name()).isEqualTo("Updated Room");
	}

	@Test
	void evictsDetailCachesAfterStatusChanges() {
		Accommodation accommodation = accommodationRepository.saveAndFlush(accommodation());
		Room room = roomRepository.saveAndFlush(room(accommodation));
		entityManager.clear();
		accommodationService.getById(accommodation.getId());
		roomService.getById(room.getId());
		String accommodationKey = cacheKey(
				RedisCacheConfig.ACCOMMODATION_DETAIL_CACHE,
				accommodation.getId()
		);
		String roomKey = cacheKey(RedisCacheConfig.ROOM_DETAIL_CACHE, room.getId());

		accommodationService.updateStatus(
				accommodation.getId(),
				new UpdateAccommodationStatusRequest(AccommodationStatus.INACTIVE)
		);
		roomService.updateStatus(room.getId(), new UpdateRoomStatusRequest(RoomStatus.INACTIVE));

		assertKeyEventuallyAbsent(accommodationKey);
		assertKeyEventuallyAbsent(roomKey);
		entityManager.clear();
		assertThat(accommodationService.getById(accommodation.getId()).status())
				.isEqualTo(AccommodationStatus.INACTIVE);
		assertThat(roomService.getById(room.getId()).status()).isEqualTo(RoomStatus.INACTIVE);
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
}
