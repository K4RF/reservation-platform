package junsik.reservation.migration;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.regex.Pattern;

import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.FlywayException;

/** Explicit maintenance command. No Spring context, application pool, or implicit baseline. */
public final class SchemaMigration {

	static final int CURRENT_VERSION = 6;
	static final String HISTORY = "flyway_schema_history";
	private static final Pattern IDENTIFIER = Pattern.compile("[a-zA-Z0-9_]{1,64}");

	private final Settings settings;
	private final Flyway flyway;

	SchemaMigration(Settings settings) {
		this.settings = settings;
		this.flyway = Flyway.configure()
				.dataSource(settings.url, settings.user, settings.password)
				.defaultSchema(settings.schema)
				.target(Integer.toString(CURRENT_VERSION))
				.createSchemas(false)
				.baselineOnMigrate(false)
				.cleanDisabled(true)
				.validateOnMigrate(true)
				.ignoreMigrationPatterns("*:pending")
				.loggers(MigrationLogCreator.class.getName())
				.load();
	}

	public static void main(String[] args) {
		try {
			if (args.length != 1 || !List.of("inspect", "migrate", "baseline-1", "baseline-2", "baseline-3", "baseline-4", "baseline-5", "baseline-6").contains(args[0])) {
				throw rejected("Use inspect, migrate, or an exact baseline-1 through baseline-6");
			}
			System.out.println(new SchemaMigration(Settings.from(System.getenv())).run(args[0]));
		} catch (Rejected rejection) {
			System.err.println("Schema migration stopped: " + rejection.getMessage());
			System.exit(1);
		} catch (SQLException | FlywayException failure) {
			// Driver messages can include credentials/URL, SQL and existing row values. Do not log them.
			System.err.println("Schema migration stopped: database connection, privileges, history validation or SQL execution failed ("
					+ failure.getClass().getSimpleName() + "). Check the migration history and restore procedure before retrying.");
			System.exit(1);
		}
	}

	String run(String action) throws SQLException {
		try (var connection = DriverManager.getConnection(settings.url, settings.user, settings.password)) {
			verifyTarget(connection);
			// Serialize this CLI's preflight + write on the same catalog. Still require a closed maintenance window.
			if (!schemaLock(connection)) throw rejected("Another migration command holds the schema lock");
			State state = inspect(connection);
			if (action.equals("inspect")) return state.description();
			if (action.equals("migrate")) {
				if (!state.managed && state.version != 0) throw rejected("Matching existing schema requires explicit baseline-" + state.version);
				flyway.migrate();
				State finished = inspect(connection);
				if (!finished.managed || finished.version != CURRENT_VERSION) throw rejected("Post-migration schema is not at the current version");
				return finished.description();
			}
			int requested = switch (action) {
				case "baseline-1" -> 1;
				case "baseline-2" -> 2;
				case "baseline-3" -> 3;
				case "baseline-4" -> 4;
				case "baseline-5" -> 5;
				case "baseline-6" -> 6;
				default -> throw rejected("Unsupported migration action");
			};
			if (state.managed || state.version != requested) throw rejected("Baseline requires the exact unmanaged schema for version " + requested);
			verifyReferences(connection);
			Flyway.configure().configuration(flyway.getConfiguration()).baselineVersion(Integer.toString(requested))
					.load().baseline();
			return inspect(connection).description();
		}
	}

	private void verifyTarget(Connection connection) throws SQLException {
		var meta = connection.getMetaData();
		if (!settings.schema.equals(connection.getCatalog()) || !"MySQL".equals(meta.getDatabaseProductName())
				|| meta.getDatabaseMajorVersion() != 8 || meta.getDatabaseMinorVersion() != 4) {
			throw rejected("Wrong target: select the explicitly expected MySQL 8.4 schema");
		}
	}

	private boolean schemaLock(Connection connection) throws SQLException {
		// MySQL advisory lock names are bounded to 64 characters; include the catalog hash.
		try (var statement = connection.prepareStatement("SELECT GET_LOCK(?, 5)")) {
			statement.setString(1, "rp:migration:" + digest(settings.schema).substring(0, 48));
			try (var result = statement.executeQuery()) { return result.next() && result.getInt(1) == 1; }
		}
	}

