CREATE TABLE IF NOT EXISTS service_groups (
    id BIGSERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name VARCHAR(120) NOT NULL,
    description VARCHAR(500),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT service_groups_name_not_empty
        CHECK (length(trim(name)) BETWEEN 1 AND 120)
);

CREATE INDEX IF NOT EXISTS idx_service_groups_user
    ON service_groups (user_id, name, id);

CREATE TABLE IF NOT EXISTS service_group_members (
    id BIGSERIAL PRIMARY KEY,
    group_id BIGINT NOT NULL
        REFERENCES service_groups(id) ON DELETE CASCADE,
    resource_type VARCHAR(10) NOT NULL
        CHECK (resource_type IN ('monitor', 'host', 'apm')),
    monitor_id INTEGER REFERENCES monitors(id) ON DELETE CASCADE,
    host_id INTEGER REFERENCES hosts(id) ON DELETE CASCADE,
    service_name VARCHAR(100),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT service_group_members_resource_identity CHECK (
        (
            resource_type = 'monitor'
            AND monitor_id IS NOT NULL
            AND host_id IS NULL
            AND service_name IS NULL
        )
        OR
        (
            resource_type = 'host'
            AND monitor_id IS NULL
            AND host_id IS NOT NULL
            AND service_name IS NULL
        )
        OR
        (
            resource_type = 'apm'
            AND monitor_id IS NULL
            AND host_id IS NOT NULL
            AND service_name IS NOT NULL
            AND length(trim(service_name)) BETWEEN 1 AND 100
        )
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_service_group_members_monitor
    ON service_group_members (group_id, monitor_id)
    WHERE resource_type = 'monitor';

CREATE UNIQUE INDEX IF NOT EXISTS idx_service_group_members_host
    ON service_group_members (group_id, host_id)
    WHERE resource_type = 'host';

CREATE UNIQUE INDEX IF NOT EXISTS idx_service_group_members_apm
    ON service_group_members (group_id, host_id, service_name)
    WHERE resource_type = 'apm';

CREATE INDEX IF NOT EXISTS idx_service_group_members_group
    ON service_group_members (group_id, id);
