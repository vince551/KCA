BEGIN;

CREATE TABLE agenda_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sitting_id UUID NOT NULL REFERENCES sittings(id) ON DELETE RESTRICT,
  item_number INTEGER NOT NULL CHECK (item_number > 0),
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 5 AND 240),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 4000),
  estimated_minutes SMALLINT CHECK (estimated_minutes IS NULL OR estimated_minutes BETWEEN 1 AND 180),
  linked_motion_id UUID REFERENCES motions(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published')),
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at TIMESTAMPTZ,
  UNIQUE (sitting_id,item_number)
);

CREATE INDEX agenda_items_sitting_order_idx ON agenda_items(sitting_id,item_number);

COMMIT;