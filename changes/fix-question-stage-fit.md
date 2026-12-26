# Vraag en antwoord passen op het publieke scherm

- Multiple choice prompts (all of **Trivia Time**) pushed the options and the
  revealed answer below the visible screen. The question stage now has the
  height of the window: the image shrinks first, then `fitQuestionStage()` in
  `public/scores.js` scales the text down until everything fits. Slides that
  already fitted keep their text size. The editor preview uses the same logic.
- The **Splitscreen** template now has a place for the revealed answer.
