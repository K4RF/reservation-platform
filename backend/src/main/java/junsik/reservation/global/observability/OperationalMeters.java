package junsik.reservation.global.observability;

import java.time.Duration;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.TimeUnit;

import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.SmartInitializingSingleton;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

@Component
public final class OperationalMeters implements SmartInitializingSingleton {

	public static final String CACHE = "reservation.cache.";
	public static final String CREATION = "reservation.creation.";
	private static final Duration[] WAIT = millis(5, 25, 100, 250, 500, 1_000, 2_000, 3_000);
	private static final Duration[] HOLD = millis(10, 50, 100, 250, 500, 1_000, 3_000, 30_000);
	private static final Set<String> DETAIL_CACHES = Set.of("accommodation-detail", "room-detail");

	private final boolean enabled;
	private final boolean cacheEnabled;
	private final ObjectProvider<MeterRegistry> provider;
	private volatile MeterRegistry registry;

	@Autowired
	public OperationalMeters(@Value("${reservation.observability.enabled:false}") boolean enabled,
			@Value("${reservation.cache.enabled:true}") boolean cacheEnabled,
			ObjectProvider<MeterRegistry> registry) {
		this.enabled = enabled;
		this.cacheEnabled = cacheEnabled;
		this.provider = registry;
	}

	public OperationalMeters(MeterRegistry registry) {
		this.registry = registry;
		this.enabled = registry != null;
		this.cacheEnabled = false;
		this.provider = null;
	}

	public boolean enabled() {
		return enabled;
	}

	@Override
	public void afterSingletonsInstantiated() {
		// CachingConfigurer is instantiated during post-processor setup; do not resolve the registry there.
		if (enabled && provider != null) {
			registry = provider.getIfAvailable();
			if (registry != null) registerAlertBaselines(registry);
		}
	}

	private void registerAlertBaselines(MeterRegistry meters) {
		// PromQL increase cannot see an initial burst if its first scrape already has a positive count.
		// Register only the bounded alert inputs; no fake samples or Redis calls.
		try {
			if (cacheEnabled) {
				for (String cache : DETAIL_CACHES) {
					for (CacheOperation operation : CacheOperation.values()) {
						meters.counter(CACHE + "errors", "cache", cache, "operation", tag(operation));
					}
				}
			}
			lockWaitTimer(meters, Acquire.REDIS_FAILURE);
			lockHoldTimer(meters, Release.REDIS_FAILURE);
		} catch (RuntimeException unavailable) {
			// An unavailable meter must not block startup.
		}
	}

	private Timer lockWaitTimer(MeterRegistry meters, Acquire outcome) {
		return registerTimer(meters, CREATION + "lock.wait", WAIT, "outcome", tag(outcome));
	}

	private Timer lockHoldTimer(MeterRegistry meters, Release outcome) {
		return registerTimer(meters, CREATION + "lock.hold", HOLD, "outcome", tag(outcome));
	}

	public void lookup(String cache, Lookup outcome) {
		if (!DETAIL_CACHES.contains(cache)) return;
		count(CACHE + "lookup", "cache", cache, "outcome", tag(outcome));
	}

	public <T> T load(String cache, LoadSource source, Callable<T> loader) throws Exception {
		if (registry == null || !DETAIL_CACHES.contains(cache)) return loader.call();
		long started = System.nanoTime();
		boolean returned = false;
		try {
			T result = loader.call();
			returned = true;
			return result;
		} finally {
			timer(CACHE + "load", System.nanoTime() - started, null, "cache", cache, "source", tag(source),
					"outcome", returned ? "success" : "failure");
		}
	}

	public void cacheError(String cache, CacheOperation operation) {
		if (!DETAIL_CACHES.contains(cache)) return;
		count(CACHE + "errors", "cache", cache, "operation", tag(operation));
	}

	public void eviction(String cache, Eviction outcome) {
		if (!DETAIL_CACHES.contains(cache)) return;
		count(CACHE + "eviction", "cache", cache, "outcome", tag(outcome));
	}

	public void lockWait(long started, long finished, Acquire outcome) {
		if (registry == null) return;
		timer(CREATION + "lock.wait", finished - started, WAIT, "outcome", tag(outcome));
	}

	public void lockHold(long started, long finished, Release outcome) {
		if (registry == null) return;
		timer(CREATION + "lock.hold", finished - started, HOLD, "outcome", tag(outcome));
	}

	public void transaction(long elapsed, Attempt outcome) {
		if (registry == null) return;
		timer(CREATION + "transaction", elapsed, null, "outcome", tag(outcome));
	}

	public void retry(Retry outcome) {
		if (registry == null) return;
		count(CREATION + "retry", "outcome", tag(outcome));
	}

	public void creation(Creation outcome) {
		count(CREATION + "result", "outcome", tag(outcome));
	}

	public void committed() {
		count(CREATION + "commit");
	}

	private void count(String meter, String... tags) {
		if (registry == null) return;
		try {
			registry.counter(meter, tags).increment();
		} catch (RuntimeException unavailable) {
			// Registry failures must not change the original result, exception or interrupt.
		}
	}

	private void timer(String meter, long elapsed, Duration[] buckets, String... tags) {
		if (registry == null) return;
		try {
			registerTimer(registry, meter, buckets, tags).record(elapsed, TimeUnit.NANOSECONDS);
		} catch (RuntimeException unavailable) {
			// There are no network calls or retries in metric recording.
		}
	}

	private Timer registerTimer(MeterRegistry meters, String meter, Duration[] buckets, String... tags) {
		var timer = Timer.builder(meter).tags(tags);
		if (buckets != null) timer.serviceLevelObjectives(buckets);
		return timer.register(meters);
	}

	private static Duration[] millis(long... bounds) {
		return java.util.Arrays.stream(bounds).mapToObj(Duration::ofMillis).toArray(Duration[]::new);
	}

	private static String tag(Enum<?> value) {
		return value.name().toLowerCase(Locale.ROOT);
	}

	public enum Lookup { HIT, MISS, ERROR }
	public enum LoadSource { MISS, FALLBACK }
	public enum CacheOperation { GET, FILL, PUT, EVICT, CLEAR }
	public enum Eviction { ATTEMPT, SUCCESS, FAILURE }
	public enum Acquire { ACQUIRED, TIMEOUT, INTERRUPTED, REDIS_FAILURE, FAILURE }
	public enum Release { RELEASED, OWNERSHIP_LOST, REDIS_FAILURE, FAILURE }
	public enum Attempt { RETURNED, CONFLICT, REJECTED, FAILURE }
	public enum Retry { STARTED, EXHAUSTED }
	public enum Creation { COMMITTED, REJECTED, SYSTEM_FAILURE, COMMITTED_WITH_RELEASE_ERROR, PENDING_TRANSACTION }
}
