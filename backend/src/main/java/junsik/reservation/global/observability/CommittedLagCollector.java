package junsik.reservation.global.observability;

import java.time.Clock;
import java.time.Duration;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.stream.IntStream;

import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import jakarta.annotation.PostConstruct;
import jakarta.annotation.PreDestroy;
import org.apache.kafka.clients.admin.*;
import org.apache.kafka.common.TopicPartition;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.kafka.core.KafkaAdmin;
import org.springframework.stereotype.Component;

/** A scrape never performs broker I/O. Do not enumerate groups, topics or historical offsets. */
@Component
@ConditionalOnProperty(name = {"reservation.observability.enabled", "reservation.kafka.enabled"}, havingValue = "true")
class CommittedLagCollector {
	private final Admin admin;
	private final List<TopicPartition> partitions;
	private final String group;
	private final Clock clock;
	private final java.util.concurrent.ScheduledExecutorService worker =
			Executors.newSingleThreadScheduledExecutor(r -> new Thread(r, "reservation-committed-lag"));
	private record Snapshot(Map<TopicPartition, Long> lag, double lastSuccess) {}
	private volatile Snapshot snapshot = new Snapshot(Map.of(), Double.NaN);

	@org.springframework.beans.factory.annotation.Autowired
	CommittedLagCollector(KafkaAdmin config, MeterRegistry registry, Clock clock,
			@Value("${reservation.kafka.reservation-topic}") String topic, @Value("${spring.kafka.consumer.group-id}") String group,
			@Value("${reservation.kafka.partitions}") int count) {
		this(observer(config), registry, clock, topic, group, count);
	}

	private static Admin observer(KafkaAdmin config) {
		var settings = new HashMap<>(config.getConfigurationProperties());
		settings.put(AdminClientConfig.DEFAULT_API_TIMEOUT_MS_CONFIG, 2000);
		settings.put(AdminClientConfig.REQUEST_TIMEOUT_MS_CONFIG, 1500);
		settings.put(AdminClientConfig.CLIENT_ID_CONFIG, "reservation-lag-observer");
		return Admin.create(settings);
	}

	CommittedLagCollector(Admin admin, MeterRegistry registry, Clock clock, String topic, String group, int count) {
		this.admin = admin;
		this.clock = clock;
		this.group = group;
		// Do not silently report a partial total for an unsupported topology.
		partitions = count > 16 ? List.of() : IntStream.range(0, count).mapToObj(i -> new TopicPartition(topic, i)).toList();
		for (var partition : partitions) {
			Gauge.builder("reservation.consumer.committed.lag", this, c -> c.lag(partition))
					.tag("partition", Integer.toString(partition.partition())).register(registry);
		}
		Gauge.builder("reservation.consumer.lag.last.success.timestamp.seconds", this, c -> c.snapshot.lastSuccess)
				.register(registry);
	}

	@PostConstruct void start() { worker.scheduleWithFixedDelay(this::refresh, 0, 15, TimeUnit.SECONDS); }

	private double lag(TopicPartition partition) {
		var data = snapshot;
		double age = clock.instant().getEpochSecond() - data.lastSuccess;
		Long lag = data.lag.get(partition);
		return lag == null || age < 0 || age > 35 ? Double.NaN : lag;
	}

	void refresh() {
		if (partitions.isEmpty()) return;
		try {
			var spec = new ListConsumerGroupOffsetsSpec().topicPartitions(partitions);
			var committed = admin.listConsumerGroupOffsets(Map.of(group, spec))
					.partitionsToOffsetAndMetadata(group).get(2, TimeUnit.SECONDS);
			Map<TopicPartition, OffsetSpec> request = new HashMap<>();
			partitions.forEach(p -> request.put(p, OffsetSpec.latest()));
			var ends = admin.listOffsets(request).all().get(2, TimeUnit.SECONDS);
			Map<TopicPartition, Long> lag = new HashMap<>();
			for (var p : partitions) {
				var offset = committed.get(p);
				if (offset != null && ends.get(p) != null && ends.get(p).offset() >= offset.offset())
					lag.put(p, ends.get(p).offset() - offset.offset());
			}
			snapshot = new Snapshot(Map.copyOf(lag), clock.instant().getEpochSecond());
		} catch (Exception unavailable) {
			if (unavailable instanceof InterruptedException) Thread.currentThread().interrupt();
			snapshot = new Snapshot(Map.of(), snapshot.lastSuccess);
		}
	}

	@PreDestroy void close() {
		worker.shutdownNow();
		admin.close(Duration.ofSeconds(2));
	}
}
