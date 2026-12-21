package junsik.reservation.config;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.security.cert.X509Certificate;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

import org.springframework.core.env.ConfigurableEnvironment;
import org.springframework.core.env.EnumerablePropertySource;

/** Strict, Linux-only deployment contract for the root-managed container mounts. */
final class ProtectedProductionSecrets {

	static final String ENABLED = "reservation.production.protected-files";
	static final Path RUNTIME = Path.of("/run/secrets/reservation");
	static final Path TLS = Path.of("/run/tls");
	static final Path SCRAPE = Path.of("/run/secrets/observability");
	private static final int RUNTIME_ID = 10001;
	private static final Map<String, String> SECRETS = Map.of(
			"MYSQL_PASSWORD", "spring.datasource.password",
			"REDIS_PASSWORD", "spring.data.redis.password",
			"JWT_SECRET", "jwt.secret",
			"GOOGLE_CLIENT_SECRET", "spring.security.oauth2.client.registration.google.client-secret",
			"KAFKA_KEYSTORE_PASSWORD", "spring.kafka.ssl.key-store-password");
	private static final Set<String> PROCESS_SOURCES = Set.of("systemEnvironment", "systemProperties", "commandLineArgs", "spring.application.json");

	private ProtectedProductionSecrets() { }

	static void validate(ConfigurableEnvironment env) {
		try {
			String process = Files.readString(Path.of("/proc/self/status"));
			require(process.matches("(?s).*\nUid:\\s+10001\\s+10001\\s+10001\\s+10001\\n.*")
					&& process.matches("(?s).*\nGid:\\s+10001\\s+10001\\s+10001\\s+10001\\n.*"),
					"run the protected-file check as UID/GID 10001");
		} catch (IOException | SecurityException ignored) {
			throw invalid("run protected-file checks in the Linux runtime container");
		}
		boolean kafka = env.getProperty("reservation.kafka.enabled", "true").equals("true");
		boolean observability = env.getProperty("reservation.observability.enabled", "false").equals("true");
		Set<String> required = new HashSet<>(SECRETS.keySet());
		if (!kafka) required.remove("KAFKA_KEYSTORE_PASSWORD");
		Set<String> allowed = new HashSet<>(required);
		allowed.add("GOOGLE_CLIENT_ID"); // public identifier; can instead be supplied as a setting
		checkTree(RUNTIME, required, allowed);
		Set<String> blocked = new HashSet<>();
		SECRETS.forEach((variable, property) -> { blocked.add(normalize(variable)); blocked.add(normalize(property)); });
		blocked.add(normalize("spring.kafka.ssl.key-password"));
		blocked.add(normalize("spring.datasource.hikari.password"));
		blocked.add(normalize("spring.datasource.hikari.username"));
		blocked.add(normalize("reservation.observability.scrape-password"));
		blocked.add(normalize("RESERVATION_SCRAPE_PASSWORD"));
		for (var source : env.getPropertySources()) {
			if (PROCESS_SOURCES.contains(source.getName()) && source instanceof EnumerablePropertySource<?> enumerable) {
				for (String name : enumerable.getPropertyNames()) {
					String normalized = normalize(name);
					require(!blocked.contains(normalized) && !normalized.startsWith("migrationdb")
								&& !(normalized.startsWith("springkafka") && normalized.endsWith("password"))
								&& !normalized.startsWith("springdatasourcehikaridatasourceproperties")
								&& !normalized.startsWith("gfsecurityadminpassword") && !normalized.startsWith("springflyway"),
							"remove inline credentials and separate migration/Grafana settings from runtime");
				}
			}
		}
		Set<String> values = new HashSet<>();
		for (String variable : required) {
			try {
				String content = Files.readString(RUNTIME.resolve(variable));
				require(!content.isBlank() && content.equals(content.strip())
						&& content.equals(env.getProperty(SECRETS.get(variable))),
						"check protected secret contents and remove setting overrides");
				require(values.add(content), "use distinct credentials for each runtime purpose");
				if (variable.equals("KAFKA_KEYSTORE_PASSWORD")) {
					require(content.equals(env.getProperty("spring.kafka.ssl.key-password")), "use the protected Kafka key password");
				}
			} catch (IOException | IllegalArgumentException ignored) {
				throw invalid("read the protected runtime secret files");
			}
		}
		Set<String> tlsFiles = kafka ? Set.of("truststore.jks", "reservation-kafka.p12") : Set.of("truststore.jks");
		checkTree(TLS, tlsFiles, tlsFiles);
		require(!kafka || "file:/run/tls/reservation-kafka.p12".equals(env.getProperty("spring.kafka.ssl.key-store-location")),
				"use the protected Kafka PKCS12 path");
		checkTrustStore();
		if (observability) {
			checkTree(SCRAPE, Set.of("scrape-password"), Set.of("scrape-password"));
			require(SCRAPE.resolve("scrape-password").toString().equals(env.getProperty("reservation.observability.scrape-password-file")),
					"use the separately protected scrape credential file");
			try {
				require(!values.contains(Files.readString(SCRAPE.resolve("scrape-password")).strip()),
						"use a distinct scrape credential");
			} catch (IOException ignored) {
				throw invalid("read the protected scrape credential");
			}
		}
	}

