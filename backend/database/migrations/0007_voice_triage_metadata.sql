-- Add triage metadata for prioritising and tracing children's voices.
BEGIN;
ALTER TABLE concerns
  ADD COLUMN urgency TEXT NOT NULL DEFAULT 'standard'
    CHECK (urgency IN ('standard','urgent','critical')),
  ADD COLUMN source_forum TEXT
    CHECK (source_forum IS NULL OR length(source_forum) <= 160),
  ADD COLUMN referral_due_at TIMESTAMPTZ;
CREATE OR REPLACE VIEW public_concern_summary WITH (security_barrier = true) AS
SELECT id, theme, title, county, sub_county, ward, status, urgency, created_at
FROM concerns
WHERE is_public = true
  AND status <> 'referred_to_safeguarding';

CREATE INDEX concerns_urgency_queue_idx
  ON concerns(urgency, status, created_at DESC);
COMMIT;
