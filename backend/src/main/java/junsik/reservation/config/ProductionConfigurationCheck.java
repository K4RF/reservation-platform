package junsik.reservation.config;

import java.io.IOException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.time.Duration;
import java.util.Arrays;
import java.util.Base64;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

import org.springframework.boot.EnvironmentPostProcessor;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.context.config.ConfigDataEnvironmentPostProcessor;
import org.springframework.boot.context.properties.bind.Bindable;
import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.boot.convert.DurationStyle;
import org.springframework.boot.kafka.autoconfigure.KafkaProperties;
import org.springframework.core.Ordered;
import org.springframework.core.env.ConfigurableEnvironment;
import org.springframework.core.env.MapPropertySource;

/** Validate the effective production settings before connection factories or application beans exist. */
public final class ProductionConfigurationCheck implements EnvironmentPostProcessor, Ordered {
	private static final String PACKAGED = "productionPackagedConfiguration";
	private static final String JDBC = "spring.datasource.";
	private static final String REDIS = "spring.data.redis.";
	private static final String KAFKA = "spring.kafka.";
	private static final String GOOGLE = "spring.security.oauth2.client.registration.google.";
	private static final String OBS = "reservation.observability.";
	private static final Pattern DNS_NAME = Pattern.compile(
			"(?i)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z][a-z0-9-]{0,62}");
	private static final Pattern PLACEHOLDER = Pattern.compile(
			"(?i)(?:^|[-_ ])(?:your|replace|changeme|change[-_]?me|placeholder|example|sample|dummy|"
					+ "test|password|secret|development|local)(?:$|[-_ ])");

	/** Run before ConfigData: do not discover a working directory's application files in production. */
	public static final class PackagedConfiguration implements EnvironmentPostProcessor, Ordered {
		@Override
		public int getOrder() {
			return ConfigDataEnvironmentPostProcessor.ORDER - 1;
		}

		@Override
		public void postProcessEnvironment(ConfigurableEnvironment env, SpringApplication application) {
			// Active profiles are finalized by ConfigData; inspect its actual early input.
			var profiles = Binder.get(env).bind("spring.profiles.active", Bindable.listOf(String.class))
					.orElse(List.of());
			if (!profiles.contains("production")) return;

			var check = new ProductionConfigurationCheck(env);
			check.absent("spring.config.import", "spring.config.name", "spring.config.additional-location");
			String location = check.value("spring.config.location");
			require(location.isEmpty() || location.equals("classpath:/application.yaml"),
					"spring.config.location", "use the packaged application.yaml");
			env.getPropertySources().addFirst(new MapPropertySource(PACKAGED,
					Map.of("spring.config.location", "classpath:/application.yaml")));
		}
	}

	private final ConfigurableEnvironment env;

	public ProductionConfigurationCheck() {
		this.env = null; // Spring Boot entry point; create one bound validator per startup.
	}

	private ProductionConfigurationCheck(ConfigurableEnvironment env) {
		this.env = env;
	}

	@Override
	public int getOrder() {
		return ConfigDataEnvironmentPostProcessor.ORDER + 1;
	}

	@Override
	public void postProcessEnvironment(ConfigurableEnvironment environment, SpringApplication application) {
		if (!environment.matchesProfiles("production")) return;

		require(environment.getPropertySources().contains(PACKAGED), "spring.profiles.active",
				"activate production explicitly from the process environment");
		for (String profile : environment.getActiveProfiles()) {
			require(Set.of("production", "schema-managed").contains(profile), "spring.profiles.active",
					"production cannot be combined with local, test or isolated profiles");
		}
		var check = new ProductionConfigurationCheck(environment);
		check.database();
		check.redis();
		check.kafka();
		check.identity();
		check.media();
		check.management();
		if (check.flag(ProtectedProductionSecrets.ENABLED)) ProtectedProductionSecrets.validate(environment);
	}

	private void database() {
		String url = value(JDBC + "url");
		require(url.startsWith("jdbc:mysql://"), JDBC + "url", "set DB_URL to a MySQL TLS URL");
		URI target = uri(JDBC + "url", url.substring("jdbc:".length()));
		require(dns(target.getHost()) && validPort(target.getPort()) && target.getRawUserInfo() == null
						&& target.getRawFragment() == null && target.getRawPath().matches("/[A-Za-z0-9_]+")
						&& "sslMode=VERIFY_IDENTITY".equals(target.getRawQuery()),
				JDBC + "url", "use a DNS host, explicit port and schema, and only sslMode=VERIFY_IDENTITY");
		String username = required(JDBC + "username");
		require(!Set.of("root", "sa", "mysql", "reservation", "admin").contains(username.toLowerCase(Locale.ROOT)),
				JDBC + "username", "use a dedicated application DML account");
		required(JDBC + "password");
		expect("spring.jpa.hibernate.ddl-auto", "validate");
		expect("spring.sql.init.mode", "never");
		absent("spring.jpa.properties.hibernate.hbm2ddl.auto",
				"spring.jpa.properties.jakarta.persistence.schema-generation.database.action",
				"spring.datasource.hikari.jdbc-url", "spring.datasource.jndi-name");
	}

