-- #379: creation deduplication ledger. Historical reservations have no client key and are not backfilled.
CREATE TABLE reservation_creation_claims (
    id BIGINT NOT NULL AUTO_INCREMENT,
    member_id BIGINT NOT NULL,
    key_hash VARCHAR(64) NOT NULL,
    fingerprint VARCHAR(64) NOT NULL,
    reservation_id BIGINT NULL,
    expires_at DATETIME(6) NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uk_creation_claim_member_key (member_id, key_hash),
    KEY idx_creation_claim_expiry (expires_at, id),
    KEY idx_creation_claim_reservation (reservation_id),
    CONSTRAINT fk_creation_claim_member FOREIGN KEY (member_id) REFERENCES members (id),
    CONSTRAINT fk_creation_claim_reservation FOREIGN KEY (reservation_id) REFERENCES reservations (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
