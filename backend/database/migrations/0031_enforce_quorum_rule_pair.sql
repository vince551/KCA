ALTER TABLE sittings
  DROP CONSTRAINT IF EXISTS sittings_quorum_rule_pair_check;

ALTER TABLE sittings
  ADD CONSTRAINT sittings_quorum_rule_pair_check CHECK (
    (quorum_rule_type IS NULL AND quorum_rule_value IS NULL)
    OR
    (quorum_rule_type IS NOT NULL AND quorum_rule_value IS NOT NULL
      AND quorum_rule_type = 'percentage' AND quorum_rule_value BETWEEN 1 AND 100)
    OR
    (quorum_rule_type IS NOT NULL AND quorum_rule_value IS NOT NULL
      AND quorum_rule_type = 'count' AND quorum_rule_value BETWEEN 1 AND 1000)
  );
