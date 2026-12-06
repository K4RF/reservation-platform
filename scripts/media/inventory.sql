-- Read-only export, with all rows and counts from one MySQL 8.4 statement snapshot.
-- Use mysql --batch --raw --skip-column-names --default-character-set=utf8mb4.
-- No image bytes, text fields or credentials are exported. Use UTC for stable intent fingerprints.
SET SESSION time_zone = '+00:00';
WITH inventory AS (
    SELECT 1 AS ordinal, storage_key,
        JSON_OBJECT('kind', 'live', 'key', storage_key, 'bytes', byte_size,
            'fingerprint', SHA2(JSON_ARRAY(id, accommodation_id, room_id, storage_key, CAST(format AS CHAR),
                alt_text, width, height, byte_size, sort_order, source, rights_record), 256)) AS entry
    FROM catalog_media
    UNION ALL
    SELECT 2, storage_key,
        JSON_OBJECT('kind', 'pending', 'key', storage_key,
            'fingerprint', SHA2(JSON_ARRAY(storage_key, next_attempt_at, attempts, last_failure), 256))
    FROM media_file_cleanup
), export_rows AS (
    SELECT 0 AS ordinal, '' AS storage_key,
        JSON_OBJECT('kind', 'inventory', 'version', 1, 'database', DATABASE(),
            'live', (SELECT COUNT(*) FROM inventory WHERE ordinal = 1),
            'pending', (SELECT COUNT(*) FROM inventory WHERE ordinal = 2)) AS entry
    UNION ALL
    SELECT ordinal, storage_key, entry FROM inventory
)
SELECT entry FROM export_rows ORDER BY ordinal, storage_key;
