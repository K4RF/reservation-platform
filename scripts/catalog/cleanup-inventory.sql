-- MySQL 8.4 / managed V4. Export from an isolated restore using a SELECT-only account.
-- One consistent statement. No names, guest fields, event payloads or file contents.
START TRANSACTION READ ONLY;
WITH outbox_counts AS (
    SELECT aggregate_id, (CAST(aggregate_type AS BINARY) = 'RESERVATION') AS reservation_type,
        COUNT(*) AS row_count
    FROM reservation_outbox_events GROUP BY aggregate_id, reservation_type
), ledger_counts AS (
    SELECT aggregate_id, COUNT(*) AS row_count
    FROM processed_reservation_events GROUP BY aggregate_id
), entries AS (
    SELECT 0 AS ordinal, 0 AS id,
        JSON_OBJECT('kind', 'inventory', 'version', 1, 'database', DATABASE(),
            'accommodations', (SELECT COUNT(*) FROM accommodations),
            'rooms', (SELECT COUNT(*) FROM rooms),
            'reservations', (SELECT COUNT(*) FROM reservations),
            'media', (SELECT COUNT(*) FROM catalog_media),
            'unassignedClaims', (SELECT COUNT(*) FROM reservation_creation_claims WHERE reservation_id IS NULL),
            'unmatchedOutbox', (SELECT COALESCE(SUM(e.row_count), 0) FROM outbox_counts e
                LEFT JOIN reservations r ON r.id = e.aggregate_id
                WHERE NOT e.reservation_type OR r.id IS NULL),
            'unmatchedLedger', (SELECT COALESCE(SUM(e.row_count), 0) FROM ledger_counts e
                LEFT JOIN reservations r ON r.id = e.aggregate_id WHERE r.id IS NULL)) AS entry
    UNION ALL
    SELECT 1, a.id,
        JSON_OBJECT('kind', 'accommodation', 'id', CAST(a.id AS CHAR), 'status', a.status,
            'amenities', (SELECT COUNT(*) FROM accommodation_amenities WHERE accommodation_id = a.id),
            'bookingPolicies', (SELECT COUNT(*) FROM accommodation_booking_policies WHERE accommodation_id = a.id),
            'cancellationPolicies', (SELECT COUNT(*) FROM accommodation_cancellation_policies WHERE accommodation_id = a.id),
            'cancellationFeeRules', (SELECT COUNT(*) FROM cancellation_policy_fee_rules f
                JOIN accommodation_cancellation_policies p ON p.id = f.cancellation_policy_id
                WHERE p.accommodation_id = a.id))
    FROM accommodations a
    UNION ALL
    SELECT 2, r.id,
        JSON_OBJECT('kind', 'room', 'id', CAST(r.id AS CHAR),
            'accommodationId', CAST(r.accommodation_id AS CHAR), 'status', r.status,
            'amenities', (SELECT COUNT(*) FROM room_amenities WHERE room_id = r.id),
            'inventories', (SELECT COUNT(*) FROM room_inventories WHERE room_id = r.id),
            'dailyPrices', (SELECT COUNT(*) FROM room_daily_prices WHERE room_id = r.id))
    FROM rooms r
    UNION ALL
    SELECT 3, r.id,
        JSON_OBJECT('kind', 'reservation', 'id', CAST(r.id AS CHAR), 'roomId', CAST(r.room_id AS CHAR),
            'nights', (SELECT COUNT(*) FROM reservation_nights WHERE reservation_id = r.id),
            'cancellationFeeSnapshots', (SELECT COUNT(*) FROM reservation_cancellation_fee_snapshots WHERE reservation_id = r.id),
            'creationClaims', (SELECT COUNT(*) FROM reservation_creation_claims WHERE reservation_id = r.id),
            'outbox', COALESCE(o.row_count, 0),
            'ledger', COALESCE(l.row_count, 0))
    FROM reservations r
    LEFT JOIN outbox_counts o ON o.aggregate_id = r.id AND o.reservation_type
    LEFT JOIN ledger_counts l ON l.aggregate_id = r.id
    UNION ALL
    SELECT 4, m.id,
        JSON_OBJECT('kind', 'media', 'id', CAST(m.id AS CHAR), 'key', m.storage_key,
            'accommodationId', CAST(m.accommodation_id AS CHAR), 'roomId', CAST(m.room_id AS CHAR))
    FROM catalog_media m
)
SELECT entry FROM entries ORDER BY ordinal, id;
COMMIT;
