# Quizantwoorden en onthullen op het scoreboard

- Optional `answer`/`answer_alt` columns on `quiz_questions`, snapshotted into
  `game_questions` at game start, plus an `answer_reveals` table (a row means
  the answer is revealed) so `game_questions` stays append-only for the
  runtime role. Fresh installs via `postgres-init/003-schema.sql`, existing
  volumes via the idempotent upgrade
  `scripts/schema-upgrades/202612260901-bilingual-answers.sql`.
- The quiz editor has answer fields in both languages; quiz save, import and
  the versioned export format (still version 1, fields optional) carry them.
- New host-only WebSocket action `answer.reveal` (question scope) reveals or
  hides the current question's answer. The state snapshot withholds answers
  from display clients until the question is revealed; hosts always receive
  them. The raw snake_case answer columns never leave the snapshot.
- The host question card shows the answer with a **Toon/Verberg op scoreboard**
  button; the public question stage animates the revealed answer in, following
  the display language choice (reduced motion respected).
