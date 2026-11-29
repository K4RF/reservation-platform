package junsik.reservation.global.observability;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

import java.time.Instant;
import java.util.List;
import java.util.Map;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.spi.LoggingEvent;
import ch.qos.logback.classic.spi.ThrowableProxy;
import org.junit.jupiter.api.Test;
import org.slf4j.event.KeyValuePair;
import tools.jackson.databind.json.JsonMapper;

class ReservationLogFormatTest {
	@Test void unreviewedLibraryMessagesStacksAndContextCannotEscapeIntoJson() {
		var event = mock(LoggingEvent.class);
		when(event.getInstant()).thenReturn(Instant.EPOCH);
		when(event.getLevel()).thenReturn(Level.ERROR);
		when(event.getLoggerName()).thenReturn("org.hibernate.orm.jdbc.error");
		when(event.getFormattedMessage()).thenReturn("private-bind@example.test");
		when(event.getThrowableProxy()).thenReturn(new ThrowableProxy(new IllegalStateException("private-stack")));
		when(event.getMDCPropertyMap()).thenReturn(Map.of("correlationId", "injected\r\nheader", "token", "private-jwt"));
		when(event.getKeyValuePairs()).thenReturn(List.of(new KeyValuePair("eventId", "private-event")));
		String json = new ReservationLogFormat().format(event);
		assertThat(json.lines().count()).isOne();
		assertThat(json).doesNotContain("private-", "injected", "stack_trace");
		assertThat(new JsonMapper().readTree(json).path("exceptionType").asString()).isEqualTo("java.lang.IllegalStateException");
	}
}
