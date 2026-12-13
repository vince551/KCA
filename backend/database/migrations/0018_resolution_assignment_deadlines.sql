-- Add a dated implementation commitment to each resolution assignment.
BEGIN;
ALTER TABLE stakeholder_assignments
  ADD COLUMN due_at TIMESTAMPTZ;
CREATE INDEX stakeholder_assignments_due_at_idx
  ON stakeholder_assignments (due_at)
  WHERE revoked_at IS NULL AND due_at IS NOT NULL;
COMMIT;
