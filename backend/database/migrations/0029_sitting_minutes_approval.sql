CREATE TABLE IF NOT EXISTS sitting_minutes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sitting_id UUID NOT NULL UNIQUE REFERENCES sittings(id) ON DELETE CASCADE,
  minutes_text TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','submitted','changes_requested','approved','published')),
  prepared_by UUID NOT NULL REFERENCES users(id),
  submitted_by UUID REFERENCES users(id),
  submitted_at TIMESTAMPTZ,
  review_note TEXT,
  reviewed_by UUID REFERENCES users(id),
  reviewed_at TIMESTAMPTZ,
  signed_by UUID REFERENCES users(id),
  signer_name TEXT,
  signed_at TIMESTAMPTZ,
  published_by UUID REFERENCES users(id),
  published_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((status NOT IN ('approved','published')) OR (signed_by IS NOT NULL AND signer_name IS NOT NULL AND signed_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS sitting_minutes_status_idx
  ON sitting_minutes(status, updated_at DESC);
