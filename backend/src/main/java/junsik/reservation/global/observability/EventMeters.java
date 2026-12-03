package junsik.reservation.global.observability;

import java.time.Duration;
import java.time.Instant;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;

import io.micrometer.core.instrument.MeterRegistry;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/** Call sites supply fixed names/outcomes only. Recording never determines delivery. */
@Component
public class EventMeters {
	private final MeterRegistry registry;

	public EventMeters(@Value("${reservation.observability.enabled:false}") boolean enabled,
			ObjectProvider<MeterRegistry> provider) {
		registry = enabled ? provider.getIfAvailable() : null;
		// Keep idle retries/recoveries distinguishable from a missing export.
		for (String outcome : new String[]{"attempt", "recovered", "failure"}) count("consumer.dlt", outcome, 0);
		count("consumer.retry", "scheduled", 0);
		for (String reason : new String[]{"invalid_contract", "ack_timeout", "interrupted", "send_error"}) {
			count("outbox.head.failure", reason, 0);
		}
	}

	private void record(Consumer<MeterRegistry> operation) {
		if (registry == null) return;
		try { operation.accept(registry); }
		catch (RuntimeException ignored) { /* preserve the original result/interrupt */ }
	}

	public void count(String name, String outcome, int amount) {
		record(r -> r.counter("reservation." + name, "outcome", outcome).increment(amount));
	}

	public void elapsed(String name, String outcome, long start) {
		record(r -> r.timer("reservation." + name, "outcome", outcome)
				.record(System.nanoTime() - start, TimeUnit.NANOSECONDS));
	}

	public void age(String name, Instant from, Instant to) {
		record(r -> r.timer("reservation." + name).record(from.isAfter(to) ? Duration.ZERO : Duration.between(from, to)));
	}

	public void batchSize(int size) {
		record(r -> r.summary("reservation.outbox.batch.rows").record(size));
	}
}
