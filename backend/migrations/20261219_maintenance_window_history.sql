-- Maintenance history: who ended a window early, and when it was due to end.
ALTER TABLE maintenance_windows
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS ended_early_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS scheduled_ends_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS ended_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
