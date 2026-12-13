-- Add auditable in-person paper-consent verification without collecting guardian phone numbers.
BEGIN;
ALTER TABLE guardian_consents ALTER COLUMN guardian_phone_lookup_hash DROP NOT NULL;
ALTER TABLE guardian_consents
  ADD COLUMN paper_consent_reference TEXT,
  ADD COLUMN verification_method TEXT,
  ADD COLUMN verified_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  ADD COLUMN verified_at TIMESTAMPTZ;
ALTER TABLE guardian_consents
  ADD CONSTRAINT guardian_consents_paper_reference_check CHECK (paper_consent_reference IS NULL OR length(trim(paper_consent_reference)) BETWEEN 4 AND 80),
  ADD CONSTRAINT guardian_consents_verification_method_check CHECK (verification_method IS NULL OR verification_method = 'in_person_paper'),
  ADD CONSTRAINT guardian_consents_paper_verification_check CHECK (
    (paper_consent_reference IS NULL AND verification_method IS NULL AND verified_by IS NULL AND verified_at IS NULL)
    OR (paper_consent_reference IS NOT NULL AND verification_method = 'in_person_paper' AND verified_by IS NOT NULL AND verified_at IS NOT NULL)
  );
CREATE UNIQUE INDEX guardian_consents_paper_reference_unique_idx ON guardian_consents (paper_consent_reference) WHERE paper_consent_reference IS NOT NULL;
COMMIT;