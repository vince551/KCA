-- Stable chamber seats for verified delegate accounts.
-- Speaker presides from the fixed central chair and is not assigned a delegate seat.
CREATE TABLE IF NOT EXISTS assembly_delegate_seats (
  seat_number integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL UNIQUE REFERENCES users(id) ON DELETE RESTRICT,
  assigned_at timestamptz NOT NULL DEFAULT now()
);

-- Preserve a consistent seat order for delegates who have already attended sittings.
INSERT INTO assembly_delegate_seats (user_id)
SELECT user_id
FROM (
  SELECT sa.user_id, MIN(sa.joined_at) AS first_attended
  FROM sitting_attendance sa
  JOIN users u ON u.id=sa.user_id
  WHERE u.role='delegate'
  GROUP BY sa.user_id
  ORDER BY MIN(sa.joined_at),sa.user_id
) existing
ON CONFLICT (user_id) DO NOTHING;

CREATE INDEX IF NOT EXISTS assembly_delegate_seats_assigned_at_idx
  ON assembly_delegate_seats(assigned_at);
