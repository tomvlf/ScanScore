-- Reverse QR scanning: immutable scan modes plus mutable active exclusions.
-- Fresh installations receive the same model from postgres-init/003-schema.sql.
ALTER TABLE game_scans ADD COLUMN IF NOT EXISTS scan_mode varchar(10) NOT NULL DEFAULT 'normal';
ALTER TABLE game_scans DROP CONSTRAINT IF EXISTS game_scans_scan_mode_check;
ALTER TABLE game_scans ADD CONSTRAINT game_scans_scan_mode_check CHECK(scan_mode IN ('normal','reverse'));

CREATE TABLE IF NOT EXISTS question_exclusions(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 room_id uuid NOT NULL REFERENCES rooms ON DELETE CASCADE,
 question_id uuid NOT NULL REFERENCES game_questions ON DELETE CASCADE,
 player_id uuid NOT NULL REFERENCES players ON DELETE RESTRICT,
 idempotency_key uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(question_id,player_id),
 FOREIGN KEY(room_id,idempotency_key) REFERENCES game_scans(room_id,idempotency_key)
);

CREATE INDEX IF NOT EXISTS game_scans_question ON game_scans(question_id);
CREATE INDEX IF NOT EXISTS question_exclusions_question ON question_exclusions(question_id);

-- This file sorts after 004-runtime-grants.sql, which revokes and reapplies
-- runtime privileges on every Compose startup.
GRANT SELECT,INSERT,DELETE ON question_exclusions TO scanscore_runtime;
