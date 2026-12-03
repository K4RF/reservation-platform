-- Outbox identity is the durable ordering key within each aggregate. Do not rewrite event history.
ALTER TABLE reservation_outbox_events
    ADD COLUMN poll_order_at DATETIME(6) GENERATED ALWAYS AS (COALESCE(last_attempt_at, created_at)) VIRTUAL,
    ADD KEY idx_outbox_pending_aggregate (aggregate_type, aggregate_id, status, id),
    ADD KEY idx_outbox_pending_poll (status, poll_order_at, id);
