# A timer per question

- Every quiz question has a time limit: one minute by default, another time, or no timer.
  Existing quizzes get one minute. A new question takes the time of the one before it.
- The big screen and the play page count down from the moment the question is first on the
  big screen, not while the round theme is. The last ten seconds stand out. At 0:00 nothing
  happens by itself; revealing the answer removes the timer.
- The server stores the start and sends the elapsed time, so a reload or a second device
  continues the same countdown.
- New columns `time_limit` on `quiz_questions` and `game_questions`, and
  `question_started_at` on `games`. Upgrade:
  `scripts/schema-upgrades/202612270015-question-timer.sql`.
- Quiz exports include the time limit. Older files get one minute.
