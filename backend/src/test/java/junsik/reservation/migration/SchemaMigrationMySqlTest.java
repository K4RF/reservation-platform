package junsik.reservation.migration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.FlywayException;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.mysql.MySQLContainer;

@Testcontainers
class SchemaMigrationMySqlTest {
	private static final String PASSWORD = UUID.randomUUID().toString();
	@Container
	static final MySQLContainer MYSQL = new MySQLContainer("mysql:8.4")
			.withUsername("root").withPassword(PASSWORD).withEnv("MYSQL_ROOT_HOST", "%");

	@Test
	void refusesAWrongCatalogBeforeCreatingHistory() throws Exception {
		var fixture = fixture();
		var wrong = new SchemaMigration.Settings(fixture.url(), fixture.user(), fixture.password(), "wrong_catalog");
		assertThatThrownBy(() -> new SchemaMigration(wrong).run("migrate")).hasMessageContaining("Wrong target");
		assertNoHistory(fixture);
	}

	@Test
	void initializesEmptySchemaAndEnforcesNamedConstraintsAndIndexes() throws Exception {
		var fixture = fixture();
		var migration = new SchemaMigration(fixture);
		assertThat(migration.run("inspect")).isEqualTo("EMPTY");
		assertThat(migration.run("migrate")).isEqualTo("MANAGED_V6");
		assertThat(migration.run("migrate")).isEqualTo("MANAGED_V6");
		assertThat(query(fixture, "SELECT CONCAT(version, ':', type) FROM flyway_schema_history ORDER BY installed_rank"))
				.containsExactly("1:SQL", "2:SQL", "3:SQL", "4:SQL", "5:SQL", "6:SQL");
		assertThat(query(fixture, "SELECT index_name FROM information_schema.statistics WHERE table_schema=DATABASE() "
				+ "AND column_name='status' AND table_name='reservation_outbox_events' ORDER BY index_name"))
				.containsExactly("idx_outbox_pending_aggregate", "idx_outbox_pending_poll", "idx_reservation_outbox_status_created");
		integrityFailure(fixture, "INSERT INTO members(email,password,role) VALUES ('','hash','USER')", 3819);
		integrityFailure(fixture, "INSERT INTO room_daily_prices(nightly_price,stay_date,room_id) VALUES (1,'2030-01-01',999)", 1452);
		seed(fixture);
		integrityFailure(fixture, "INSERT INTO room_daily_prices(nightly_price,stay_date,room_id) VALUES (12,'2030-01-01',1)", 1062);
		integrityFailure(fixture, "UPDATE rooms SET metadata_area_square_meters=0 WHERE id=1", 3819);
	}

	@Test
	void adoptsARecognizedLegacyFixtureAndPreservesDurableRowsThroughV6() throws Exception {
		var fixture = fixture();
		unmanaged(fixture, "1");
		seed(fixture);
		var before = durableRows(fixture);
		var migration = new SchemaMigration(fixture);
		assertThat(migration.run("inspect")).isEqualTo("UNMANAGED_V1");
		assertThatThrownBy(() -> migration.run("migrate")).hasMessageContaining("explicit baseline-1");
		assertThatThrownBy(() -> migration.run("baseline-2")).hasMessageContaining("exact unmanaged");
		assertThat(migration.run("baseline-1")).isEqualTo("MANAGED_V1");
		assertThat(migration.run("migrate")).isEqualTo("MANAGED_V6");
		assertThat(query(fixture, "SELECT CONCAT(version, ':', type) FROM flyway_schema_history ORDER BY installed_rank"))
				.containsExactly("1:BASELINE", "2:SQL", "3:SQL", "4:SQL", "5:SQL", "6:SQL");
		assertThat(query(fixture, "SELECT IF(metadata_description IS NULL AND metadata_bed_configuration IS NULL "
				+ "AND metadata_view IS NULL AND metadata_area_square_meters IS NULL, 'absent', 'invented') FROM rooms"))
				.containsExactly("absent");
		assertThat(durableRows(fixture)).isEqualTo(before);
	}

