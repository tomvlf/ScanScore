# Rounds with a theme and a podium

- A quiz can have rounds. "Ronde toevoegen" or "Ronde hier" in the editor gives a round a
  theme, optionally in both languages. The big screen shows the theme before the first
  question of the round.
- After the last question of a round the red button shows a podium with the top 3, then
  goes to the next round. The podium can be skipped, and the full standings can follow it.
  Tied players share a step. A quiz with rounds ends on the podium. The podium is also in
  the menu for every other game.
- `question.next` and `game.start` put the theme on the big screen in the same commit, so
  the new question never flashes first.
- New columns `round_title` and `round_title_alt` on `quiz_questions` and
  `game_questions`; `rooms.display_mode` also accepts `round` and `podium`. Upgrade:
  `scripts/schema-upgrades/202612262121-quiz-rounds.sql`.
- Quiz exports include the rounds. Older files still import.
