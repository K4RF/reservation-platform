package junsik.reservation.global.observability;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyMap;
import static org.mockito.Mockito.*;

import java.time.Clock;
import java.time.Instant;
import java.util.Map;
import java.util.Optional;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.apache.kafka.clients.admin.*;
import org.apache.kafka.clients.consumer.OffsetAndMetadata;
import org.apache.kafka.common.KafkaFuture;
import org.apache.kafka.common.TopicPartition;
import org.junit.jupiter.api.Test;

class CommittedLagCollectorTest {
	@Test
	void scrapeUsesOnlyTheLastBoundedSnapshotAndNeverConvertsMissingOffsetsOrFailuresToZero() {
		var registry = new SimpleMeterRegistry();
		var admin = mock(Admin.class);
		var clock = mock(Clock.class);
		when(clock.instant()).thenReturn(Instant.ofEpochSecond(100));
		var collector = new CommittedLagCollector(admin, registry, clock, "topic", "group", 2);
		var lag = registry.get("reservation.consumer.committed.lag").tag("partition", "0").gauge();
		var missing = registry.get("reservation.consumer.committed.lag").tag("partition", "1").gauge();
		var last = registry.get("reservation.consumer.lag.last.success.timestamp.seconds").gauge();
		assertThat(lag.value()).isNaN();
		verifyNoInteractions(admin);
		var p = new TopicPartition("topic", 0);
		var offsets = mock(ListConsumerGroupOffsetsResult.class);
		var ends = mock(ListOffsetsResult.class);
		when(admin.listConsumerGroupOffsets(anyMap())).thenReturn(offsets);
		when(offsets.partitionsToOffsetAndMetadata("group")).thenReturn(KafkaFuture.completedFuture(Map.of(p, new OffsetAndMetadata(3))));
		when(admin.listOffsets(anyMap())).thenReturn(ends);
		when(ends.all()).thenReturn(KafkaFuture.completedFuture(Map.of(p, new ListOffsetsResult.ListOffsetsResultInfo(8, 0, Optional.empty()))));
		collector.refresh();
		assertThat(lag.value()).isEqualTo(5);
		assertThat(missing.value()).isNaN();
		assertThat(last.value()).isEqualTo(100);
		when(clock.instant()).thenReturn(Instant.ofEpochSecond(136));
		assertThat(lag.value()).isNaN();
		when(admin.listOffsets(anyMap())).thenThrow(new IllegalStateException());
		collector.refresh();
		assertThat(lag.value()).isNaN();
		assertThat(last.value()).isEqualTo(100);
		collector.close();
	}
}
