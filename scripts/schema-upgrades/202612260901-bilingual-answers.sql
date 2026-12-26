-- Optional answer per question in both languages, snapshot into the game
-- session. The reveal flag lives in its own table (a row means "revealed")
-- because game_questions is append-only for the runtime role.
-- The answer reaches display clients only after the host reveals it.
ALTER TABLE quiz_questions ADD COLUMN IF NOT EXISTS answer varchar(500)
 CHECK(answer IS NULL OR length(btrim(answer)) BETWEEN 1 AND 500);
ALTER TABLE quiz_questions ADD COLUMN IF NOT EXISTS answer_alt varchar(500)
 CHECK(answer_alt IS NULL OR length(btrim(answer_alt)) BETWEEN 1 AND 500);
ALTER TABLE game_questions ADD COLUMN IF NOT EXISTS answer varchar(500);
ALTER TABLE game_questions ADD COLUMN IF NOT EXISTS answer_alt varchar(500);
CREATE TABLE IF NOT EXISTS answer_reveals(
 question_id uuid PRIMARY KEY REFERENCES game_questions ON DELETE CASCADE,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
GRANT SELECT,INSERT,DELETE ON answer_reveals TO scanscore_runtime;
