BEGIN;

CREATE TABLE official_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sitting_id UUID REFERENCES sittings(id) ON DELETE RESTRICT,
  resolution_id UUID REFERENCES resolutions(id) ON DELETE RESTRICT,
  uploaded_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 3 AND 240),
  document_type TEXT NOT NULL CHECK (document_type IN ('agenda','minutes','resolution','official_notice','supporting_paper','other')),
  original_filename TEXT NOT NULL CHECK (length(trim(original_filename)) BETWEEN 1 AND 240),
  object_key TEXT NOT NULL UNIQUE,
  content_type TEXT NOT NULL CHECK (content_type='application/pdf'),
  byte_size BIGINT NOT NULL CHECK (byte_size BETWEEN 1 AND 15728640),
  status TEXT NOT NULL DEFAULT 'pending_upload' CHECK (status IN ('pending_upload','available','archived')),
  visibility TEXT NOT NULL DEFAULT 'internal' CHECK (visibility IN ('internal','published')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  uploaded_at TIMESTAMPTZ,
  published_at TIMESTAMPTZ,
  CHECK (sitting_id IS NOT NULL OR resolution_id IS NOT NULL)
);

CREATE INDEX official_documents_sitting_idx ON official_documents(sitting_id,created_at DESC);
CREATE INDEX official_documents_resolution_idx ON official_documents(resolution_id,created_at DESC);
CREATE INDEX official_documents_visibility_idx ON official_documents(visibility,status,created_at DESC);

COMMIT;