BEGIN;

CREATE TABLE safeguarding_referrals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  concern_id UUID NOT NULL UNIQUE REFERENCES concerns(id) ON DELETE RESTRICT,
  referred_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  destination_organisation TEXT NOT NULL CHECK (length(trim(destination_organisation)) BETWEEN 2 AND 200),
  external_reference TEXT NOT NULL CHECK (length(trim(external_reference)) BETWEEN 2 AND 160),
  referral_notes TEXT NOT NULL CHECK (length(trim(referral_notes)) BETWEEN 10 AND 4000),
  follow_up_due_at TIMESTAMPTZ,
  referral_status TEXT NOT NULL DEFAULT 'recorded' CHECK (referral_status IN ('recorded','follow_up_due','completed','withdrawn')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX safeguarding_referrals_due_idx ON safeguarding_referrals(referral_status,follow_up_due_at);
CREATE INDEX safeguarding_referrals_created_idx ON safeguarding_referrals(created_at DESC);

CREATE OR REPLACE VIEW public_concern_summary WITH (security_barrier = true) AS
SELECT id, theme, title, county, sub_county, ward, status, created_at, urgency
FROM concerns
WHERE is_public = true
  AND status <> 'referred_to_safeguarding'
  AND theme <> 'protection';

COMMIT;