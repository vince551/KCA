CREATE TABLE IF NOT EXISTS assembly_broadcast_sources (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sitting_id UUID NOT NULL UNIQUE REFERENCES sittings(id) ON DELETE CASCADE,
  live_url TEXT,
  recording_url TEXT,
  live_published BOOLEAN NOT NULL DEFAULT false,
  recording_published BOOLEAN NOT NULL DEFAULT false,
  updated_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (live_url IS NULL OR length(live_url) <= 2048),
  CHECK (recording_url IS NULL OR length(recording_url) <= 2048)
);
CREATE INDEX IF NOT EXISTS assembly_broadcast_sources_sitting_idx ON assembly_broadcast_sources(sitting_id);