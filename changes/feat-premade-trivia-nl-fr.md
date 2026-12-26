# Trivia Time goes bilingual (Dutch/French)

- The premade quiz manifest now supports an optional `promptAlt` (translation)
  and `answerAlt` per question; `lib/core/premade.js` validates and seeds them
  into `quiz_questions.prompt_alt` / `answer_alt`.
- Trivia Time ships as a Dutch/French deck: `languageSecondary` is now
  `Frans` and all 71 questions carry a French translation of the prompt
  (including the answer options) and of the correct answer. The correct answer
  sits on the same option position in both languages.
- Existing rooms keep their already-seeded copy (delivery is once-only); the
  bilingual content reaches rooms that receive the quiz after this change.
