CREATE TABLE IF NOT EXISTS consultations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title varchar(200) NOT NULL,
  theme varchar(40) NOT NULL CHECK (theme IN ('education','health','protection','water_sanitation','participation','environment','other')),
  description text NOT NULL,
  opens_at timestamptz NOT NULL,
  closes_at timestamptz NOT NULL,
  questions jsonb NOT NULL CHECK (jsonb_typeof(questions)='array'),
  status varchar(20) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','closed','withdrawn')),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (closes_at > opens_at)
);
CREATE INDEX IF NOT EXISTS consultations_public_window_idx ON consultations(status,opens_at,closes_at);
CREATE TABLE IF NOT EXISTS consultation_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  consultation_id uuid NOT NULL REFERENCES consultations(id) ON DELETE CASCADE,
  submitted_by uuid NOT NULL REFERENCES users(id),
  answers jsonb NOT NULL CHECK (jsonb_typeof(answers)='array'),
  submitted_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (consultation_id,submitted_by)
);
CREATE INDEX IF NOT EXISTS consultation_submissions_consultation_idx ON consultation_submissions(consultation_id,submitted_at);
