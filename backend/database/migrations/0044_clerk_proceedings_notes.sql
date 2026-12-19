-- Permit Clerk-authored procedural notes in the official proceedings timeline.
BEGIN;
ALTER TABLE assembly_proceedings DROP CONSTRAINT IF EXISTS assembly_proceedings_entry_type_check;
ALTER TABLE assembly_proceedings ADD CONSTRAINT assembly_proceedings_entry_type_check CHECK (entry_type IN ('point_of_order','speaker_ruling','motion_status','amendment_decision','debate_turn_started','debate_turn_ended','vote_result','clerk_record'));
COMMIT;
