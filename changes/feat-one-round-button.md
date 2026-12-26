# Eén knop leidt de ronde

- One red button on the play page leads the round and the public screen follows:
  "Toon antwoord", "Toon stand", "Volgende vraag" and finally "Quiz afronden".
  "Stand overslaan" goes straight to the next question. The step follows from the
  server state, so a reload continues where the round was. No server changes.
- A quiz starts with its first question on the public screen.
- The console fits one phone screen (390 x 844) and hides the navigation while a
  game runs: 4 to 6 buttons instead of 92. The question list, the pot figures and
  the tips are gone.
- Everything else moved to "Menu": removing winners, what the public screen shows
  and in which language, another question, the other pages and stopping the game.
- The host sees the right choice marked in the question itself.
- The camera image is cropped instead of stretched, and scanning works in every
  step.
- The space bar presses the red button on a laptop. A double tap does not skip a
  step.
- The play page always opens the running game, also when another device started it.
- Fixed: "Start eerst een spel" no longer stays on screen after a game started, and
  the button bar no longer covers the answer on a laptop.
