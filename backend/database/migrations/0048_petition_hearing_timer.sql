BEGIN;
ALTER TABLE petitions DROP CONSTRAINT IF EXISTS petitions_status_check;
ALTER TABLE petitions ADD CONSTRAINT petitions_status_check
  CHECK (status IN ('submitted','accepted','declined','hearing_scheduled','hearing_in_progress','heard','response_submitted','response_sent','closed'));
ALTER TABLE petitions
  ADD COLUMN hearing_started_at TIMESTAMPTZ,
  ADD COLUMN hearing_deadline_at TIMESTAMPTZ,
  ADD COLUMN hearing_ended_at TIMESTAMPTZ;
ALTER TABLE petitions ADD CONSTRAINT petitions_hearing_timer_check
  CHECK (
    (status NOT IN ('hearing_in_progress','heard','response_submitted','response_sent','closed'))
    OR (hearing_started_at IS NOT NULL AND hearing_deadline_at IS NOT NULL)
  );
ALTER TABLE petitions ADD CONSTRAINT petitions_hearing_deadline_check
  CHECK (hearing_deadline_at IS NULL OR hearing_deadline_at = hearing_started_at + interval '5 minutes');
COMMIT;
