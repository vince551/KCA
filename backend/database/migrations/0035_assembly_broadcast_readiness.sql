CREATE TABLE IF NOT EXISTS assembly_broadcast_readiness (
  sitting_id UUID PRIMARY KEY REFERENCES sittings(id) ON DELETE CASCADE,
  checks JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
