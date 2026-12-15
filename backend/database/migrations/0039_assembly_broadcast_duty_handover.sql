ALTER TABLE assembly_broadcast_duty_roster
  ADD COLUMN IF NOT EXISTS acknowledged_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS acknowledgement_note TEXT NOT NULL DEFAULT '' CHECK (char_length(acknowledgement_note) <= 500);

CREATE TABLE IF NOT EXISTS assembly_broadcast_duty_handovers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sitting_id UUID NOT NULL REFERENCES sittings(id) ON DELETE CASCADE,
  duty_role TEXT NOT NULL CHECK (duty_role IN ('clerk','technical_operator','backup_operator')),
  outgoing_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  incoming_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  initiated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  handover_note TEXT NOT NULL CHECK (char_length(handover_note) BETWEEN 5 AND 1000),
  handed_over_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS assembly_broadcast_duty_handovers_sitting_idx
  ON assembly_broadcast_duty_handovers (sitting_id, handed_over_at DESC);
