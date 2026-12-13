BEGIN;
ALTER TYPE account_role ADD VALUE IF NOT EXISTS 'secretariat';
ALTER TABLE accountability_report_archive
  ADD COLUMN IF NOT EXISTS review_status text NOT NULL DEFAULT 'draft'
    CHECK (review_status IN ('draft','submitted','changes_requested','approved')),
  ADD COLUMN IF NOT EXISTS submitted_by uuid REFERENCES users(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS submitted_at timestamptz,
  ADD COLUMN IF NOT EXISTS reviewed_by uuid REFERENCES users(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS reviewed_at timestamptz,
  ADD COLUMN IF NOT EXISTS review_note text NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS accountability_report_review_idx ON accountability_report_archive(review_status,submitted_at DESC);
COMMIT;
