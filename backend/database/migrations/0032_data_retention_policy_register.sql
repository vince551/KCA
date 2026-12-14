-- Governance register only: no records are deleted by this migration.
-- Retention periods must be approved by the Assembly's responsible authority.
CREATE TABLE IF NOT EXISTS data_retention_policies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  data_category TEXT NOT NULL CHECK (data_category IN (
    'child_accounts','participation_submissions','safeguarding_referrals',
    'guardian_consent_records','assembly_records','visitor_register','audit_logs'
  )),
  policy_version INTEGER NOT NULL CHECK (policy_version > 0),
  retention_mode TEXT NOT NULL DEFAULT 'period_days'
    CHECK (retention_mode IN ('period_days','indefinite')),
  retention_days INTEGER,
  legal_basis TEXT NOT NULL,
  operational_notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','approved','retired')),
  approved_by UUID REFERENCES users(id),
  approved_at TIMESTAMPTZ,
  effective_from DATE,
  review_due_at DATE,
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (
    (retention_mode='period_days' AND retention_days IS NOT NULL AND retention_days > 0)
    OR (retention_mode='indefinite' AND retention_days IS NULL)
  ),
  CHECK (
    status <> 'approved'
    OR (approved_by IS NOT NULL AND approved_at IS NOT NULL AND effective_from IS NOT NULL)
  ),
  UNIQUE (data_category, policy_version)
);
CREATE INDEX IF NOT EXISTS data_retention_policies_current_idx
  ON data_retention_policies(data_category,status,effective_from DESC);
