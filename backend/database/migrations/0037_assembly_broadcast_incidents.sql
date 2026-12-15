CREATE TABLE IF NOT EXISTS assembly_broadcast_incidents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sitting_id UUID NOT NULL REFERENCES sittings(id) ON DELETE CASCADE,
  actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  severity TEXT NOT NULL CHECK (severity IN ('low','medium','high','critical')),
  category TEXT NOT NULL CHECK (char_length(category) BETWEEN 2 AND 80),
  summary TEXT NOT NULL CHECK (char_length(summary) BETWEEN 5 AND 200),
  details TEXT NOT NULL CHECK (char_length(details) BETWEEN 10 AND 3000),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
  corrective_action TEXT,
  opened_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ,
  resolved_by UUID REFERENCES users(id) ON DELETE SET NULL,
  CHECK (
    (status = 'open' AND resolved_at IS NULL AND resolved_by IS NULL)
    OR
    (status = 'resolved' AND resolved_at IS NOT NULL AND resolved_by IS NOT NULL AND corrective_action IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS assembly_broadcast_incidents_sitting_idx
  ON assembly_broadcast_incidents (sitting_id, opened_at DESC);
