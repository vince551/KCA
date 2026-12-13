BEGIN;

CREATE TABLE motion_voice_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  motion_id uuid NOT NULL REFERENCES motions(id) ON DELETE RESTRICT,
  concern_id uuid NOT NULL REFERENCES concerns(id) ON DELETE RESTRICT,
  linked_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT motion_voice_links_motion_concern_key UNIQUE (motion_id, concern_id)
);

CREATE INDEX motion_voice_links_concern_idx ON motion_voice_links (concern_id);
CREATE INDEX motion_voice_links_motion_idx ON motion_voice_links (motion_id);

COMMIT;
