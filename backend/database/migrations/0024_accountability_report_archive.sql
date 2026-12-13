BEGIN;
CREATE TABLE IF NOT EXISTS accountability_report_archive (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL CHECK (char_length(title) BETWEEN 3 AND 160),
  period_from date NOT NULL,
  period_to date NOT NULL,
  report_snapshot jsonb NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (period_from <= period_to)
);
CREATE INDEX IF NOT EXISTS accountability_report_archive_created_idx
  ON accountability_report_archive(created_at DESC);
COMMIT;
