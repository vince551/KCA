BEGIN;
ALTER TABLE accountability_report_archive
  ADD COLUMN IF NOT EXISTS foreword text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS publication_status text NOT NULL DEFAULT 'draft'
    CHECK (publication_status IN ('draft','published','withdrawn')),
  ADD COLUMN IF NOT EXISTS published_at timestamptz,
  ADD COLUMN IF NOT EXISTS published_by uuid REFERENCES users(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS withdrawn_at timestamptz;
CREATE INDEX IF NOT EXISTS accountability_report_publication_idx
  ON accountability_report_archive(publication_status,published_at DESC);
COMMIT;