	private State inspect(Connection connection) throws SQLException {
		var tables = new TreeSet<String>();
		try (var statement = connection.createStatement(); var result = statement.executeQuery("SHOW FULL TABLES")) {
			while (result.next()) {
				var name = result.getString(1);
				if (!IDENTIFIER.matcher(name).matches() || !"BASE TABLE".equals(result.getString(2))) {
					throw rejected("Unexpected non-table or identifier in the target schema");
				}
				tables.add(name);
			}
		}
		boolean managed = tables.remove(HISTORY);
		if (tables.isEmpty() && !managed) return new State(0, false);
		var actual = signatures(connection, tables);
		if (managed) {
			int version = historyVersion(connection);
			try { flyway.validate(); }
			catch (FlywayException invalid) { throw rejected("Flyway validation failed (modified checksum or invalid migration history)"); }
			assertMatches(actual, reference(version), version);
			return new State(version, true);
		}
		for (int version = CURRENT_VERSION; version >= 1; version--) {
			if (actual.equals(reference(version))) return new State(version, false);
		}
		assertMatches(actual, reference(CURRENT_VERSION), CURRENT_VERSION);
		throw rejected("Unrecognized schema");
	}

	static Map<String, String> signatures(Connection connection, Iterable<String> tables) throws SQLException {
		var actual = new TreeMap<String, String>();
		try (var statement = connection.createStatement()) {
			for (String table : tables) {
				try (var result = statement.executeQuery("SHOW CREATE TABLE " + identifier(table))) {
					if (!result.next()) throw rejected("Table disappeared during schema inspection");
					actual.put(table, signature(result.getString(2)));
				}
			}
		}
		return actual;
	}

	static String signature(String ddl) {
		var lines = ddl.lines().toList();
		// Allow column ordering and the next identity value to differ. Never strip FK/index parts or CHECK enforcement.
		var definitions = lines.subList(1, lines.size() - 1).stream()
				.map(line -> line.strip().replaceFirst(",$", "")).sorted().toList();
		var options = lines.getLast().strip().replaceFirst(" AUTO_INCREMENT=[0-9]+", "");
		return digest(String.join("\n", definitions) + "\n" + options);
	}

