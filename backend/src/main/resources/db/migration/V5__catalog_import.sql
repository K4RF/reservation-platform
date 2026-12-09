CREATE TABLE catalog_import_guard (
    id TINYINT NOT NULL,
    fixture_token CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NULL,
    PRIMARY KEY (id),
    CONSTRAINT chk_catalog_import_guard_singleton CHECK (id = 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE catalog_import_mappings (
    provider VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    entity_kind ENUM('ACCOMMODATION','ROOM') NOT NULL,
    external_key VARCHAR(129) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    accommodation_id BIGINT NULL,
    room_id BIGINT NULL,
    applied_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    PRIMARY KEY (provider, entity_kind, external_key),
    UNIQUE KEY uk_catalog_import_accommodation (accommodation_id),
    UNIQUE KEY uk_catalog_import_room (room_id),
    CONSTRAINT fk_catalog_import_accommodation FOREIGN KEY (accommodation_id) REFERENCES accommodations (id),
    CONSTRAINT fk_catalog_import_room FOREIGN KEY (room_id) REFERENCES rooms (id),
    CONSTRAINT chk_catalog_import_mapping_owner CHECK (
        (entity_kind = 'ACCOMMODATION' AND accommodation_id IS NOT NULL AND room_id IS NULL)
        OR (entity_kind = 'ROOM' AND room_id IS NOT NULL AND accommodation_id IS NULL)
    )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE catalog_import_runs (
    revision BIGINT NOT NULL,
    manifest_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    dataset_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    next_index INT NOT NULL DEFAULT 0,
    total_rows INT NOT NULL,
    created_count INT NOT NULL DEFAULT 0,
    updated_count INT NOT NULL DEFAULT 0,
    unchanged_count INT NOT NULL DEFAULT 0,
    conflict_count INT NOT NULL DEFAULT 0,
    excluded_count INT NOT NULL DEFAULT 0,
    started_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    completed_at DATETIME(6) NULL,
    last_error VARCHAR(40) NULL,
    PRIMARY KEY (revision),
    CONSTRAINT chk_catalog_import_checkpoint CHECK (revision > 0 AND next_index BETWEEN 0 AND total_rows
        AND created_count + updated_count + unchanged_count + conflict_count + excluded_count = next_index)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
