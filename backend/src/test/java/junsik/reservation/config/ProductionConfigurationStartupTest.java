package junsik.reservation.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.nio.file.Files;
import java.nio.file.Path;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.stream.Stream;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;
import org.redisson.config.SslVerificationMode;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.WebApplicationType;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.core.env.MapPropertySource;
import org.springframework.core.env.StandardEnvironment;
import org.springframework.core.env.SystemEnvironmentPropertySource;
import org.springframework.core.io.DefaultResourceLoader;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;

import junsik.reservation.BackendApplication;

class ProductionConfigurationStartupTest {
	@TempDir Path directory;

	@Test
	void realEntrypointChecksExplicitProductionBeforeLoadingConfiguration() {
		assertThatThrownBy(() -> BackendApplication.main(new String[]{
				"--check-production-config", "--spring.profiles.active=production", "--DB_URL="}))
				.isInstanceOf(IllegalStateException.class)
				.hasMessageStartingWith("Invalid production setting spring.datasource.url:");
	}

	@Test
	void startsWithEffectiveProductionConfigWithoutInitializingServiceClients() {
		try (var app = start(Map.of())) {
			var env = app.getEnvironment();
			assertThat(env.getActiveProfiles()).containsExactly("production");
			assertThat(env.getProperty("spring.config.location")).isEqualTo("classpath:/application.yaml");
			assertThat(env.getProperty("spring.jpa.hibernate.ddl-auto")).isEqualTo("validate");
			assertThat(env.getProperty("spring.sql.init.mode")).isEqualTo("never");
			assertThat(env.getProperty("management.server.port")).isEqualTo("-1");
			assertThat(env.getProperty("reservation.production.protected-files")).isEqualTo("false");
			assertThat(env.getProperty("spring.kafka.listener.auto-startup")).isEqualTo("false");
			var client = RedissonConfig.clientConfig(env.getRequiredProperty("spring.data.redis.host"),
					env.getRequiredProperty("spring.data.redis.port", Integer.class),
					env.getRequiredProperty("spring.data.redis.ssl.enabled", Boolean.class),
					env.getRequiredProperty("spring.data.redis.username"),
					env.getRequiredProperty("spring.data.redis.password"));
			assertThat(client.getSslVerificationMode()).isEqualTo(SslVerificationMode.STRICT);
			assertThat(client.useSingleServer().getAddress()).isEqualTo("rediss://cache.prod.internal:6379");
			assertThat(client.useSingleServer().getUsername()).isEqualTo("reservation_apps");
			assertThat(client.useSingleServer().getPassword()
					.equals(env.getRequiredProperty("spring.data.redis.password"))).isTrue();
		}
	}

	@Test
	void productionAndIsolatedNeverImportLocalDotenv() throws Exception {
		Files.writeString(directory.resolve("working.env"), "dotenv.probe.enabled=true\n");
		Files.writeString(directory.resolve("parent.env"), "dotenv.probe.parent=true\n");
		try (var production = start(Map.of())) {
			assertThat(production.getEnvironment().containsProperty("dotenv.probe.enabled")).isFalse();
			assertThat(production.getEnvironment().containsProperty("dotenv.probe.parent")).isFalse();
		}
		for (String profile : new String[]{"isolated", "local"}) {
			try (var other = start(Map.of("SPRING_PROFILES_ACTIVE", profile,
					"SPRING_CONFIG_LOCATION", "classpath:/application.yaml"))) {
				boolean local = profile.equals("local");
				assertThat(other.getEnvironment().containsProperty("dotenv.probe.enabled")).isEqualTo(local);
				assertThat(other.getEnvironment().containsProperty("dotenv.probe.parent")).isEqualTo(local);
			}
		}
	}

	@Test
	void acceptsSeparateLoopbackScraperWithMountedCredential() throws Exception {
		Path secret = Files.writeString(directory.resolve("scrape"), generated(32, true) + "\n");
		try (var app = start(Map.of("RESERVATION_OBSERVABILITY_ENABLED", "true",
				"RESERVATION_OBSERVABILITY_PORT", "9091", "RESERVATION_SCRAPE_PASSWORD_FILE", secret.toString()))) {
			assertThat(app.getEnvironment().getProperty("management.server.address")).isEqualTo("127.0.0.1");
		}
	}

