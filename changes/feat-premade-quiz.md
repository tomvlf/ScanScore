# Premade quiz Trivia Time

- The quiz deck from Quiz.pptx (71 multiple-choice questions across eight
  themes, each with its picture and three options) ships in `premade/`
  (`quiz.json` manifest + downscaled JPEG images, ~7.7 MB total).
- `lib/core/premade.js` validates the manifest field by field (prompt/answer
  length limits, contained image paths, mime sniffing) and caches it per
  rootDir; a damaged manifest yields no quiz instead of breaking startup.
- Every new room is seeded with the quiz at creation (rooms feature, inside a
  savepoint so a failing seed never blocks room creation; the seed is audited
  as `premade_quiz_seeded`). Existing rooms are untouched.
- Question prompts carry the numbered options (newlines rendered with
  `white-space: pre-line` on the host card and the public stage); answers use
  the answer fields from the answer-reveal feature, 10 points per question.
  The answer key was determined per question from the pictures (logo and
  painting slides inspected up close) and web sources; a handful of
  debatable questions (koe/melk, Tom Waes, oudste pretpark, poolbiljart,
  sterkste spier) follow the sources, not necessarily the deck author's intent.
- Dockerfile copies `premade/` into the image; docs and the feature contract
  are updated. `lib/app.js` now always exposes the resolved rootDir on
  `ctx.deps` so shipped content loads outside the test seam as well.
