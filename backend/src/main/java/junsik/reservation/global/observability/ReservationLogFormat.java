package junsik.reservation.global.observability;

import java.util.List;

import ch.qos.logback.classic.spi.ILoggingEvent;
import org.springframework.boot.json.JsonWriter;
import org.springframework.boot.logging.structured.StructuredLogFormatter;

/** Boot structured console/file formatter. Never serialize arbitrary MDC, exceptions or third-party arguments. */
public final class ReservationLogFormat implements StructuredLogFormatter<ILoggingEvent> {
	private final JsonWriter<ILoggingEvent> writer = JsonWriter.<ILoggingEvent>of(m -> {
		m.add("timestamp", e -> e.getInstant().toString());
		m.add("service", "reservation-backend");
		m.add("level", e -> e.getLevel().toString());
		m.add("logger", ILoggingEvent::getLoggerName);
		m.add("exceptionType", e -> e.getThrowableProxy() == null ? null : e.getThrowableProxy().getClassName()).whenNotNull();
		m.add("correlationId", e -> e.getMDCPropertyMap().get(RequestLogs.KEY)).when(RequestLogs::valid);
		m.add("message", ReservationLogFormat::safeMessage).whenNotNull();
		for (String key : List.of("operation", "outcome", "errorCode", "eventId", "eventType", "method",
				"route", "status", "durationMs", "attempt", "causeType")) {
			m.add(key, e -> field(e, key)).whenNotNull();
		}
	}).withNewLineAtEnd();

	private static String safeMessage(ILoggingEvent e) {
		return switch (e.getLoggerName()) {
			case "reservation.creation.measurement", "reservation.lifecycle.measurement",
					"junsik.reservation.service.media.MediaFileCleanupService",
					"junsik.reservation.service.media.MediaUploadCoordinator",
					"junsik.reservation.global.observability.ApiRequestMeterHandler",
					"junsik.reservation.config.RedisCacheFallbackErrorHandler" -> e.getFormattedMessage();
			default -> null;
		};
	}

	private static Object field(ILoggingEvent e, String key) {
		if (!RequestLogs.LOGGER.equals(e.getLoggerName()) || e.getKeyValuePairs() == null) return null;
		for (var pair : e.getKeyValuePairs()) if (key.equals(pair.key)) return pair.value;
		return null;
	}

	@Override public String format(ILoggingEvent e) { return writer.writeToString(e); }
}
