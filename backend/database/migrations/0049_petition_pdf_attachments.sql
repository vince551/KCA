BEGIN;
ALTER TABLE official_documents ADD COLUMN petition_id UUID REFERENCES petitions(id) ON DELETE RESTRICT;
ALTER TABLE official_documents DROP CONSTRAINT IF EXISTS official_documents_check;
ALTER TABLE official_documents ADD CONSTRAINT official_documents_parent_check
  CHECK (num_nonnulls(sitting_id,resolution_id,petition_id)>=1);
CREATE INDEX official_documents_petition_idx ON official_documents(petition_id,created_at DESC) WHERE petition_id IS NOT NULL;
COMMIT;
