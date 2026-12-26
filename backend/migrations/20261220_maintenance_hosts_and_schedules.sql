-- Recurring maintenance schedules (weekly, in a chosen time zone).
CREATE TABLE IF NOT EXISTS maintenance_schedules (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  monitor_id INTEGER REFERENCES monitors(id) ON DELETE CASCADE,
  host_id INTEGER REFERENCES hosts(id) ON DELETE CASCADE,
  reason VARCHAR(200),
  weekdays SMALLINT[] NOT NULL,
  start_time TIME NOT NULL,
  duration_minutes INTEGER NOT NULL CHECK (duration_minutes BETWEEN 1 AND 1440),
  timezone VARCHAR(64) NOT NULL,
  generated_through DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  cancelled_at TIMESTAMPTZ,
  CHECK (monitor_id IS NULL OR host_id IS NULL)
);

-- Host-level windows, and the schedule an occurrence came from. A window with
-- neither monitor_id nor host_id covers everything.
ALTER TABLE maintenance_windows
  ADD COLUMN IF NOT EXISTS host_id INTEGER REFERENCES hosts(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS schedule_id INTEGER
    REFERENCES maintenance_schedules(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS occurrence_date DATE;

ALTER TABLE maintenance_windows
  DROP CONSTRAINT IF EXISTS maintenance_windows_one_target;
ALTER TABLE maintenance_windows
  ADD CONSTRAINT maintenance_windows_one_target
  CHECK (monitor_id IS NULL OR host_id IS NULL);

CREATE UNIQUE INDEX IF NOT EXISTS idx_maintenance_windows_occurrence
  ON maintenance_windows (schedule_id, occurrence_date);
CREATE INDEX IF NOT EXISTS idx_maintenance_windows_host
  ON maintenance_windows (host_id);
CREATE INDEX IF NOT EXISTS idx_maintenance_schedules_user
  ON maintenance_schedules (user_id) WHERE cancelled_at IS NULL;
