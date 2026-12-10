package junsik.reservation.service.catalogimport;

import static junsik.reservation.service.catalogimport.CatalogImportManifest.check;

import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.time.Clock;
import java.time.LocalDate;
import java.time.LocalTime;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/** Never updates catalog, admin values, or reservation history. Each room window commits atomically. */
final class CatalogDemoPreparation {
	private CatalogDemoPreparation() { }

	record Plan(String planHash, long roomId, long accommodationId, List<String> priceDates,
			List<String> inventoryDates, boolean addBookingPolicy) { }

	static Plan plan(Connection db, CatalogDemoReview review, Clock clock, boolean lockRows) throws SQLException {
		review.validateWindow(clock);
		try (var query = prepare(db, "SELECT 1 FROM flyway_schema_history WHERE version='6' AND success=1");
				var row = query.executeQuery()) { check(row.next(), "demo-schema-required"); }
		try (var query = prepare(db, """
				SELECT revision, manifest_sha256, dataset_sha256, completed_at FROM catalog_import_runs
				ORDER BY revision DESC LIMIT 1
				"""); var row = query.executeQuery()) {
			check(row.next() && row.getLong(1) == review.source().revision()
					&& review.source().manifestHash().equals(row.getString(2))
					&& review.source().datasetHash().equals(row.getString(3)) && row.getObject(4) != null,
					"stale-import-review");
		}
		String lock = lockRows ? " FOR UPDATE" : "";
		long room;
		long stay;
		try (var query = prepare(db, """
				SELECT r.id, a.id, a.time_zone, a.check_in_time, a.check_out_time, r.nightly_price
				FROM catalog_import_mappings m JOIN rooms r ON r.id = m.room_id
				JOIN accommodations a ON a.id = r.accommodation_id
				JOIN catalog_import_mappings parent ON parent.accommodation_id = a.id AND parent.provider = m.provider
				AND parent.entity_kind = 'ACCOMMODATION' AND parent.external_key = SUBSTRING_INDEX(m.external_key, '/', 1)
				WHERE m.provider = ? AND m.entity_kind = 'ROOM' AND m.external_key = ?
				""" + lock, review.provider(), review.externalKey()); var row = query.executeQuery()) {
			check(row.next(), "unverified-demo-room");
			check(review.zone().getId().equals(row.getString(3)) && review.checkIn().equals(row.getObject(4, LocalTime.class))
					&& review.checkOut().equals(row.getObject(5, LocalTime.class))
					&& review.basePrice().compareTo(row.getBigDecimal(6)) == 0, "stale-room-facts");
			room = row.getLong(1);
			stay = row.getLong(2);
		}
		var prices = dates(db, "SELECT stay_date FROM room_daily_prices WHERE room_id=? AND stay_date>=? AND stay_date<?",
				room, review);
		var inventory = dates(db, "SELECT inventory_date FROM room_inventories WHERE room_id=? AND inventory_date>=? AND inventory_date<?",
				room, review);
		var missingInventory = review.firstNight().datesUntil(review.endExclusive()).filter(day -> !inventory.contains(day)).toList();
		if (!missingInventory.isEmpty()) {
			try (var query = prepare(db, """
					SELECT check_in_date, check_out_date FROM reservations
					WHERE room_id=? AND status='CONFIRMED' AND check_in_date<? AND check_out_date>?
					""", room, review.endExclusive(), review.firstNight()); var rows = query.executeQuery()) {
				while (rows.next()) {
					LocalDate start = rows.getObject(1, LocalDate.class), end = rows.getObject(2, LocalDate.class);
					check(missingInventory.stream().noneMatch(day -> !day.isBefore(start) && day.isBefore(end)),
							"occupied-date-missing-inventory");
				}
			}
		}
		var priceDates = review.firstNight().datesUntil(review.endExclusive()).filter(day -> !prices.contains(day))
				.map(LocalDate::toString).toList();
		var inventoryDates = missingInventory.stream().map(LocalDate::toString).toList();
		boolean addPolicy = false;
		if (review.bookingPolicy()) {
			try (var query = prepare(db, "SELECT id FROM accommodation_booking_policies WHERE accommodation_id=?", stay);
					var row = query.executeQuery()) { addPolicy = !row.next(); }
		}
		String hash = CatalogImportManifest.digest(String.join("\n", "demo-v1", review.sha256(),
				review.source().manifestHash(), Long.toString(room), Long.toString(stay), priceDates.toString(),
				inventoryDates.toString(), Boolean.toString(addPolicy)).getBytes(StandardCharsets.UTF_8));
		return new Plan(hash, room, stay, priceDates, inventoryDates, addPolicy);
	}

	static void apply(Connection db, CatalogDemoReview review, Plan plan) throws SQLException {
		if (plan.priceDates().isEmpty() && plan.inventoryDates().isEmpty() && !plan.addBookingPolicy()) return;
		try (var insert = db.prepareStatement("INSERT INTO room_daily_prices(room_id, stay_date, nightly_price) VALUES (?,?,?)")) {
			for (String date : plan.priceDates()) {
				insert.setLong(1, plan.roomId());
				insert.setObject(2, LocalDate.parse(date));
				insert.setBigDecimal(3, review.dailyPrice());
				insert.addBatch();
			}
			insert.executeBatch();
		}
		try (var insert = db.prepareStatement("""
				INSERT INTO room_inventories(room_id, inventory_date, total_quantity, reserved_quantity, sale_status, version)
				VALUES (?,?,?,0,'OPEN',0)
				""")) {
			for (String date : plan.inventoryDates()) {
				insert.setLong(1, plan.roomId());
				insert.setObject(2, LocalDate.parse(date));
				insert.setInt(3, review.quantity());
				insert.addBatch();
			}
			insert.executeBatch();
		}
		if (plan.addBookingPolicy()) {
			try (var insert = prepare(db, """
					INSERT INTO accommodation_booking_policies(accommodation_id, min_stay_nights, max_stay_nights,
					min_advance_booking_days, max_advance_booking_days) VALUES (?,1,30,0,?)
					""", plan.accommodationId(), CatalogDemoReview.HORIZON - 1)) { insert.executeUpdate(); }
		}
		try (var insert = prepare(db, """
				INSERT INTO catalog_demo_batches(plan_sha256, review_sha256, import_revision, room_id, first_night,
				end_exclusive, time_zone, base_price, daily_price, total_quantity, prices_added, inventory_added, booking_policy_added)
				VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
				""", plan.planHash(), review.sha256(), review.source().revision(), plan.roomId(), review.firstNight(),
				review.endExclusive(), review.zone().getId(), review.basePrice(), review.dailyPrice(), review.quantity(),
				plan.priceDates().size(), plan.inventoryDates().size(), plan.addBookingPolicy())) { insert.executeUpdate(); }
	}

	private static Set<LocalDate> dates(Connection db, String sql, long room, CatalogDemoReview review) throws SQLException {
		var dates = new HashSet<LocalDate>();
		try (var query = prepare(db, sql, room, review.firstNight(), review.endExclusive()); var rows = query.executeQuery()) {
			while (rows.next()) dates.add(rows.getObject(1, LocalDate.class));
		}
		return dates;
	}

	private static PreparedStatement prepare(Connection db, String sql, Object... values) throws SQLException {
		var statement = db.prepareStatement(sql);
		try {
			for (int i = 0; i < values.length; i++) statement.setObject(i + 1, values[i]);
			return statement;
		} catch (SQLException failure) {
			statement.close();
			throw failure;
		}
	}
}
