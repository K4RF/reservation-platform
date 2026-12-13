package junsik.reservation.service.catalogimport;

import static junsik.reservation.service.catalogimport.CatalogImportManifest.check;

import java.io.IOException;
import java.math.BigDecimal;
import java.nio.file.Path;
import java.time.Clock;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneId;
import java.util.Set;

import junsik.reservation.enums.MediaOwnerType;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** Deliberately separate from source prices: all amounts supplied here are simulated KRW. */
record CatalogDemoReview(String sha256, CatalogImportManifest source, String provider, String externalKey,
		ZoneId zone, LocalTime checkIn, LocalTime checkOut, BigDecimal basePrice, BigDecimal dailyPrice,
		int quantity, LocalDate firstNight, LocalDate endExclusive, boolean bookingPolicy) {
	static final int HORIZON = 180;
	private static final Set<String> FIELDS = Set.of("version", "classification", "roomKey", "basePrice",
			"dailyPrice", "quantity", "firstNight", "nights", "bookingPolicy");

	static CatalogDemoReview load(Path sourcePath, Path demoPath, ObjectMapper json) throws IOException {
		return load(CatalogImportManifest.load(sourcePath, json), demoPath, json, false);
	}

	static CatalogDemoReview loadLiteApiPilot(Path sourcePath, Path demoPath, ObjectMapper json, String expectedHash) throws IOException {
		return load(CatalogImportManifest.loadLiteApiPilot(sourcePath, json, expectedHash), demoPath, json, true);
	}

	private static CatalogDemoReview load(CatalogImportManifest source, Path demoPath, ObjectMapper json, boolean pilot) throws IOException {
		var bytes = CatalogImportManifest.read(demoPath, 4096);
		var doc = json.readTree(bytes);
		check(doc != null && doc.isObject() && doc.size() == FIELDS.size() && doc.propertyNames().containsAll(FIELDS)
				&& doc.path("version").isInt()
				&& doc.path("version").intValue() == 1 && (pilot ? "liteapi-isolated-demo" : "synthetic-demo").equals(doc.path("classification").asString())
				&& doc.path("bookingPolicy").isBoolean(), "invalid-demo-review");
		var key = doc.path("roomKey");
		check(key.isArray() && key.size() == 3, "invalid-demo-review");
		for (var part : key) check(part.isString() && part.asString().matches("[A-Za-z0-9][A-Za-z0-9_-]{0,63}"), "invalid-demo-review");
		String provider = key.get(0).asString();
		String externalKey = key.get(1).asString() + "/" + key.get(2).asString();
		var room = requireValid(source, new CatalogImportManifest.Key(provider, MediaOwnerType.ROOM, externalKey));
		var stay = requireValid(source, room.parent());
		var fields = stay.fields();
		String zone = fields.path("timeZone").asString();
		String in = fields.path("checkInTime").asString();
		String out = fields.path("checkOutTime").asString();
		check(ZoneId.getAvailableZoneIds().contains(zone) && in.matches("[0-9]{2}:[0-9]{2}:[0-9]{2}")
				&& out.matches("[0-9]{2}:[0-9]{2}:[0-9]{2}") && !in.equals(out), "missing-operating-facts");
		var first = LocalDate.parse(doc.path("firstNight").asString());
		if (pilot) check("liteapi".equals(provider) && doc.path("nights").isInt() &&
				doc.path("nights").intValue() == HORIZON && !doc.path("bookingPolicy").asBoolean(), "invalid-demo-review");
		return new CatalogDemoReview(CatalogImportManifest.digest(bytes), source, provider, externalKey, ZoneId.of(zone),
				LocalTime.parse(in), LocalTime.parse(out), price(doc.path("basePrice")), price(doc.path("dailyPrice")),
				positiveInt(doc.path("quantity"), 1000), first, first.plusDays(positiveInt(doc.path("nights"), HORIZON)),
				doc.path("bookingPolicy").asBoolean());
	}

	void validateWindow(Clock clock) {
		LocalDate today = LocalDate.now(clock.withZone(zone));
		check(!firstNight.isBefore(today) && !endExclusive.isAfter(today.plusDays(HORIZON)), "outside-demo-window");
	}

	private static CatalogImportManifest.Entry requireValid(CatalogImportManifest source, CatalogImportManifest.Key key) {
		return source.entries().stream().filter(row -> row.asset() == null && key.equals(row.key()) && "valid".equals(row.status()))
				.findFirst().orElseThrow(() -> new IllegalArgumentException("unverified-demo-room"));
	}

	private static int positiveInt(JsonNode field, int max) {
		check(field.isInt() && field.intValue() >= 1 && field.intValue() <= max, "invalid-demo-review");
		return field.intValue();
	}

	private static BigDecimal price(JsonNode field) {
		check(field.isString() && field.asString().matches("[0-9]{1,10}(\\.[0-9]{1,2})?"), "invalid-demo-review");
		var price = new BigDecimal(field.asString());
		check(price.signum() > 0, "invalid-demo-review");
		return price;
	}
}
