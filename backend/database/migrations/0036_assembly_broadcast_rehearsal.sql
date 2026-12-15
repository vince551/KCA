ALTER TABLE assembly_broadcast_readiness
  ADD COLUMN IF NOT EXISTS rehearsal_outcome TEXT
    CHECK (rehearsal_outcome IS NULL OR rehearsal_outcome IN ('passed','needs_follow_up')),
  ADD COLUMN IF NOT EXISTS rehearsal_notes TEXT,
  ADD COLUMN IF NOT EXISTS rehearsed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS rehearsed_at TIMESTAMPTZ;
