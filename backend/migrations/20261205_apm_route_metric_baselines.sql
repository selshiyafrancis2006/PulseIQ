BEGIN;

CREATE TABLE IF NOT EXISTS apm_route_metric_baselines (
    host_id INTEGER NOT NULL
        REFERENCES hosts(id) ON DELETE CASCADE,
    service_name VARCHAR(255) NOT NULL DEFAULT '',
    route VARCHAR(255) NOT NULL,
    metric_name VARCHAR(50) NOT NULL,
    season_type VARCHAR(16) NOT NULL DEFAULT 'overall',
    season_key SMALLINT NOT NULL DEFAULT 0,

    median_value DOUBLE PRECISION NOT NULL,
    mad DOUBLE PRECISION NOT NULL DEFAULT 0,
    robust_stddev DOUBLE PRECISION NOT NULL,
    sample_count INTEGER NOT NULL,

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT apm_route_metric_baselines_metric_check
        CHECK (metric_name IN (
            'apm_p95_ms',
            'apm_error_rate',
            'apm_throughput_drop'
        )),

    CONSTRAINT apm_route_metric_baselines_season_check
        CHECK (
            (season_type = 'overall' AND season_key = 0)
            OR
            (season_type = 'hour_of_day' AND season_key BETWEEN 0 AND 23)
        ),

    CONSTRAINT apm_route_metric_baselines_sample_check
        CHECK (sample_count > 0),

    CONSTRAINT apm_route_metric_baselines_values_check
        CHECK (
            median_value > '-Infinity'::DOUBLE PRECISION
            AND median_value < 'Infinity'::DOUBLE PRECISION
            AND mad >= 0
            AND robust_stddev > 0
            AND robust_stddev < 'Infinity'::DOUBLE PRECISION
        ),

    PRIMARY KEY (
        host_id,
        service_name,
        route,
        metric_name,
        season_type,
        season_key
    )
);

CREATE INDEX IF NOT EXISTS idx_apm_route_metric_baselines_lookup
    ON apm_route_metric_baselines (
        host_id,
        metric_name,
        season_type,
        season_key
    );

COMMIT;
