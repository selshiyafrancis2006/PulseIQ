-- Create the service group alert state table if it does not exist.
CREATE TABLE IF NOT EXISTS service_group_alert_state (
    group_id BIGINT PRIMARY KEY
        REFERENCES service_groups(id) ON DELETE CASCADE,
    announced_status VARCHAR(10) NOT NULL DEFAULT 'Healthy',
    pending_status VARCHAR(10),
    notified BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Members behind the announced problem of each service group.
ALTER TABLE service_group_alert_state
    ADD COLUMN IF NOT EXISTS causes TEXT[] NOT NULL DEFAULT '{}';
