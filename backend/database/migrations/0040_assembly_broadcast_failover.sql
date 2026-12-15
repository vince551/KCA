ALTER TABLE assembly_broadcast_sources
  ADD COLUMN IF NOT EXISTS backup_live_url TEXT,
  ADD COLUMN IF NOT EXISTS active_live_source TEXT NOT NULL DEFAULT 'primary'
    CHECK (active_live_source IN ('primary','backup'));

CREATE INDEX IF NOT EXISTS assembly_broadcast_sources_active_source_idx
  ON assembly_broadcast_sources (sitting_id, active_live_source);
