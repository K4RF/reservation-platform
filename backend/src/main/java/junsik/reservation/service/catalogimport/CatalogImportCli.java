package junsik.reservation.service.catalogimport;

import java.nio.file.Path;
import java.sql.DriverManager;
import java.util.Set;

import org.springframework.boot.builder.SpringApplicationBuilder;

import junsik.reservation.BackendApplication;
import tools.jackson.databind.ObjectMapper;

/** Only the isolated runner can supply the V5 fixture token; production has no live entry point. */
public final class CatalogImportCli {
	private CatalogImportCli() { }

	public static void main(String[] args) {
		int exit = 0;
		try {
			String command = args.length == 0 ? "" : args[0];
			boolean pilot = Set.of("pilot-plan", "pilot-apply").contains(command);
			boolean plan = args.length == 2 && Set.of("plan", "pilot-plan").contains(command);
			boolean apply = (args.length == 3 || args.length == 4) && Set.of("apply", "pilot-apply").contains(command) &&
					CatalogImportManifest.hash(args[2]);
			CatalogImportManifest.check(plan || apply, "expected-plan-or-apply");
			String token = System.getenv("CATALOG_IMPORT_FIXTURE_TOKEN");
			String url = System.getenv("DB_URL");
			CatalogImportManifest.check(token != null && token.matches("[a-f0-9]{32}") && url != null &&
					url.matches("jdbc:mysql://127[.]0[.]0[.]1:[1-9][0-9]{3,4}/reservation_integration"),
					"isolated-import-scope-required");
			try (var connection = DriverManager.getConnection(url, System.getenv("MYSQL_USER"), System.getenv("MYSQL_PASSWORD"))) {
				CatalogImportService.verifyScope(connection, token);
			}
			var plain = new ObjectMapper();
			var manifest = pilot
					? CatalogImportManifest.loadLiteApiPilot(Path.of(args[1]), plain, System.getenv("CATALOG_LITEAPI_PILOT_SHA256"))
					: CatalogImportManifest.load(Path.of(args[1]), plain);
			// A loopback-only, short-lived context reuses the exact JPA/cache/Media transaction contract.
			try (var context = new SpringApplicationBuilder(BackendApplication.class).logStartupInfo(false).run(
					"--server.address=127.0.0.1", "--server.port=0", "--spring.profiles.active=schema-managed",
					"--spring.main.banner-mode=off", "--logging.level.root=OFF", "--spring.jpa.hibernate.ddl-auto=validate",
					"--reservation.kafka.enabled=false", "--reservation.kafka.outbox.enabled=false",
					"--reservation.media.cleanup-scheduling-enabled=false",
					"--reservation.idempotency.cleanup-enabled=false")) {
				var service = context.getBean(CatalogImportService.class);
				if (plan) System.out.println(plain.writeValueAsString(service.plan(manifest, token)));
				else {
					int steps = args.length == 4 ? Integer.parseInt(args[3]) : CatalogImportManifest.MAX_ROWS;
					var result = service.apply(manifest, token, args[2], steps);
					System.out.println(plain.writeValueAsString(result));
					if (!result.complete()) exit = 2;
				}
			}
		} catch (Exception failure) {
			var safeErrors = Set.of("isolated-import-scope-required", "stale-revision", "different-manifest-for-revision",
					"resume-existing-revision", "catalog-import-busy", "stale-plan", "dataset-hash", "media-hash",
					"review-version", "dataset-version", "expected-plan-or-apply", "pilot-scope", "pilot-manifest",
					"pilot-dataset", "pilot-row-count", "pilot-stay", "pilot-room");
			System.err.println(safeErrors.contains(String.valueOf(failure.getMessage())) ?
					failure.getMessage() : "catalog-import-refused");
			exit = 1;
		}
		if (exit != 0) System.exit(exit);
	}
}
