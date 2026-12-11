-- Child accounts authenticate with a generated Sauti Yetu login ID and passphrase.
-- Guardian contact is not a mandatory registration or login field.
BEGIN;

ALTER TABLE users
  DROP CONSTRAINT IF EXISTS users_check;

COMMIT;
