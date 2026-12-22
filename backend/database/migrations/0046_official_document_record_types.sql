BEGIN;

ALTER TABLE official_documents
  DROP CONSTRAINT IF EXISTS official_documents_document_type_check;

ALTER TABLE official_documents
  ADD CONSTRAINT official_documents_document_type_check
  CHECK (document_type IN (
    'agenda',
    'minutes',
    'resolution',
    'petition',
    'committee_report',
    'official_notice',
    'supporting_paper',
    'other'
  ));

COMMIT;
