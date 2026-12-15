CREATE TABLE IF NOT EXISTS assembly_broadcast_duty_roster (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sitting_id UUID NOT NULL REFERENCES sittings(id) ON DELETE CASCADE,
  duty_role TEXT NOT NULL CHECK (duty_role IN ('clerk','technical_operator','backup_operator')),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  assigned_by UUID REFERENCES users(id) ON DELETE SET NULL,
  notes TEXT NOT NULL DEFAULT '' CHECK (char_length(notes) <= 500),
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (sitting_id, duty_role),
  UNIQUE (sitting_id, user_id)
);

CREATE INDEX IF NOT EXISTS assembly_broadcast_duty_roster_sitting_idx
  ON assembly_broadcast_duty_roster (sitting_id, duty_role);
