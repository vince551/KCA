-- Add triage metadata for prioritising and tracing children's voices.
BEGIN;
ALTER TABLE concerns
  ADD COLUMN urgency TEXT NOT NULL DEFAULT 'standard'
    CHECK (urgency IN ('standard','urgent','critical')),
  ADD COLUMN source_forum TEXT
    CHECK (source_forum IS NULL OR length(source_forum) <= 160),
  ADD COLUMN referral_due_at TIMESTAMPTZ;
CREATE INDEX concerns_urgency_queue_idx
  ON concerns(urgency, status, created_at DESC);
COMMIT;
