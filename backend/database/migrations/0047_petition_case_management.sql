BEGIN;
CREATE SEQUENCE petition_reference_seq;
CREATE TABLE petitions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reference_code TEXT NOT NULL UNIQUE,
  petitioner_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 5 AND 240),
  petition_text TEXT NOT NULL CHECK (length(trim(petition_text)) BETWEEN 20 AND 8000),
  signed_confirmation BOOLEAN NOT NULL CHECK (signed_confirmation = true),
  status TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','accepted','declined','hearing_scheduled','heard','response_submitted','response_sent','closed')),
  review_decision TEXT CHECK (review_decision IN ('accepted','declined')),
  review_reason TEXT,
  reviewed_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  reviewed_at TIMESTAMPTZ,
  committee_id UUID REFERENCES assembly_committees(id) ON DELETE RESTRICT,
  meeting_id UUID REFERENCES committee_meetings(id) ON DELETE RESTRICT,
  hearing_scheduled_at TIMESTAMPTZ,
  hearing_venue TEXT,
  hearing_summary TEXT,
  heard_at TIMESTAMPTZ,
  response_text TEXT,
  response_submitted_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  response_submitted_at TIMESTAMPTZ,
  response_sent_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  response_sent_at TIMESTAMPTZ,
  response_channel TEXT CHECK (response_channel IN ('in_person','email','platform','postal')),
  response_delivery_reference TEXT,
  closed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((review_decision IS NULL AND reviewed_by IS NULL AND reviewed_at IS NULL) OR (review_decision IS NOT NULL AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)),
  CHECK (status NOT IN ('hearing_scheduled','heard','response_submitted','response_sent','closed') OR (committee_id IS NOT NULL AND meeting_id IS NOT NULL)),
  CHECK (status NOT IN ('heard','response_submitted','response_sent','closed') OR (hearing_summary IS NOT NULL AND heard_at IS NOT NULL)),
  CHECK (status NOT IN ('response_submitted','response_sent','closed') OR (response_text IS NOT NULL AND response_submitted_by IS NOT NULL AND response_submitted_at IS NOT NULL)),
  CHECK (status NOT IN ('response_sent','closed') OR (response_sent_by IS NOT NULL AND response_sent_at IS NOT NULL AND response_channel IS NOT NULL))
);
CREATE INDEX petitions_petitioner_idx ON petitions(petitioner_id,created_at DESC);
CREATE INDEX petitions_status_idx ON petitions(status,created_at DESC);
CREATE INDEX petitions_committee_idx ON petitions(committee_id,status,created_at DESC);
COMMIT;