package junsik.reservation.migration;

import org.flywaydb.core.api.logging.Log;
import org.flywaydb.core.api.logging.LogCreator;

/** Vendor SQL/driver text is never forwarded; the CLI owns the bounded diagnostics. */
public final class MigrationLogCreator implements LogCreator {
	private static final Log SILENT = new Log() {
		@Override public boolean isDebugEnabled() { return false; }
		@Override public void debug(String message) { }
		@Override public void info(String message) { }
		@Override public void warn(String message) { }
		@Override public void error(String message) { }
		@Override public void error(String message, Exception exception) { }
		@Override public void notice(String message) { }
	};

	@Override
	public Log createLogger(Class<?> logType) {
		return SILENT;
	}
}
