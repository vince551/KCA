BEGIN;
ALTER TABLE users ADD COLUMN username TEXT;
ALTER TABLE users ADD CONSTRAINT users_username_format CHECK (username IS NULL OR username ~ '^[a-z][a-z0-9_.]{2,23}$');
CREATE UNIQUE INDEX users_username_unique_idx ON users(username) WHERE username IS NOT NULL;
COMMIT;
