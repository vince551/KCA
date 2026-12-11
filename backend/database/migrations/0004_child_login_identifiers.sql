-- Sauti Yetu child login identifiers
-- Migration: 0004_child_login_identifiers.sql
-- Child accounts use a generated non-sensitive login ID plus their passphrase.
-- Guardian phone lookup is non-unique because siblings may share a guardian.

BEGIN;

ALTER TABLE users
  DROP CONSTRAINT IF EXISTS users_guardian_phone_lookup_hash_key;

CREATE INDEX IF NOT EXISTS users_guardian_phone_lookup_hash_idx
  ON users(guardian_phone_lookup_hash)
  WHERE guardian_phone_lookup_hash IS NOT NULL;

ALTER TABLE users
  ADD COLUMN child_login_id_hash BYTEA;

CREATE UNIQUE INDEX users_child_login_id_hash_unique_idx
  ON users(child_login_id_hash)
  WHERE child_login_id_hash IS NOT NULL;

COMMIT;
