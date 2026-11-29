package junsik.reservation.global.observability;

import java.util.UUID;
import java.util.function.Consumer;
import java.util.regex.Pattern;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.slf4j.MDC;
import org.slf4j.event.Level;
import org.slf4j.spi.LoggingEventBuilder;

public final class RequestLogs {
	static final String LOGGER = "reservation.operations";
	static final String KEY = "correlationId";
	private static final Logger log = LoggerFactory.getLogger(LOGGER);
	private static final Pattern UUID_TEXT = Pattern.compile("[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}");
	private RequestLogs() {}

	static boolean valid(String id) { return id != null && id.length() == 36 && UUID_TEXT.matcher(id).matches(); }
	public static String current() { return MDC.get(KEY); }

	public static Scope scope(String id) {
		String previous = current();
		set(id);
		return () -> set(previous);
	}
	private static void set(String id) { if (id == null) MDC.remove(KEY); else MDC.put(KEY, id); }
	public interface Scope extends AutoCloseable { @Override void close(); }

	public static void write(Level level, String operation, String outcome, Consumer<LoggingEventBuilder> fields) {
		if (!log.isEnabledForLevel(level)) return;
		try {
			var builder = log.atLevel(level).addKeyValue("operation", operation).addKeyValue("outcome", outcome);
			fields.accept(builder);
			builder.log("reservation operation");
		} catch (RuntimeException ignored) { /* logging must not change a commit, retry or response */ }
	}

	public static void event(Level level, String operation, String outcome, UUID id, String type) {
		write(level, operation, outcome, b -> {
			if (id != null) b.addKeyValue("eventId", id.toString());
			if (type != null) b.addKeyValue("eventType", type);
		});
	}
}
