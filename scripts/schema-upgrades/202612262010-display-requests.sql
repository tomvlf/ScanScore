-- Pairing a big screen by scanning it: the screen asks for a request and shows
-- its code as a QR code; a host scans and approves it; the screen then claims a
-- display session with a second secret that only the screen knows.
-- Only HMACs are stored, never the code or the secret.
-- Fresh installs get the table from postgres-init/003-schema.sql.
CREATE TABLE IF NOT EXISTS display_requests(
 code_hash bytea PRIMARY KEY,
 claim_hash bytea NOT NULL UNIQUE,
 room_id uuid REFERENCES rooms ON DELETE CASCADE,
 expires_at timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS display_requests_expiry ON display_requests(expires_at);
-- 004-runtime-grants.sql revokes all runtime rights on every run; this file
-- sorts after it, so the grant applies every time. An approval may only set the
-- room and the expiry.
GRANT SELECT,INSERT,DELETE ON display_requests TO scanscore_runtime;
GRANT UPDATE(room_id,expires_at) ON display_requests TO scanscore_runtime;
