CREATE TABLE IF NOT EXISTS assembly_broadcast_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sitting_id UUID NOT NULL REFERENCES sittings(id) ON DELETE CASCADE,
  actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'live_source_changed','recording_source_changed','live_published','live_unpublished',
    'recording_published','recording_unpublished','configuration_checked','live_retired'
  )),
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS assembly_broadcast_events_sitting_created_idx
  ON assembly_broadcast_events(sitting_id,created_at DESC);
