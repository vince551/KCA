-- Preserve every saved version of official sitting minutes.
BEGIN;
CREATE TABLE IF NOT EXISTS sitting_minutes_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sitting_id uuid NOT NULL REFERENCES sittings(id) ON DELETE RESTRICT,
  minutes_id uuid NOT NULL REFERENCES sitting_minutes(id) ON DELETE RESTRICT,
  revision integer NOT NULL CHECK (revision > 0),
  minutes_text text NOT NULL,
  status text NOT NULL CHECK (status IN ('draft','submitted','changes_requested','approved','published')),
  prepared_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  saved_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(minutes_id,revision)
);
CREATE INDEX IF NOT EXISTS sitting_minutes_revisions_sitting_idx ON sitting_minutes_revisions(sitting_id,revision DESC);
INSERT INTO sitting_minutes_revisions (sitting_id,minutes_id,revision,minutes_text,status,prepared_by,saved_at)
SELECT sitting_id,id,revision,minutes_text,status,prepared_by,updated_at FROM sitting_minutes
ON CONFLICT (minutes_id,revision) DO NOTHING;
COMMIT;