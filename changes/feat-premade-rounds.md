# Round pictures, and rounds in the premade quiz

- A round can have a picture, shown above its theme on the big screen. The quiz editor has
  a picture field next to the theme. The picture follows the round when questions move, is
  copied into the game and is part of exports; older export files still import.
- The premade quiz Trivia Time now has its rounds, each with a theme and a picture: Dieren,
  Logo's, Showbizz, Trivia, Sport, Biologie, Kunst, Afkortingen and a new Finale with one
  task to carry out (72 questions in total).
- The Biologie picture is Leonardo da Vinci's Vitruvian Man (public domain, Wikimedia
  Commons).
- `premade/quiz.json` accepts `roundTitle`, `roundTitleAlt` and `roundImage` on the first
  question of a round.
- New column `round_image_id` on `quiz_questions` and `game_questions`. Upgrade:
  `scripts/schema-upgrades/202612262215-round-images.sql`. The hourly clean-up of unused
  images keeps the pictures of rounds.
- Rooms that already received the quiz keep their copy unchanged, as with every content
  change.
