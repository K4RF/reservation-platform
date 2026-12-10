CREATE TABLE catalog_demo_batches (
    plan_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    review_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    import_revision BIGINT NOT NULL,
    room_id BIGINT NOT NULL,
    first_night DATE NOT NULL,
    end_exclusive DATE NOT NULL,
    time_zone VARCHAR(64) NOT NULL,
    base_price DECIMAL(12,2) NOT NULL,
    daily_price DECIMAL(12,2) NOT NULL,
    total_quantity INT NOT NULL,
    prices_added INT NOT NULL,
    inventory_added INT NOT NULL,
    booking_policy_added BOOLEAN NOT NULL,
    prepared_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    PRIMARY KEY (plan_sha256),
    CONSTRAINT fk_demo_batch_room FOREIGN KEY (room_id) REFERENCES rooms (id),
    CONSTRAINT fk_demo_batch_import FOREIGN KEY (import_revision) REFERENCES catalog_import_runs (revision),
    CONSTRAINT chk_demo_batch_window CHECK (DATEDIFF(end_exclusive, first_night) BETWEEN 1 AND 180),
    CONSTRAINT chk_demo_batch_values CHECK (base_price > 0 AND daily_price > 0 AND total_quantity > 0
        AND prices_added BETWEEN 0 AND DATEDIFF(end_exclusive, first_night)
        AND inventory_added BETWEEN 0 AND DATEDIFF(end_exclusive, first_night))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