	private void redis() {
		require(dns(value(REDIS + "host")), REDIS + "host", "set a non-development DNS hostname");
		require(validPort(number(REDIS + "port")), REDIS + "port", "set a TLS listener port");
		String username = required(REDIS + "username");
		require(!"default".equalsIgnoreCase(username), REDIS + "username", "set a dedicated ACL user");
		required(REDIS + "password");
		expect(REDIS + "ssl.enabled", "true");
		absent(REDIS + "url", REDIS + "ssl.bundle", REDIS + "cluster.nodes", REDIS + "sentinel.master");
	}

	private void kafka() {
		boolean enabled = flag("reservation.kafka.enabled");
		expect(KAFKA + "admin.auto-create", "false");
		expect(KAFKA + "listener.auto-startup", Boolean.toString(enabled));
		if (!enabled) {
			require(!flag("reservation.kafka.outbox.enabled"), "reservation.kafka.outbox.enabled",
					"disable the outbox explicitly when disabling Kafka");
			return;
		}
		var brokers = Arrays.stream(value(KAFKA + "bootstrap-servers").split(",", -1)).map(String::strip).toList();
		for (String broker : brokers) {
			URI target = uri(KAFKA + "bootstrap-servers", "tls://" + broker);
			require(dns(target.getHost()) && validPort(target.getPort())
							&& (target.getHost() + ":" + target.getPort()).equalsIgnoreCase(target.getRawAuthority())
							&& target.getRawPath().isEmpty() && target.getRawQuery() == null && target.getRawFragment() == null,
					KAFKA + "bootstrap-servers", "use a list of DNS host:port entries");
		}
		expect(KAFKA + "security.protocol", "SSL");
		expect(KAFKA + "properties.ssl.endpoint.identification.algorithm", "https");
		expect(KAFKA + "ssl.key-store-type", "PKCS12");
		String location = value(KAFKA + "ssl.key-store-location");
		require(location.startsWith("file:"), KAFKA + "ssl.key-store-location", "use an absolute PKCS12 file URI");
		String fileKey = KAFKA + "ssl.key-store-location";
		Path file;
		try {
			file = absoluteFile(fileKey, Path.of(URI.create(location)).toString(), false);
		} catch (IllegalArgumentException ignored) {
			throw invalid(fileKey, "use an absolute PKCS12 file URI");
		}
		String storePassword = required(KAFKA + "ssl.key-store-password");
		String keyPassword = required(KAFKA + "ssl.key-password");
		checkKafkaClients(brokers, file, storePassword, keyPassword);
		checkKafkaKeyStore(file, storePassword, keyPassword);
	}

	private void checkKafkaClients(List<String> brokers, Path file, String storePassword, String keyPassword) {
		List<Map<String, Object>> settings;
		try {
			var kafka = Binder.get(env).bind("spring.kafka", KafkaProperties.class).get();
			settings = List.of(kafka.buildProducerProperties(), kafka.buildConsumerProperties(), kafka.buildAdminProperties());
		} catch (RuntimeException ignored) {
			throw invalid("spring.kafka", "verify the common broker and TLS properties");
		}
		for (var client : settings) {
			require(brokers.equals(client.get("bootstrap.servers")) && "SSL".equals(client.get("security.protocol"))
							&& "https".equals(client.get("ssl.endpoint.identification.algorithm"))
							&& "PKCS12".equals(client.get("ssl.keystore.type"))
							&& sameFile(file, client.get("ssl.keystore.location"))
							&& storePassword.equals(client.get("ssl.keystore.password"))
							&& keyPassword.equals(client.get("ssl.key.password"))
							&& !client.containsKey("ssl.engine.factory.class"),
					"spring.kafka", "use the common brokers and verified mTLS; remove per-client overrides");
			if (flag(ProtectedProductionSecrets.ENABLED)) {
				require(!client.containsKey("ssl.truststore.location") && !client.containsKey("ssl.truststore.certificates")
							&& !client.containsKey("ssl.truststore.password"), "spring.kafka",
						"use the protected JVM truststore, not per-client trust material");
			}
		}
	}

