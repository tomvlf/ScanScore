-- Display pairing codes (P3-3): the host issues an 8-character code on the
-- host screen; the public scoreboard exchanges it once for a display session.
-- Only the HMAC of a code is stored, never the code itself.
-- Fresh installs get the table from postgres-init/003-schema.sql.
CREATE TABLE IF NOT EXISTS display_pairings(
 hash bytea PRIMARY KEY,
 room_id uuid NOT NULL REFERENCES rooms ON DELETE CASCADE,
 expires_at timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS display_pairings_expiry ON display_pairings(expires_at);
-- 004-runtime-grants.sql revokes all runtime rights and re-grants a fixed
-- list on every run; this file sorts after it, so the grant applies every time.
GRANT SELECT,INSERT,DELETE ON display_pairings TO scanscore_runtime;
