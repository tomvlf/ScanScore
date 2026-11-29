-- Quiz question images are optional: text-only questions are allowed.
-- Fresh installs get the nullable column from postgres-init/003-schema.sql.
ALTER TABLE quiz_questions ALTER COLUMN image_id DROP NOT NULL;