	private static boolean sameFile(Path expected, Object input) {
		try {
			return input instanceof String path && Files.isSameFile(expected, Path.of(path));
		} catch (IOException | IllegalArgumentException ignored) {
			return false;
		}
	}

	private static void checkKafkaKeyStore(Path file, String storePassword, String keyPassword) {
		try (var input = Files.newInputStream(file)) {
			var store = KeyStore.getInstance("PKCS12");
			store.load(input, storePassword.toCharArray());
			for (var aliases = store.aliases(); aliases.hasMoreElements();) {
				String alias = aliases.nextElement();
				if (store.getKey(alias, keyPassword.toCharArray()) instanceof PrivateKey
						&& store.getCertificate(alias) instanceof java.security.cert.X509Certificate certificate) {
					certificate.checkValidity();
					return;
				}
			}
		} catch (IOException | GeneralSecurityException ignored) {
			// Wrong passwords and malformed key material share a value-free diagnostic.
		}
		throw invalid(KAFKA + "ssl.key-store-location", "check PKCS12, certificate validity and key-store/key passwords");
	}

	private void identity() {
		String secret = required("jwt.secret");
		byte[] bytes;
		try {
			bytes = Base64.getDecoder().decode(secret);
		} catch (IllegalArgumentException ignored) {
			throw invalid("jwt.secret", "use standard Base64 for at least 32 random bytes");
		}
		String text = new String(bytes, StandardCharsets.US_ASCII);
		boolean developmentKey = text.matches("[ -~]+")
				&& (placeholder(text) || text.startsWith("0123456789abcdef"));
		require(bytes.length >= 32 && !developmentKey && distinctBytes(bytes) >= 8,
				"jwt.secret", "use standard Base64 for at least 32 random bytes, not a development key");
		Duration access = duration("jwt.access-token-expiration");
		require(duration("jwt.refresh-token-expiration").compareTo(access) > 0, "jwt.refresh-token-expiration",
				"set a positive duration greater than the access lifetime");
		require(required(GOOGLE + "client-id").matches("[0-9]+-[A-Za-z0-9_-]+\\.apps\\.googleusercontent\\.com"),
				GOOGLE + "client-id", "set a Google OAuth web client ID");
		require(required(GOOGLE + "client-secret").matches("[A-Za-z0-9_-]{16,128}"),
				GOOGLE + "client-secret", "set a Google OAuth client secret");
		httpsOrigin("reservation.oauth2.frontend-base-url", true);
		String apiOrigin = httpsOrigin("reservation.oauth2.api-origin", false);
		expect(GOOGLE + "redirect-uri", apiOrigin + "/login/oauth2/code/google",
				"use the configured public API origin for the Google callback");
		expect("reservation.security.production-boundary", "true");
		expect("server.forward-headers-strategy", "none");
		expect("server.servlet.session.tracking-modes", "cookie");
		expect("server.servlet.session.cookie.name", "__Host-reservation-oauth");
		expect("server.servlet.session.cookie.path", "/");
		expect("server.servlet.session.cookie.secure", "true");
		expect("server.servlet.session.cookie.http-only", "true");
		expect("server.servlet.session.cookie.same-site", "lax");
		absent("server.servlet.session.cookie.domain");
		expect("springdoc.api-docs.enabled", "false");
		expect("springdoc.swagger-ui.enabled", "false");
	}

	private String httpsOrigin(String key, boolean allowTrailingSlash) {
		URI origin = uri(key, value(key));
		require("https".equals(origin.getScheme()) && dns(origin.getHost()) && origin.getUserInfo() == null
						&& (origin.getPort() == -1 || validPort(origin.getPort()))
						&& (origin.getRawPath().isEmpty() || (allowTrailingSlash && "/".equals(origin.getRawPath())))
						&& origin.getRawQuery() == null && origin.getRawFragment() == null,
				key, "use a non-development HTTPS origin (no credentials, path, query or fragment)");
		return origin.toString();
	}

	private void media() {
		var path = absoluteFile("reservation.media.root", value("reservation.media.root"), true);
		require(Files.isWritable(path), "reservation.media.root", "mount a writable persistent directory");
	}

