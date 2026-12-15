ALTER TABLE user_notifications
  DROP CONSTRAINT IF EXISTS user_notifications_category_check;

ALTER TABLE user_notifications
  ADD CONSTRAINT user_notifications_category_check
  CHECK (category IN ('participation','assembly','committee','stakeholder','account','system','broadcast_incident'));
