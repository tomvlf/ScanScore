# Browser suite with the premade quiz

- Every new room now contains the premade **Trivia Time** quiz, so the browser
  suite can no longer assume that `#quizList` holds only the quiz it creates.
- The quiz-card assertion and start-button lookup are scoped to the exact
  **Browser test quiz** heading, keeping the suite independent of other quizzes.
