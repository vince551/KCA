-- Child accounts authenticate with a generated Sauti Yetu login ID and passphrase.
-- Guardian contact is no longer a mandatory platform-wide registration field.
BEGIN;

DO $$
DECLARE
  constraint_record RECORD;
BEGIN
  FOR constraint_record IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'users'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%guardian_phone_lookup_hash IS NOT NULL%'
  LOOP
    EXECUTE format('ALTER TABLE users DROP CONSTRAINT %I', constraint_record.conname);
  END LOOP;
END;
$$;

COMMIT;