	@Test
	void upgradesV3WithoutRewritingPendingOrPublishedOutboxHistory() throws Exception {
		var fixture = fixture();
		direct(fixture).target("3").load().migrate();
		seed(fixture);
		sql(fixture, """
				INSERT INTO reservation_outbox_events(event_version,publish_attempts,aggregate_id,created_at,event_id,aggregate_type,
				  event_type,payload,status,last_attempt_at,last_error)
				VALUES(1,4,1,'2029-12-29','fixture-pending','RESERVATION','RESERVATION_CHANGED','{}','PENDING','2029-12-30','fixture-error')
				""");
		var before = durableRows(fixture);
		var migration = new SchemaMigration(fixture);
		assertThat(migration.run("inspect")).isEqualTo("MANAGED_V3");
		assertThat(migration.run("migrate")).isEqualTo("MANAGED_V6");
		assertThat(durableRows(fixture)).isEqualTo(before);
		assertThat(query(fixture, "SELECT CAST(poll_order_at AS DATE) FROM reservation_outbox_events ORDER BY id"))
				.containsExactly("2029-12-28", "2029-12-30");
	}

	@Test
	void marksUnmanagedV2AndAddsOnlyTheNewLedgerWithoutLosingMetadata() throws Exception {
		var fixture = fixture();
		unmanaged(fixture, "2");
		seed(fixture);
		sql(fixture, "UPDATE rooms SET metadata_view='Garden', metadata_area_square_meters=13.25 WHERE id=1");
		var migration = new SchemaMigration(fixture);
		assertThat(migration.run("inspect")).isEqualTo("UNMANAGED_V2");
		var before = durableRows(fixture);
		assertThat(migration.run("baseline-2")).isEqualTo("MANAGED_V2");
		assertThat(migration.run("migrate")).isEqualTo("MANAGED_V6");
		assertThat(durableRows(fixture)).isEqualTo(before);
		assertThat(query(fixture, "SELECT CONCAT(metadata_view, ':', metadata_area_square_meters) FROM rooms"))
				.containsExactly("Garden:13.25");
		assertThat(query(fixture, "SELECT CONCAT(version, ':', type) FROM flyway_schema_history ORDER BY installed_rank"))
				.containsExactly("2:BASELINE", "3:SQL", "4:SQL", "5:SQL", "6:SQL");
		assertThat(query(fixture, "SELECT COUNT(*) FROM reservation_creation_claims")).containsExactly("0");
	}

	@Test
	void addsCatalogImportLedgersToV4WithoutChangingExistingRows() throws Exception {
		var fixture = fixture();
		direct(fixture).target("4").load().migrate();
		seed(fixture);
		var before = durableRows(fixture);
		assertThat(new SchemaMigration(fixture).run("migrate")).isEqualTo("MANAGED_V6");
		assertThat(new SchemaMigration(fixture).run("inspect")).isEqualTo("MANAGED_V6");
		assertThat(durableRows(fixture)).isEqualTo(before);
		assertThat(query(fixture, "SELECT COUNT(*) FROM catalog_import_runs")).containsExactly("0");
		assertThat(query(fixture, "SELECT COUNT(*) FROM catalog_import_guard")).containsExactly("0");
		integrityFailure(fixture, """
				INSERT INTO catalog_import_mappings VALUES('fixture','ROOM','wrong',1,NULL,REPEAT('a',64))
				""", 3819);
	}

	@Test
	void refusesMissingCheckAlteredIndexAndPartiallyAppliedMetadata() throws Exception {
		var drift = fixture();
		unmanaged(drift, "2");
		sql(drift, "ALTER TABLE rooms DROP CHECK chk_rooms_metadata_values",
				"ALTER TABLE reservation_outbox_events DROP INDEX idx_reservation_outbox_status_created");
		assertThatThrownBy(() -> new SchemaMigration(drift).run("baseline-2"))
				.hasMessageContaining("changed tables=[reservation_outbox_events, rooms]");
		assertNoHistory(drift);

		var partial = fixture();
		unmanaged(partial, "1");
		sql(partial, "ALTER TABLE rooms ADD COLUMN metadata_view varchar(100)");
		assertThatThrownBy(() -> new SchemaMigration(partial).run("migrate"))
				.hasMessageContaining("changed tables=[reservation_outbox_events, rooms]");
		assertNoHistory(partial);
	}

	@Test
	void rejectsOrphanDataEvenWhenTheSchemaMatches() throws Exception {
		var fixture = fixture();
		unmanaged(fixture, "1");
		sql(fixture, "SET FOREIGN_KEY_CHECKS=0",
				"INSERT INTO room_daily_prices(nightly_price,stay_date,room_id) VALUES (1,'2030-01-01',999)");
		assertThatThrownBy(() -> new SchemaMigration(fixture).run("baseline-1")).hasMessageContaining("Orphaned foreign key");
		assertNoHistory(fixture);
	}

