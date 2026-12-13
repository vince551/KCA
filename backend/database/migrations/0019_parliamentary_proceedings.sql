-- Parliamentary points of order, Speaker rulings and official proceedings record.
BEGIN;

CREATE TABLE assembly_proceedings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sitting_id uuid NOT NULL REFERENCES sittings(id) ON DELETE RESTRICT,
  motion_id uuid REFERENCES motions(id) ON DELETE RESTRICT,
  actor_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  entry_type text NOT NULL CHECK (entry_type IN ('point_of_order','speaker_ruling','sitting_status','motion_status','amendment_decision','debate_turn_started','debate_turn_ended','vote_result')),
  content text NOT NULL CHECK (char_length(btrim(content)) BETWEEN 5 AND 3000),
  status text NOT NULL DEFAULT 'recorded' CHECK (status IN ('pending','upheld','overruled','noted','recorded')),
  response_to_id uuid REFERENCES assembly_proceedings(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX assembly_proceedings_sitting_created_idx
  ON assembly_proceedings (sitting_id, created_at, id);
CREATE INDEX assembly_proceedings_motion_created_idx
  ON assembly_proceedings (motion_id, created_at)
  WHERE motion_id IS NOT NULL;
CREATE UNIQUE INDEX assembly_proceedings_single_ruling_idx
  ON assembly_proceedings (response_to_id)
  WHERE entry_type='speaker_ruling' AND response_to_id IS NOT NULL;

COMMIT;
