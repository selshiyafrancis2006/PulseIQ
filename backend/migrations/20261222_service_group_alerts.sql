-- Last announced status of each user-defined service. Safe to run repeatedly.
CREATE TABLE IF NOT EXISTS service_group_alert_state (
    group_id BIGINT PRIMARY KEY
        REFERENCES service_groups(id) ON DELETE CASCADE,
    announced_status VARCHAR(10) NOT NULL DEFAULT 'Healthy',
    pending_status VARCHAR(10),
    notified BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
