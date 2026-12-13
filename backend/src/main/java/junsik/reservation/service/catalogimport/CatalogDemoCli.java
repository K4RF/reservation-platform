package junsik.reservation.service.catalogimport;

import static junsik.reservation.service.catalogimport.CatalogImportManifest.check;

import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.time.Clock;
import java.util.Set;

import tools.jackson.databind.ObjectMapper;

/** Manual command for the disposable #398 fixture, never called at application startup. */
public final class CatalogDemoCli {
	private CatalogDemoCli() { }

	public static void main(String[] args) {
		try {
			String command = args.length == 0 ? "" : args[0];
			boolean pilot = Set.of("pilot-plan", "pilot-apply").contains(command);
			boolean plan = args.length == 3 && Set.of("plan", "pilot-plan").contains(command);
			boolean apply = args.length == 4 && Set.of("apply", "pilot-apply").contains(command) && CatalogImportManifest.hash(args[3]);
			check(plan || apply, "expected-plan-or-apply");
			String token = System.getenv("CATALOG_IMPORT_FIXTURE_TOKEN");
			String url = System.getenv("DB_URL");
			check(token != null && token.matches("[a-f0-9]{32}") && url != null &&
					url.matches("jdbc:mysql://127[.]0[.]0[.]1:[1-9][0-9]{3,4}/reservation_integration"),
					"isolated-import-scope-required");
			var json = new ObjectMapper();
			try (var db = DriverManager.getConnection(url, System.getenv("MYSQL_USER"), System.getenv("MYSQL_PASSWORD"))) {
				CatalogImportService.verifyScope(db, token);
				var review = pilot
						? CatalogDemoReview.loadLiteApiPilot(Path.of(args[1]), Path.of(args[2]), json, System.getenv("CATALOG_LITEAPI_PILOT_SHA256"))
						: CatalogDemoReview.load(Path.of(args[1]), Path.of(args[2]), json);
				db.setTransactionIsolation(apply ? Connection.TRANSACTION_READ_COMMITTED : Connection.TRANSACTION_REPEATABLE_READ);
				db.setReadOnly(plan);
				if (apply) check(CatalogImportService.lock(db, true), "catalog-import-busy");
				db.setAutoCommit(false);
				try {
					var result = CatalogDemoPreparation.plan(db, review, Clock.systemUTC(), apply);
					if (apply) {
						check(result.planHash().equals(args[3]), "stale-plan");
						CatalogDemoPreparation.apply(db, review, result);
						db.commit();
					} else db.rollback();
					System.out.println(json.writeValueAsString(result));
				} catch (Exception failure) {
					db.rollback();
					throw failure;
				}
				// Closing the dedicated connection releases the import/initialization advisory lock.
			}
		} catch (Exception failure) {
			var safe = Set.of("expected-plan-or-apply", "isolated-import-scope-required", "invalid-demo-review",
					"unverified-demo-room", "missing-operating-facts", "outside-demo-window", "stale-import-review",
				"stale-room-facts", "occupied-date-missing-inventory", "catalog-import-busy", "stale-plan", "demo-schema-required");
			String error = String.valueOf(failure.getMessage());
			System.err.println(safe.contains(error) ? error : "catalog-demo-refused");
			System.exit(1);
		}
	}
}
