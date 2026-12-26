-- An optional picture on the theme screen of a round. Like the title, it sits
-- on the first question of the round and is copied into the game.
ALTER TABLE quiz_questions ADD COLUMN IF NOT EXISTS round_image_id uuid REFERENCES quiz_images(id) ON DELETE RESTRICT;
ALTER TABLE game_questions ADD COLUMN IF NOT EXISTS round_image_id uuid REFERENCES quiz_images(id) ON DELETE RESTRICT;
