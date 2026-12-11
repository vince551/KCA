-- Align credential constraints with the public-child, delegate and speaker account family.
-- Speaker accounts authenticate with child login IDs and passphrases, not adult email/password.
BEGIN;

ALTER TABLE users DROP CONSTRAINT IF EXISTS adult_accounts_require_email;
ALTER TABLE users
  ADD CONSTRAINT adult_accounts_require_email
  CHECK (
    role IN ('public_child', 'delegate', 'speaker')
    OR email_normalized IS NOT NULL
    OR status = 'pending'
  );

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_check1;
ALTER TABLE users
  ADD CONSTRAINT users_check1
  CHECK (
    (
      role IN ('public_child', 'delegate', 'speaker')
      AND passphrase_hash IS NOT NULL
      AND password_hash IS NULL
    )
    OR (
      role NOT IN ('public_child', 'delegate', 'speaker')
      AND password_hash IS NOT NULL
      AND passphrase_hash IS NULL
    )
    OR status = 'pending'
  );

COMMIT;
