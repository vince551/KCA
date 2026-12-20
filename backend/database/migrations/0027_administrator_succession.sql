BEGIN;

CREATE TABLE IF NOT EXISTS administrator_succession (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  outgoing_admin_id UUID NOT NULL REFERENCES users(id),
  successor_id UUID NOT NULL REFERENCES users(id),
  outgoing_next_role account_role NOT NULL,
  reason TEXT NOT NULL CHECK (char_length(reason) BETWEEN 10 AND 500),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','completed','cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  accepted_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  CHECK (outgoing_admin_id <> successor_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS administrator_succession_one_open
  ON administrator_succession ((1))
  WHERE status IN ('pending','accepted');

CREATE INDEX IF NOT EXISTS administrator_succession_outgoing
  ON administrator_succession (outgoing_admin_id, created_at DESC);

CREATE INDEX IF NOT EXISTS administrator_succession_successor
  ON administrator_succession (successor_id, created_at DESC);

COMMIT;
