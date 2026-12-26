# The host sees what the big screen shows

- While the big screen shows the round theme, the standings or the podium, the play page
  shows the same in place of the question. A long standings list scrolls in its own box.
- `boardView()`, `podiumSteps()` and `standingsRows()` moved to `public/scores.js`: the
  public screen and the host page decide and draw from the same code.