	private static void checkTree(Path directory, Set<String> required, Set<String> allowed) {
		try {
			checkMode(directory, true, 0550);
			require(Files.getFileStore(directory).isReadOnly(), "mount protected directories read-only");
			Set<String> names = new HashSet<>();
			try (var files = Files.list(directory)) {
				for (Path file : files.toList()) {
					String name = file.getFileName().toString();
					require(allowed.contains(name), "remove unexpected files from the protected role-specific directory");
					checkMode(file, false, 0440);
					names.add(name);
				}
			}
			require(names.containsAll(required), "mount every required role-specific file");
		} catch (IOException | UnsupportedOperationException | SecurityException ignored) {
			throw invalid("mount readable protected role-specific directories on Linux");
		}
	}

	private static void checkMode(Path path, boolean directory, int mode) throws IOException {
		var attributes = Files.readAttributes(path, "unix:uid,gid,mode", LinkOption.NOFOLLOW_LINKS);
		boolean type = directory ? Files.isDirectory(path, LinkOption.NOFOLLOW_LINKS) : Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS);
		require(type && (Integer) attributes.get("uid") == 0 && (Integer) attributes.get("gid") == RUNTIME_ID
				&& ((Integer) attributes.get("mode") & 07777) == mode && Files.isReadable(path) && !Files.isWritable(path),
				"require root:10001 ownership, directory 0550 and regular file 0440, without links");
	}

	private static void checkTrustStore() {
		require(TLS.resolve("truststore.jks").toString().equals(System.getProperty("javax.net.ssl.trustStore"))
				&& "JKS".equals(System.getProperty("javax.net.ssl.trustStoreType"))
				&& "changeit".equals(System.getProperty("javax.net.ssl.trustStorePassword")),
				"configure the protected CA-only JKS truststore (public integrity password)");
		try (var input = Files.newInputStream(TLS.resolve("truststore.jks"))) {
			var store = KeyStore.getInstance("JKS");
			store.load(input, "changeit".toCharArray());
			require(store.size() > 0, "provide the approved CA trust chain");
			for (var aliases = store.aliases(); aliases.hasMoreElements();) {
				String alias = aliases.nextElement();
				require(store.isCertificateEntry(alias) && store.getCertificate(alias) instanceof X509Certificate,
						"truststore must contain CA certificates only, no private keys");
				X509Certificate certificate = (X509Certificate) store.getCertificate(alias);
				certificate.checkValidity();
				require(certificate.getBasicConstraints() >= 0, "truststore must contain valid CA certificates only");
			}
		} catch (GeneralSecurityException | IOException ignored) {
			throw invalid("verify the CA-only truststore format and certificate validity");
		}
	}

	private static String normalize(String key) {
		return key.toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9]", "");
	}

	private static void require(boolean condition, String action) {
		if (!condition) throw invalid(action);
	}

	private static IllegalStateException invalid(String action) {
		return new IllegalStateException("Invalid production setting " + ENABLED + ": " + action);
	}
}
