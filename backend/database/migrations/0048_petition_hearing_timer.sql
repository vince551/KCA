BEGIN;
ALTER TABLE petitions DROP CONSTRAINT IF EXISTS petitions_status_check;
ALTER TABLE petitions ADD CONSTRAINT petitions_status_check
  CHECK (status IN ('submitted','accepted','declined','hearing_scheduled','hearing_in_progress','heard','response_submitted','response_sent','closed'));
ALTER TABLE petitions
  ADD COLUMN hearing_started_at TIMESTAMPTZ,
  ADD COLUMN hearing_deadline_at TIMESTAMPTZ,
  ADD COLUMN hearing_ended_at TIMESTAMPTZ;
ALTER TABLE petitions ADD CONSTRAINT petitions_hearing_in_progress_links_check
  CHECK (status <> 'hearing_in_progress' OR (committee_id IS NOT NULL AND meeting_id IS NOT NULL));
ALTER TABLE petitions ADD CONSTRAINT petitions_hearing_timer_check
  CHECK (
    (status NOT IN ('hearing_in_progress','heard','response_submitted','response_sent','closed'))
    OR (hearing_started_at IS NOT NULL AND hearing_deadline_at IS NOT NULL)
  );
ALTER TABLE petitions ADD CONSTRAINT petitions_hearing_deadline_check
  CHECK (hearing_deadline_at IS NULL OR hearing_deadline_at = hearing_started_at + interval '5 minutes');
ALTER TABLE petitions ADD CONSTRAINT petitions_hearing_end_check
  CHECK (hearing_ended_at IS NULL OR (hearing_started_at IS NOT NULL AND hearing_ended_at >= hearing_started_at AND hearing_ended_at <= hearing_deadline_at));
COMMIT;
