-- Formal Speaker admissibility rulings and separate House divisions on amendments.
BEGIN;
ALTER TABLE motion_amendments
  ADD COLUMN IF NOT EXISTS admissibility_status text NOT NULL DEFAULT 'pending'
    CHECK (admissibility_status IN ('pending','admitted','out_of_order')),
  ADD COLUMN IF NOT EXISTS admissibility_reason text,
  ADD COLUMN IF NOT EXISTS ruled_by uuid REFERENCES users(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS ruled_at timestamptz,
  ADD COLUMN IF NOT EXISTS vote_opened_at timestamptz,
  ADD COLUMN IF NOT EXISTS vote_closed_at timestamptz,
  ADD COLUMN IF NOT EXISTS vote_result text CHECK (vote_result IN ('accepted','rejected'));
CREATE TABLE amendment_votes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  amendment_id uuid NOT NULL REFERENCES motion_amendments(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  choice text NOT NULL CHECK (choice IN ('yes','no','abstain')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (amendment_id,user_id)
);
CREATE INDEX amendment_votes_amendment_idx ON amendment_votes(amendment_id,created_at);
COMMIT;
