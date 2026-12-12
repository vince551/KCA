BEGIN;

CREATE TABLE credential_recovery_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  token_hash BYTEA NOT NULL UNIQUE,
  issued_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 10 AND 500),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  CHECK (expires_at > created_at)
);

CREATE INDEX credential_recovery_user_expiry_idx ON credential_recovery_tokens(user_id,expires_at DESC);
CREATE INDEX credential_recovery_active_idx ON credential_recovery_tokens(token_hash,expires_at) WHERE used_at IS NULL;

COMMIT;