BEGIN;
CREATE TABLE user_notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category TEXT NOT NULL CHECK (category IN ('participation','assembly','committee','stakeholder','account','system')),
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 3 AND 120),
  message TEXT NOT NULL CHECK (length(trim(message)) BETWEEN 3 AND 500),
  href TEXT,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX user_notifications_user_created_idx ON user_notifications(user_id,created_at DESC);
CREATE INDEX user_notifications_unread_idx ON user_notifications(user_id,created_at DESC) WHERE read_at IS NULL;
COMMIT;