	@Test
	void stopsBeforeWritingWhenAnAppliedChecksumHasChanged() throws Exception {
		var fixture = fixture();
		direct(fixture).load().migrate();
		sql(fixture, "UPDATE flyway_schema_history SET checksum=1 WHERE version='1'");
		assertThatThrownBy(() -> new SchemaMigration(fixture).run("migrate")).hasMessageContaining("Flyway validation failed");
		assertThat(query(fixture, "SELECT COUNT(*) FROM flyway_schema_history")).containsExactly("6");
	}

	@Test
	void failedDdlLeavesFirstStatementCommittedAndRequiresSeparateRestore(@TempDir Path scripts) throws Exception {
		var failed = fixture();
		var cleanRestore = fixture();
		direct(failed).target("1").load().migrate();
		direct(cleanRestore).target("1").load().migrate();
		seed(failed);
		for (String table : List.of("members", "accommodations", "rooms", "reservations", "reservation_nights",
				"reservation_cancellation_fee_snapshots", "room_daily_prices", "room_inventories", "reservation_outbox_events",
				"processed_reservation_events", "catalog_media", "media_file_cleanup")) {
			sql(cleanRestore, "INSERT INTO " + table + " SELECT * FROM " + failed.schema() + "." + table);
		}
		var expected = durableRows(failed);
		try (var source = getClass().getResourceAsStream("/db/migration/V1__initial_schema.sql")) {
			Files.copy(source, scripts.resolve("V1__initial_schema.sql"));
		}
		Files.writeString(scripts.resolve("V2__optional_room_metadata.sql"), """
				ALTER TABLE rooms ADD COLUMN metadata_view varchar(100);
				ALTER TABLE rooms ADD COLUMN metadata_view varchar(100);
				""");
		assertThatThrownBy(() -> direct(failed).locations("filesystem:" + scripts.toAbsolutePath().toString().replace('\\', '/'))
				.load().migrate())
				.isInstanceOf(FlywayException.class);
		assertThat(query(failed, "SELECT success FROM flyway_schema_history WHERE version='2'")).containsExactly("0");
		assertThat(query(failed, "SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=DATABASE() "
				+ "AND table_name='rooms' AND column_name='metadata_view'")).containsExactly("1");
		assertThatThrownBy(() -> new SchemaMigration(failed).run("migrate")).hasMessageContaining("Failed Flyway history row");
		assertThat(new SchemaMigration(cleanRestore).run("migrate")).isEqualTo("MANAGED_V6");
		assertThat(durableRows(cleanRestore)).isEqualTo(expected);
	}

	private static SchemaMigration.Settings fixture() throws SQLException {
		String schema = "migration_" + UUID.randomUUID().toString().replace("-", "");
		try (var connection = DriverManager.getConnection(MYSQL.getJdbcUrl(), "root", PASSWORD);
				var statement = connection.createStatement()) {
			statement.execute("CREATE DATABASE " + schema + " CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci");
		}
		return new SchemaMigration.Settings("jdbc:mysql://" + MYSQL.getHost() + ":" + MYSQL.getMappedPort(3306)
				+ "/" + schema, "root", PASSWORD, schema);
	}

	private static org.flywaydb.core.api.configuration.FluentConfiguration direct(SchemaMigration.Settings fixture) {
		return Flyway.configure().dataSource(fixture.url(), fixture.user(), fixture.password())
				.loggers(MigrationLogCreator.class.getName());
	}

	private static void unmanaged(SchemaMigration.Settings fixture, String version) throws SQLException {
		direct(fixture).target(version).load().migrate();
		sql(fixture, "DROP TABLE flyway_schema_history"); // synthetic pre-Flyway fixture only
	}

	private static void assertNoHistory(SchemaMigration.Settings fixture) throws SQLException {
		assertThat(query(fixture, "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() "
				+ "AND table_name='flyway_schema_history'")).containsExactly("0");
	}

	private static void integrityFailure(SchemaMigration.Settings fixture, String query, int code) {
		assertThatThrownBy(() -> sql(fixture, query)).isInstanceOfSatisfying(SQLException.class,
				error -> assertThat(error.getErrorCode()).isEqualTo(code));
	}

