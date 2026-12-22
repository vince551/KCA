BEGIN;

ALTER TABLE motions
  ADD COLUMN decision_category TEXT,
  ADD COLUMN decision_yes_required INTEGER,
  ADD COLUMN decision_valid_votes INTEGER,
  ADD COLUMN decision_passed BOOLEAN,
  ADD COLUMN decision_recorded_at TIMESTAMPTZ;

ALTER TABLE motions
  ADD CONSTRAINT motions_decision_category_check
    CHECK (decision_category IS NULL OR decision_category IN ('ordinary','important','charter_amendment')),
  ADD CONSTRAINT motions_decision_result_snapshot_check
    CHECK (
      (decision_yes_required IS NULL AND decision_valid_votes IS NULL AND decision_passed IS NULL AND decision_recorded_at IS NULL)
      OR
      (decision_category IS NOT NULL AND decision_yes_required IS NOT NULL AND decision_yes_required >= 0
       AND decision_valid_votes IS NOT NULL AND decision_valid_votes >= 0
       AND decision_passed IS NOT NULL AND decision_recorded_at IS NOT NULL)
    );

CREATE INDEX motions_decision_category_idx
  ON motions(decision_category, status, created_at DESC);

COMMIT;
