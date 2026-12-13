-- Align Speaker with official email/password credentials.
-- Only public_child and delegate accounts use child passphrases.
BEGIN;

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_check1;
ALTER TABLE users
  ADD CONSTRAINT users_credential_type_check
  CHECK (
    (
      role IN ('public_child', 'delegate')
      AND passphrase_hash IS NOT NULL
      AND password_hash IS NULL
    )
    OR
    (
      role NOT IN ('public_child', 'delegate')
      AND password_hash IS NOT NULL
      AND passphrase_hash IS NULL
    )
    OR status = 'pending'
  );

ALTER TABLE users DROP CONSTRAINT IF EXISTS adult_accounts_require_email;
ALTER TABLE users
  ADD CONSTRAINT adult_accounts_require_email
  CHECK (
    role IN ('public_child', 'delegate')
    OR email_normalized IS NOT NULL
    OR status = 'pending'
  );

COMMIT;