	private static void seed(SchemaMigration.Settings fixture) throws SQLException {
		sql(fixture,
				"INSERT INTO members(id,email,password,role) VALUES(1,'fixture@example.test','synthetic','USER')",
				"INSERT INTO accommodations(id,name,description,address) VALUES(1,'Hotel','Fixture','Address')",
				"INSERT INTO rooms(id,capacity,name,accommodation_id,nightly_price) VALUES(1,2,'Room',1,90.50)",
				"INSERT INTO room_daily_prices(room_id,stay_date,nightly_price) VALUES(1,'2030-01-01',100.50)",
				"INSERT INTO reservations(id,member_id,room_id,reservation_number,check_in_date,check_out_date,status,"
						+ "nightly_price_snapshot,total_amount,cancelled_at,cancellation_fee_amount,refund_amount) "
						+ "VALUES(1,1,1,'fixture-1','2030-01-01','2030-01-02','CANCELLED',100.50,100.50,'2029-12-28 10:25:00',20.50,80.00),"
						+ "(2,1,1,'fixture-2','2030-02-01','2030-02-02','CANCELLED',90.50,90.50,NULL,NULL,NULL)",
				"INSERT INTO reservation_nights(reservation_id,stay_date,price_snapshot) VALUES(1,'2030-01-01',100.50)",
				"INSERT INTO reservation_cancellation_fee_snapshots(reservation_id,rule_order,min_days_before_check_in,fee_rate_percent) "
						+ "VALUES(1,0,1,20)",
				"INSERT INTO room_inventories(room_id,inventory_date,total_quantity,reserved_quantity,version) VALUES(1,'2030-01-01',3,0,9)",
				"INSERT INTO reservation_outbox_events(event_version,publish_attempts,aggregate_id,created_at,event_id,aggregate_type,event_type,payload,status) "
						+ "VALUES(1,1,1,'2029-12-28','fixture-event','RESERVATION','RESERVATION_CANCELLED','{}','PUBLISHED')",
				"INSERT INTO processed_reservation_events(aggregate_id,processed_at,event_id,event_type) "
						+ "VALUES(1,'2029-12-28','fixture-event','RESERVATION_CANCELLED')",
				"INSERT INTO catalog_media(room_id,height,width,sort_order,byte_size,storage_key,alt_text,source,rights_record,format) "
						+ "VALUES(1,8,8,0,64,'fixture.png','fixture','self','self','PNG')",
				"INSERT INTO media_file_cleanup(attempts,next_attempt_at,storage_key) VALUES(1,'2030-01-01','fixture-orphan.png')");
	}

	private static List<String> durableRows(SchemaMigration.Settings fixture) throws SQLException {
		var result = new ArrayList<String>();
		for (String table : List.of("reservations", "reservation_nights", "reservation_cancellation_fee_snapshots",
				"room_daily_prices", "room_inventories", "processed_reservation_events",
				"catalog_media", "media_file_cleanup")) {
			result.addAll(query(fixture, "SELECT * FROM " + table + " ORDER BY 1"));
		}
		// Compare every persisted Outbox field, but not V4's derived virtual index column.
		result.addAll(query(fixture, """
				SELECT id, event_id, aggregate_type, aggregate_id, event_type, event_version, payload,
				       status, created_at, published_at, publish_attempts, last_attempt_at, last_error
				FROM reservation_outbox_events ORDER BY id
				"""));
		result.addAll(query(fixture, "SELECT id, accommodation_id, nightly_price FROM rooms ORDER BY id"));
		return result;
	}

	private static List<String> query(SchemaMigration.Settings fixture, String sql) throws SQLException {
		try (var connection = connection(fixture); var statement = connection.createStatement();
				var rows = statement.executeQuery(sql)) {
			var result = new ArrayList<String>();
			while (rows.next()) {
				var values = new ArrayList<String>();
				for (int column = 1; column <= rows.getMetaData().getColumnCount(); column++) values.add(rows.getString(column));
				result.add(values.size() == 1 ? values.getFirst() : values.toString());
			}
			return result;
		}
	}

	private static void sql(SchemaMigration.Settings fixture, String... commands) throws SQLException {
		try (var connection = connection(fixture); var statement = connection.createStatement()) {
			for (String sql : commands) statement.execute(sql);
		}
	}

	private static Connection connection(SchemaMigration.Settings fixture) throws SQLException {
		return DriverManager.getConnection(fixture.url(), fixture.user(), fixture.password());
	}
}
