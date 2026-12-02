package junsik.reservation.migration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.sql.DriverManager;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.UUID;

import org.junit.jupiter.api.Test;
import org.redisson.api.RedissonClient;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.core.env.Environment;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.testcontainers.mysql.MySQLContainer;

@SpringBootTest
@ActiveProfiles("schema-managed")
class SchemaManagedStartupTest {
	private static final String ADMIN_PASSWORD = UUID.randomUUID().toString();
	private static final String MIGRATION_PASSWORD = UUID.randomUUID().toString();
	private static final String APP_PASSWORD = UUID.randomUUID().toString();
	private static final String SCHEMA = "schema_managed_fixture";
	private static final MySQLContainer MYSQL = new MySQLContainer("mysql:8.4").withDatabaseName(SCHEMA)
			.withUsername("root").withPassword(ADMIN_PASSWORD).withEnv("MYSQL_ROOT_HOST", "%");

	@MockitoBean RedissonClient redisson;
	@Autowired JdbcTemplate jdbc;
	@Autowired Environment environment;

	@DynamicPropertySource
	static void config(DynamicPropertyRegistry registry) throws SQLException {
		MYSQL.start();
		try (var c = admin(); var statement = c.createStatement()) {
			statement.execute("CREATE USER 'migration_fixture'@'%' IDENTIFIED BY '" + MIGRATION_PASSWORD + "'");
			statement.execute("GRANT SELECT, CREATE, ALTER, INDEX, REFERENCES ON " + SCHEMA + ".* TO 'migration_fixture'@'%'");
			statement.execute("GRANT CREATE, INSERT, UPDATE ON " + SCHEMA + ".flyway_schema_history TO 'migration_fixture'@'%'");
		}
		var settings = new SchemaMigration.Settings(MYSQL.getJdbcUrl(), "migration_fixture", MIGRATION_PASSWORD, SCHEMA);
		new SchemaMigration(settings).run("migrate");
		try (var c = admin(); var statement = c.createStatement()) {
			statement.execute("CREATE USER 'app_fixture'@'%' IDENTIFIED BY '" + APP_PASSWORD + "'");
			var tables = new ArrayList<String>();
			try (var rows = statement.executeQuery("SHOW TABLES")) {
				while (rows.next()) if (!SchemaMigration.HISTORY.equals(rows.getString(1))) tables.add(rows.getString(1));
			}
			for (String table : tables) {
				statement.execute("GRANT SELECT, INSERT, UPDATE, DELETE ON " + SCHEMA + ".`" + table + "` TO 'app_fixture'@'%'");
			}
		}
		registry.add("spring.datasource.url", MYSQL::getJdbcUrl);
		registry.add("spring.datasource.driver-class-name", () -> "com.mysql.cj.jdbc.Driver");
		registry.add("spring.datasource.username", () -> "app_fixture");
		registry.add("spring.datasource.password", () -> APP_PASSWORD);
	}

	private static java.sql.Connection admin() throws SQLException {
		return DriverManager.getConnection(MYSQL.getJdbcUrl(), "root", ADMIN_PASSWORD);
	}

	@Test
	void validatesFreshlyMigratedSchemaWithDmlOnlyAccount() {
		assertThat(environment.getProperty("spring.jpa.hibernate.ddl-auto")).isEqualTo("validate");
		assertThat(jdbc.update("INSERT INTO members(email,password,role) VALUES ('app@example.test','synthetic','USER')")).isOne();
		assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM members", Integer.class)).isOne();
		assertThatThrownBy(() -> jdbc.execute("CREATE TABLE ddl_denied(id INT)"))
				.hasRootCauseInstanceOf(SQLException.class);
		assertThatThrownBy(() -> jdbc.queryForObject("SELECT COUNT(*) FROM flyway_schema_history", Integer.class))
				.hasRootCauseInstanceOf(SQLException.class);
	}
}
