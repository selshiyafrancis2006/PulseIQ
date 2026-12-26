ALTER TABLE metric_rollups_5m
    ADD COLUMN IF NOT EXISTS minute_mask INTEGER
    CHECK (minute_mask BETWEEN 0 AND 31);
