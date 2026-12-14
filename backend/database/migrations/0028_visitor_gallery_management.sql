BEGIN;
CREATE TABLE IF NOT EXISTS assembly_gallery_visitors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sitting_id uuid NOT NULL REFERENCES sittings(id) ON DELETE RESTRICT,
  visitor_name text NOT NULL CHECK (char_length(visitor_name) BETWEEN 2 AND 160),
  organisation text,
  visit_purpose text NOT NULL CHECK (char_length(visit_purpose) BETWEEN 5 AND 500),
  pass_code uuid NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','declined','checked_in','checked_out')),
  seat_number integer CHECK (seat_number BETWEEN 1 AND 16),
  created_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by uuid REFERENCES users(id) ON DELETE RESTRICT,
  approved_at timestamptz,
  checked_in_at timestamptz,
  checked_out_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status='checked_in' AND seat_number IS NOT NULL) OR (status<>'checked_in' AND seat_number IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS assembly_gallery_seat_unique
  ON assembly_gallery_visitors(sitting_id,seat_number) WHERE seat_number IS NOT NULL;
CREATE INDEX IF NOT EXISTS assembly_gallery_sitting_status_idx
  ON assembly_gallery_visitors(sitting_id,status,created_at DESC);
COMMIT;
