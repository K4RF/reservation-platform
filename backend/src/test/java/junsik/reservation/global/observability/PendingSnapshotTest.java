package junsik.reservation.global.observability;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.contains;
import static org.mockito.Mockito.*;

import java.sql.*;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.Test;

class PendingSnapshotTest {
	@Test
	void cappedCountIsUnknownButOldestIsStillKnownAndScrapesNeverOpenConnections() throws Exception {
		var source = mock(MysqlStatusCollector.ConnectionSource.class);
		var registry = new SimpleMeterRegistry();
		var connection = mock(Connection.class);
		var statement = mock(Statement.class);
		var rows = mock(ResultSet.class);
		when(source.open()).thenReturn(connection);
		when(connection.createStatement()).thenReturn(statement);
		when(statement.executeQuery(contains("performance_schema"))).thenThrow(new SQLException());
		when(statement.executeQuery(contains("LIMIT 10001"))).thenReturn(rows, rows).thenThrow(new SQLException());
		when(rows.next()).thenReturn(true);
		when(rows.getInt(1)).thenReturn(3, 10001);
		when(rows.getInt(2)).thenReturn(2);
		when(rows.getDouble(3)).thenReturn(99d);
		try (var collector = new MysqlStatusCollector(source, Clock.fixed(Instant.ofEpochSecond(101), ZoneOffset.UTC), registry, true)) {
			var count = registry.get("reservation.outbox.pending").gauge();
			var blocked = registry.get("reservation.outbox.blocked").gauge();
			var age = registry.get("reservation.outbox.oldest.age.seconds").gauge();
			assertThat(count.value()).isNaN();
			verifyNoInteractions(source);
			collector.refresh();
			assertThat(count.value()).isEqualTo(3);
			assertThat(blocked.value()).isEqualTo(2);
			collector.refresh();
			assertThat(count.value()).isNaN();
			assertThat(blocked.value()).isNaN();
			assertThat(age.value()).isEqualTo(2);
			collector.refresh();
			assertThat(age.value()).isNaN();
			assertThat(registry.get("reservation.outbox.last.success.timestamp.seconds").gauge().value()).isEqualTo(101);
			verify(source, times(6)).open();
		}
	}
}
