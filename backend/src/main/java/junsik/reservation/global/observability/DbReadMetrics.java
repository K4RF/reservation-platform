package junsik.reservation.global.observability;

import java.util.EnumMap;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;

import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

@Component
public class DbReadMetrics {

	public static final String NAME = "reservation.db.read";
	private final Map<Operation, Timers> timers = new EnumMap<>(Operation.class);

	public DbReadMetrics(@Value("${reservation.observability.enabled:false}") boolean enabled,
			ObjectProvider<MeterRegistry> registry) {
		if (enabled) {
			registry.ifAvailable(meters -> {
				for (var operation : Operation.values()) {
					timers.put(operation, new Timers(timer(meters, operation, "success"), timer(meters, operation, "failure")));
				}
			});
		}
	}

	private Timer timer(MeterRegistry registry, Operation operation, String outcome) {
		return Timer.builder(NAME).tag("operation", operation.tag).tag("outcome", outcome).register(registry);
	}

	public <T> T measure(Operation operation, Supplier<T> query) {
		Timers selected = timers.get(operation);
		if (selected == null) return query.get();
		long start = System.nanoTime();
		boolean returned = false;
		try {
			T value = query.get();
			returned = true;
			return value;
		} finally {
			try {
				(returned ? selected.success : selected.failure).record(System.nanoTime() - start, TimeUnit.NANOSECONDS);
			} catch (RuntimeException ignored) {
				// A recording error must not replace the repository result or exception.
			}
		}
	}

	public enum Operation {
		CATALOG_SEARCH("catalog_search"),
		CATALOG_SEARCH_DATED("catalog_search_dated"),
		STAY_AVAILABILITY("stay_availability");

		private final String tag;

		Operation(String tag) {
			this.tag = tag;
		}
	}

	private record Timers(Timer success, Timer failure) {
	}
}
