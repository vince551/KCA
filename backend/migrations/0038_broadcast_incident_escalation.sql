ALTER TABLE assembly_broadcast_incidents
  ADD COLUMN IF NOT EXISTS acknowledged_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS acknowledged_by UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS escalated_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS assembly_broadcast_incident_updates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id UUID NOT NULL REFERENCES assembly_broadcast_incidents(id) ON DELETE CASCADE,
  actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  update_type TEXT NOT NULL CHECK (update_type IN ('acknowledged','follow_up','resolved')),
  note TEXT NOT NULL CHECK (char_length(note) BETWEEN 5 AND 2000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS assembly_broadcast_incident_updates_timeline_idx
  ON assembly_broadcast_incident_updates (incident_id, created_at ASC);
