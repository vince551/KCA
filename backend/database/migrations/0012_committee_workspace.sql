BEGIN;

CREATE TABLE assembly_committees (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE CHECK (length(trim(name)) BETWEEN 3 AND 160),
  mandate TEXT NOT NULL CHECK (length(trim(mandate)) BETWEEN 10 AND 4000),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE committee_memberships (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  committee_id UUID NOT NULL REFERENCES assembly_committees(id) ON DELETE RESTRICT,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  membership_role TEXT NOT NULL DEFAULT 'member' CHECK (membership_role IN ('member','chair')),
  appointment_reference TEXT NOT NULL CHECK (length(trim(appointment_reference)) BETWEEN 3 AND 200),
  appointed_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','ended')),
  appointed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX committee_membership_active_unique_idx ON committee_memberships(committee_id,user_id) WHERE status='active';
CREATE UNIQUE INDEX committee_one_active_chair_idx ON committee_memberships(committee_id) WHERE membership_role='chair' AND status='active';
CREATE INDEX committee_members_user_idx ON committee_memberships(user_id,status,committee_id);

CREATE TABLE committee_meetings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  committee_id UUID NOT NULL REFERENCES assembly_committees(id) ON DELETE RESTRICT,
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 3 AND 240),
  scheduled_at TIMESTAMPTZ NOT NULL,
  venue TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','in_progress','concluded','cancelled')),
  minutes_summary TEXT,
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  published_at TIMESTAMPTZ,
  concluded_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX committee_meetings_schedule_idx ON committee_meetings(committee_id,scheduled_at DESC);

CREATE TABLE committee_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  committee_id UUID NOT NULL REFERENCES assembly_committees(id) ON DELETE RESTRICT,
  meeting_id UUID REFERENCES committee_meetings(id) ON DELETE RESTRICT,
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 5 AND 240),
  summary TEXT NOT NULL CHECK (length(trim(summary)) BETWEEN 10 AND 8000),
  status TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','approved','published')),
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  reviewed_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  reviewed_at TIMESTAMPTZ,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX committee_reports_committee_idx ON committee_reports(committee_id,status,created_at DESC);

COMMIT;