	@Test
	void acceptsOnlyReadableClientKeyMaterialForEnabledKafka() throws Exception {
		Path store = directory.resolve("kafka.p12");
		String password = generated(24, true);
		Path keytool = Path.of(System.getProperty("java.home"), "bin", "keytool");
		var command = new ProcessBuilder(keytool.toString(), "-genkeypair", "-keyalg", "EC", "-alias", "reservation",
				"-dname", "CN=reservation", "-keystore", store.toString(), "-storetype", "PKCS12",
				"-storepass:env", "FIXTURE_KEYSTORE_PASSWORD", "-validity", "2")
				.redirectOutput(ProcessBuilder.Redirect.DISCARD).redirectError(ProcessBuilder.Redirect.DISCARD);
		command.environment().put("FIXTURE_KEYSTORE_PASSWORD", password);
		var process = command.start();
		try {
			assertThat(process.waitFor(20, TimeUnit.SECONDS)).isTrue();
			assertThat(process.exitValue()).isZero();
		} finally {
			if (process.isAlive()) process.destroyForcibly();
		}
		var settings = new HashMap<>(Map.of("RESERVATION_KAFKA_ENABLED", "true",
				"RESERVATION_KAFKA_OUTBOX_ENABLED", "true", "KAFKA_BOOTSTRAP_SERVERS", "broker.prod.internal:9093",
				"KAFKA_KEYSTORE_LOCATION", store.toUri().toString(), "KAFKA_KEYSTORE_PASSWORD", password));
		try (var app = start(settings)) {
			assertThat(app.getEnvironment().getProperty("spring.kafka.security.protocol")).isEqualTo("SSL");
			assertThat(app.getEnvironment().getProperty("spring.kafka.admin.auto-create")).isEqualTo("false");
		}
		settings.put("SPRING_KAFKA_PRODUCER_BOOTSTRAP_SERVERS", "localhost:9092");
		assertBadSettings(settings, "spring.kafka", "localhost:9092");
		settings.remove("SPRING_KAFKA_PRODUCER_BOOTSTRAP_SERVERS");
		settings.put("KAFKA_KEYSTORE_PASSWORD", "masked-invalid-probe-591");
		assertBadSettings(settings, "spring.kafka.ssl.key-store-location", "masked-invalid-probe-591");
	}

	@ParameterizedTest
	@MethodSource("invalidSettings")
	void rejectsInvalidEffectiveConfigWithoutEchoingIt(String variable, String input, String property) {
		assertBadSettings(Map.of(variable, input), property, input);
	}

	static Stream<Arguments> invalidSettings() {
		return Stream.of(
				Arguments.of("DB_URL", "", "spring.datasource.url"),
				Arguments.of("DB_URL", "jdbc:mysql://localhost:3307/reservation?sslMode=VERIFY_IDENTITY", "spring.datasource.url"),
				Arguments.of("DB_URL", "jdbc:mysql://db.prod.internal:3306/catalog?sslMode=REQUIRED", "spring.datasource.url"),
				Arguments.of("DB_URL", "jdbc:mysql://unsafe-credential-probe@db.prod.internal:3306/catalog?sslMode=VERIFY_IDENTITY",
						"spring.datasource.url"),
				Arguments.of("MYSQL_USER", "root", "spring.datasource.username"),
				Arguments.of("MYSQL_PASSWORD", "my-your-placeholder", "spring.datasource.password"),
				Arguments.of("SPRING_JPA_HIBERNATE_DDL_AUTO", "update", "spring.jpa.hibernate.ddl-auto"),
				Arguments.of("REDIS_HOST", "127.0.0.1", "spring.data.redis.host"),
				Arguments.of("REDIS_PORT", "invalid-port-probe", "spring.data.redis.port"),
				Arguments.of("REDIS_PASSWORD", "", "spring.data.redis.password"),
				Arguments.of("SPRING_DATA_REDIS_SSL_ENABLED", "false", "spring.data.redis.ssl.enabled"),
				Arguments.of("RESERVATION_KAFKA_ENABLED", "true", "spring.kafka.bootstrap-servers"),
				Arguments.of("RESERVATION_KAFKA_OUTBOX_ENABLED", "true", "reservation.kafka.outbox.enabled"),
				Arguments.of("JWT_SECRET", "invalid!base64-probe", "jwt.secret"),
				Arguments.of("JWT_SECRET", "YWJjZA==", "jwt.secret"),
				Arguments.of("JWT_SECRET", Base64.getEncoder().encodeToString("0123456789abcdef0123456789abcdef".getBytes()), "jwt.secret"),
				Arguments.of("JWT_ACCESS_TOKEN_EXPIRATION", "-9m", "jwt.access-token-expiration"),
				Arguments.of("JWT_REFRESH_TOKEN_EXPIRATION", "2m", "jwt.refresh-token-expiration"),
				Arguments.of("GOOGLE_CLIENT_SECRET", "your_google_client_secret", "spring.security.oauth2.client.registration.google.client-secret"),
				Arguments.of("OAUTH2_FRONTEND_BASE_URL", "http://localhost:5173", "reservation.oauth2.frontend-base-url"),
				Arguments.of("OAUTH2_API_ORIGIN", "https://api.prod.internal/path", "reservation.oauth2.api-origin"),
				Arguments.of("SPRING_SECURITY_OAUTH2_CLIENT_REGISTRATION_GOOGLE_REDIRECT_URI",
						"https://unexpected.prod.internal/login/oauth2/code/google",
						"spring.security.oauth2.client.registration.google.redirect-uri"),
				Arguments.of("SPRINGDOC_API_DOCS_ENABLED", "true", "springdoc.api-docs.enabled"),
				Arguments.of("MEDIA_STORAGE_ROOT", ".local/media", "reservation.media.root"),
				Arguments.of("RESERVATION_OBSERVABILITY_PORT", "9091", "management.server.port"),
				Arguments.of("RESERVATION_PRODUCTION_PROTECTED_FILES", "invalid-flag-probe", "reservation.production.protected-files"),
				Arguments.of("SPRING_CONFIG_IMPORT", "optional:file:unsafe-path-probe.env[.properties]", "spring.config.import"),
				Arguments.of("SPRING_PROFILES_ACTIVE", "production,isolated", "spring.profiles.active"));
	}

