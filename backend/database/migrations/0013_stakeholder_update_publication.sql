BEGIN;
ALTER TABLE stakeholder_updates
  ADD COLUMN publication_status TEXT NOT NULL DEFAULT 'private'
    CHECK (publication_status IN ('private','pending','published','rejected')),
  ADD COLUMN public_summary TEXT,
  ADD COLUMN reviewed_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  ADD COLUMN reviewed_at TIMESTAMPTZ,
  ADD COLUMN publication_reason TEXT CHECK (publication_reason IS NULL OR length(publication_reason)<=500);
ALTER TABLE stakeholder_updates
  ADD CONSTRAINT stakeholder_update_publication_complete CHECK (
    publication_status <> 'published'
    OR (public_summary IS NOT NULL AND length(trim(public_summary)) BETWEEN 10 AND 1000 AND reviewed_by IS NOT NULL)
  );
CREATE INDEX stakeholder_updates_publication_queue_idx
  ON stakeholder_updates(publication_status,created_at DESC);
COMMIT;