	private void management() {
		String port = "management.server.port";
		expect(OBS + "mysql.enabled", "false"); // Collector currently targets only the isolated runner's MySQL.
		if (!flag(OBS + "enabled")) {
			expect(port, "-1");
			return;
		}
		int management = number(port);
		require(validPort(management) && management != number("server.port", "8080"),
				port, "set a separate loopback port for the dedicated scraper");
		expect("management.server.address", "127.0.0.1");
		expect("management.endpoints.access.default", "none");
		expect("management.endpoints.access.max-permitted", "read-only");
		expect("management.endpoints.jmx.exposure.exclude", "*");
		expect("management.endpoints.web.exposure.include", "health,prometheus");
		absent(OBS + "scrape-password");
		String key = OBS + "scrape-password-file";
		Path path = absoluteFile(key, value(key), false);
		try {
			String password = Files.readString(path).strip();
			require(password.matches("[A-Za-z0-9_-]{32,128}") && !placeholder(password),
					key, "mount the dedicated random base64url scraper credential");
		} catch (IOException ignored) {
			throw invalid(key, "mount a readable scraper credential file");
		}
	}

	private static Path absoluteFile(String key, String location, boolean directory) {
		try {
			Path path = Path.of(location);
			if (path.isAbsolute()) {
				Path real = path.toRealPath();
				boolean local = false;
				for (Path segment : real) local |= segment.toString().equalsIgnoreCase(".local");
				if (!local && real.getParent() != null && (directory ? Files.isDirectory(real)
						: Files.isRegularFile(real) && Files.isReadable(real))) return real;
			}
		} catch (IOException | IllegalArgumentException ignored) {
			// Never attach exceptions containing paths or input strings to the startup failure.
		}
		throw invalid(key, directory ? "mount an existing absolute persistent directory"
				: "mount a readable file at an absolute path");
	}

	private String value(String key) {
		try {
			return env.getProperty(key, "");
		} catch (IllegalArgumentException ignored) {
			throw invalid(key, "resolve the configured setting");
		}
	}

	private String required(String key) {
		String candidate = value(key);
		require(!placeholder(candidate), key, "supply a real value from the deployment environment or secret file");
		return candidate;
	}

	private void expect(String key, String expected) {
		expect(key, expected, "set the required production value: " + expected);
	}

	private void expect(String key, String expected, String action) {
		require(value(key).equals(expected), key, action);
	}

	private void absent(String... keys) {
		for (String key : keys) require(value(key).isBlank(), key, "remove this override in production");
	}

	private boolean flag(String key) {
		String flag = value(key);
		require(Set.of("true", "false").contains(flag), key, "set true or false");
		return "true".equals(flag);
	}

	private int number(String key) {
		return number(key, "");
	}

	private int number(String key, String fallback) {
		try {
			String number = value(key);
			return Integer.parseInt(number.isEmpty() ? fallback : number);
		} catch (NumberFormatException ignored) {
			throw invalid(key, "supply an integer");
		}
	}

	private Duration duration(String key) {
		Duration result;
		try {
			result = DurationStyle.detectAndParse(value(key));
		} catch (IllegalArgumentException ignored) {
			throw invalid(key, "set a positive duration such as 30m");
		}
		require(!result.isNegative() && !result.isZero(), key, "set a positive duration");
		return result;
	}

	private static URI uri(String key, String input) {
		try {
			return URI.create(input);
		} catch (IllegalArgumentException ignored) {
			throw invalid(key, "correct the URL or endpoint format");
		}
	}

	private static boolean dns(String host) {
		if (host == null || host.length() > 253 || !DNS_NAME.matcher(host).matches()) return false;
		String name = host.toLowerCase(Locale.ROOT);
		return !name.startsWith("localhost.") && !name.startsWith("example.")
				&& !Set.of("localhost", "local", "example", "invalid", "test")
				.contains(name.substring(name.lastIndexOf('.') + 1));
	}

	private static boolean validPort(int port) {
		return port > 0 && port <= 65535;
	}

	private static boolean placeholder(String raw) {
		return raw.isBlank() || !raw.equals(raw.strip()) || raw.startsWith("<") || raw.contains("${")
				|| raw.chars().anyMatch(Character::isISOControl) || PLACEHOLDER.matcher(raw).find();
	}

	private static int distinctBytes(byte[] bytes) {
		var distinct = new java.util.HashSet<Byte>();
		for (byte value : bytes) distinct.add(value);
		return distinct.size();
	}

	private static void require(boolean condition, String key, String action) {
		if (!condition) throw invalid(key, action);
	}

	private static IllegalStateException invalid(String key, String action) {
		return new IllegalStateException("Invalid production setting " + key + ": " + action);
	}
}