	private void assertBadSettings(Map<String, String> changes, String key, String rejected) {
		assertThatThrownBy(() -> {
			try (var ignored = start(changes)) {
				throw new AssertionError("Invalid settings started a context");
			}
		}).isInstanceOf(IllegalStateException.class).hasMessageStartingWith("Invalid production setting " + key + ":")
				.satisfies(failure -> {
					assertThat(failure.getCause()).isNull();
					if (rejected.length() > 4) assertThat(failure.getMessage()).doesNotContain(rejected);
				});
	}

	private ConfigurableApplicationContext start(Map<String, String> changes) {
		Map<String, Object> environment = new HashMap<>(Map.ofEntries(
				Map.entry("SPRING_PROFILES_ACTIVE", "production"),
				Map.entry("DB_URL", "jdbc:mysql://db.prod.internal:3306/catalog?sslMode=VERIFY_IDENTITY"),
				Map.entry("MYSQL_USER", "reservation_apps"), Map.entry("MYSQL_PASSWORD", generated(24, true)),
				Map.entry("REDIS_HOST", "cache.prod.internal"), Map.entry("REDIS_PORT", "6379"),
				Map.entry("REDIS_USERNAME", "reservation_apps"), Map.entry("REDIS_PASSWORD", generated(24, true)),
				Map.entry("RESERVATION_KAFKA_ENABLED", "false"), Map.entry("RESERVATION_KAFKA_OUTBOX_ENABLED", "false"),
				Map.entry("JWT_SECRET", generated(32, false)), Map.entry("GOOGLE_CLIENT_ID", "120-abcf7.apps.googleusercontent.com"),
				Map.entry("GOOGLE_CLIENT_SECRET", generated(24, true)),
				Map.entry("OAUTH2_FRONTEND_BASE_URL", "https://booking.prod.internal"),
				Map.entry("OAUTH2_API_ORIGIN", "https://api.prod.internal"),
				Map.entry("MEDIA_STORAGE_ROOT", directory.toString())));
		environment.putAll(changes);
		var env = new StandardEnvironment();
		env.getPropertySources().replace(StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME,
				new SystemEnvironmentPropertySource("systemEnvironment", environment));
		env.getPropertySources().replace(StandardEnvironment.SYSTEM_PROPERTIES_PROPERTY_SOURCE_NAME,
				new MapPropertySource("systemProperties", Map.of()));
		// The rest of the suite has its own same-named application.yaml; load the packaged inputs here.
		var loader = new DefaultResourceLoader() {
			@Override
			public Resource getResource(String location) {
				if (location.equals("file:.env")) return new FileSystemResource(directory.resolve("working.env"));
				if (location.equals("file:../.env")) return new FileSystemResource(directory.resolve("parent.env"));
				if (location.startsWith("classpath:/application")) {
					return new FileSystemResource(Path.of("src/main/resources", location.substring("classpath:/".length())));
				}
				return super.getResource(location);
			}
		};
		var app = new SpringApplication(loader, EmptySource.class);
		app.setWebApplicationType(WebApplicationType.NONE);
		app.setEnvironment(env);
		app.setLogStartupInfo(false);
		app.setRegisterShutdownHook(false);
		return app.run();
	}

	private static String generated(int length, boolean url) {
		byte[] bytes = new byte[length];
		new SecureRandom().nextBytes(bytes);
		return (url ? Base64.getUrlEncoder().withoutPadding() : Base64.getEncoder()).encodeToString(bytes);
	}

	static class EmptySource {
	}
}
