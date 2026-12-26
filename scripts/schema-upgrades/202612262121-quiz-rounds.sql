-- Rounds in a quiz: a question with a round title is the first of a new round.
-- The title is copied into the game with the other question texts.
ALTER TABLE quiz_questions ADD COLUMN IF NOT EXISTS round_title varchar(80)
 CHECK(round_title IS NULL OR length(btrim(round_title)) BETWEEN 1 AND 80);
ALTER TABLE quiz_questions ADD COLUMN IF NOT EXISTS round_title_alt varchar(80)
 CHECK(round_title_alt IS NULL OR length(btrim(round_title_alt)) BETWEEN 1 AND 80);
ALTER TABLE game_questions ADD COLUMN IF NOT EXISTS round_title varchar(80);
ALTER TABLE game_questions ADD COLUMN IF NOT EXISTS round_title_alt varchar(80);
-- The big screen can also show the theme of a round and the podium.
ALTER TABLE rooms DROP CONSTRAINT IF EXISTS rooms_display_mode_check;
ALTER TABLE rooms ADD CONSTRAINT rooms_display_mode_check
 CHECK(display_mode IN ('scores','question','round','podium'));
