-- A timer per question, in seconds; 0 means no timer. Existing quizzes get the
-- default of one minute. The limit is copied into the game with the question.
ALTER TABLE quiz_questions ADD COLUMN IF NOT EXISTS time_limit integer NOT NULL DEFAULT 60
 CHECK(time_limit BETWEEN 0 AND 3600);
ALTER TABLE game_questions ADD COLUMN IF NOT EXISTS time_limit integer;
-- When the current question first came on the big screen; null until then.
ALTER TABLE games ADD COLUMN IF NOT EXISTS question_started_at timestamptz;
