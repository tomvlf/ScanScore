-- Deliver the premade quiz to rooms that existed before it shipped.
-- premade_seeded=false makes the app add the quiz at the next host login and
-- set the flag; a host who deletes the quiz afterwards does not get it back.
-- Fresh installs get both columns from postgres-init/003-schema.sql.
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS premade_seeded boolean NOT NULL DEFAULT false;
-- Images shipped with the app do not count toward the room's image quota.
ALTER TABLE quiz_images ADD COLUMN IF NOT EXISTS premade boolean NOT NULL DEFAULT false;
-- Rooms created between the first premade release and this file already got
-- the quiz at creation; the audit event is the only trace of that.
UPDATE rooms r SET premade_seeded=true
 WHERE NOT r.premade_seeded
  AND EXISTS(SELECT 1 FROM audit_events a WHERE a.room_id=r.id AND a.event_type='premade_quiz_seeded');
