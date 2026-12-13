-- Speaker-controlled opening and closing of formal House divisions.
BEGIN;
ALTER TABLE motions
  ADD COLUMN IF NOT EXISTS vote_opened_at timestamptz,
  ADD COLUMN IF NOT EXISTS vote_closed_at timestamptz,
  ADD COLUMN IF NOT EXISTS vote_opened_by uuid REFERENCES users(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS vote_closed_by uuid REFERENCES users(id) ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS motions_open_divisions_idx
  ON motions(sitting_id) WHERE vote_opened_at IS NOT NULL AND vote_closed_at IS NULL;
COMMIT;