	private static String digest(String value) {
		try {
			return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8)));
		} catch (NoSuchAlgorithmException unavailable) {
			throw new IllegalStateException("SHA-256 unavailable", unavailable);
		}
	}

	private int historyVersion(Connection connection) throws SQLException {
		int version = 0;
		try (var statement = connection.createStatement(); var rows = statement.executeQuery(
				"SELECT version, type, success FROM flyway_schema_history ORDER BY installed_rank")) {
			while (rows.next()) {
				String step = rows.getString(1);
				String type = rows.getString(2);
				if (!rows.getBoolean(3)) throw rejected("Failed Flyway history row; inspect for partially committed DDL");
				boolean baseline = version == 0 && step != null && "BASELINE".equals(type) && List.of("1", "2", "3", "4", "5", "6").contains(step);
				boolean next = "SQL".equals(type) && step != null && step.equals(Integer.toString(version + 1));
				if ((!baseline && !next) || Integer.parseInt(step) > CURRENT_VERSION) throw rejected("Unexpected Flyway history sequence");
				version = Integer.parseInt(step);
			}
		}
		if (version == 0) throw rejected("Empty Flyway history; inspect before restoring or retrying");
		return version;
	}

	private static Map<String, String> reference(int version) {
		var properties = new Properties();
		try (var in = SchemaMigration.class.getResourceAsStream("/db/schema/v" + version + ".properties")) {
			if (in == null) throw new IllegalStateException("Missing schema signature inventory");
			properties.load(in);
		} catch (IOException unreadable) {
			throw new IllegalStateException("Unreadable schema signature inventory", unreadable);
		}
		var values = new TreeMap<String, String>();
		if (version >= 5) values.putAll(reference(version - 1)); // V5 and V6 are additive.
		properties.stringPropertyNames().forEach(key -> values.put(key, properties.getProperty(key)));
		return values;
	}

	private static void assertMatches(Map<String, String> actual, Map<String, String> expected, int version) {
		if (actual.equals(expected)) return;
		var missing = expected.keySet().stream().filter(key -> !actual.containsKey(key)).toList();
		var changed = expected.keySet().stream().filter(key -> actual.containsKey(key) && !expected.get(key).equals(actual.get(key))).toList();
		long extra = actual.keySet().stream().filter(key -> !expected.containsKey(key)).count();
		throw rejected("Schema differs from V" + version + ": missing tables=" + missing + ", unexpected table count="
				+ extra + ", changed tables=" + changed + ". Inspect DDL on a restored copy.");
	}

	private void verifyReferences(Connection connection) throws SQLException {
		// Foreign key enforcement may have been bypassed while loading an existing backup.
		record Columns(String child, String parent, List<String> match, List<String> present, String parentKey) {}
		var keys = new TreeMap<String, Columns>();
		try (var statement = connection.prepareStatement("""
				SELECT constraint_name, table_name, column_name, referenced_table_name, referenced_column_name,
					referenced_table_schema
				FROM information_schema.key_column_usage
				WHERE table_schema = ? AND referenced_table_name IS NOT NULL
				ORDER BY constraint_name, ordinal_position
				""")) {
			statement.setString(1, settings.schema);
			try (var rows = statement.executeQuery()) {
				while (rows.next()) {
					if (!settings.schema.equals(rows.getString(6))) throw rejected("Unexpected cross-schema reference");
					String child = identifier(rows.getString(2)), column = identifier(rows.getString(3));
					String parent = identifier(rows.getString(4)), parentColumn = identifier(rows.getString(5));
					String key = rows.getString(1);
					Columns columns = keys.computeIfAbsent(child + "." + key,
							ignored -> new Columns(child, parent, new ArrayList<>(), new ArrayList<>(), parentColumn));
					columns.match.add("c." + column + " = p." + parentColumn);
					columns.present.add("c." + column + " IS NOT NULL");
				}
			}
		}
		try (var statement = connection.createStatement()) {
			statement.setQueryTimeout(30);
			for (var key : keys.values()) {
				try (var result = statement.executeQuery("SELECT 1 FROM " + key.child + " c LEFT JOIN " + key.parent
						+ " p ON " + String.join(" AND ", key.match) + " WHERE " + String.join(" AND ", key.present)
						+ " AND p." + key.parentKey + " IS NULL LIMIT 1")) {
					if (result.next()) throw rejected("Orphaned foreign key in " + key.child + "; no baseline written");
				}
			}
		}
	}

	private static String identifier(String value) {
		if (!IDENTIFIER.matcher(value).matches()) throw rejected("Unsupported identifier");
		return "`" + value + "`";
	}

	private record State(int version, boolean managed) {
		String description() { return version == 0 ? "EMPTY" : (managed ? "MANAGED_V" : "UNMANAGED_V") + version; }
	}

	record Settings(String url, String user, String password, String schema) {
		static Settings from(Map<String, String> env) {
			String url = env.getOrDefault("MIGRATION_DB_URL", "");
			String user = env.getOrDefault("MIGRATION_DB_USER", "");
			String password = env.getOrDefault("MIGRATION_DB_PASSWORD", "");
			String schema = env.getOrDefault("MIGRATION_EXPECTED_SCHEMA", "");
			if (!IDENTIFIER.matcher(schema).matches() || !url.matches("jdbc:mysql://[^/@?]+/" + schema + "(?:\\?.*)?")
					|| user.isBlank() || password.isBlank()) {
				throw rejected("Set explicit MIGRATION_DB_URL, MIGRATION_EXPECTED_SCHEMA and migration credentials");
			}
			return new Settings(url, user, password, schema);
		}
	}

	static final class Rejected extends RuntimeException {
		Rejected(String reason) { super(reason); }
	}

	private static Rejected rejected(String reason) { return new Rejected(reason); }
}
