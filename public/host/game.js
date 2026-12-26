'use strict';

/* P4-2 lane C: game start, question navigation and winner corrections, moved
   out of public/app.js. Classic script loaded by index.html after
   host/transfer.js; top-level names are shared with every other page script,
   so do not redeclare names that live in app.js, public/scores.js or the
   other host/*.js files. Calls into other lanes (send, toast, ask, page,
   cameraAction, ...) resolve at runtime, after every script has loaded. */

/* ---------- Game helpers ---------- */

function currentQuestion() {
  return state?.game?.questions.find(question => question.ordinal === state.game.question);
}

function canScore() {
  return !!state?.game && state.game.id === state.activeGameId;
}

function gameAction(type, extra = {}) {
  if (!canScore()) {
    toast('Open eerst het actieve spel.');
    return false;
  }
  return send({ type, gameId: state.game.id, questionId: currentQuestion().id, ...extra });
}

/* ---------- Game-start form ---------- */

function renderQuizPicker() {
  const select = $('#quizSelect');
  if (!select) return;
  const previous = select.value;
  const quizzes = state?.quizzes || [];
  select.innerHTML =
    '<option value="">Snel spel zonder quiz</option>' +
    quizzes
      .map(
        quiz =>
          `<option value="${quiz.id}">${scoreEscape(quiz.title)} · ${quiz.questions.length} ${quiz.questions.length === 1 ? 'vraag' : 'vragen'}</option>`
      )
      .join('');
  select.value = quizzes.some(quiz => quiz.id === previous) ? previous : '';
  updateGameFormMode();
}

function updateGameFormMode() {
  const select = $('#quizSelect');
  if (!select) return;
  const quiz = (state?.quizzes || []).find(entry => entry.id === select.value);
  $('#gameForm').classList.toggle('quiz-mode', !!quiz);
  $('#pointsField').classList.toggle('hidden', !!quiz);
  $('#presets').classList.toggle('hidden', !!quiz);
  const points = $('#pointsPerQuestion');
  points.disabled = !!quiz;
  points.required = !quiz;
  $('#startGameLabel').textContent = quiz ? 'Quiz starten' : 'Spel starten';
  if (quiz) {
    const total = quiz.questions.reduce((sum, question) => sum + question.points, 0);
    $('#quizHint').textContent =
      `${quiz.questions.length} ${quiz.questions.length === 1 ? 'vraag' : 'vragen'} · ${formatPoints(total)} punten in totaal. De punten per vraag komen uit de quiz.`;
  } else {
    $('#quizHint').textContent = (state?.quizzes || []).length
      ? 'Kies een quiz, of laat dit leeg voor een snel spel zonder voorbereide vragen.'
      : 'Nog geen quizzen. Maak er een via Quizzen, of start hier een snel spel.';
  }
}

/* ---------- Current question card ---------- */

function renderCurrentQuestion(game, question) {
  const box = $('#currentQuestion');
  if (!box) return;
  const hasContent = !!(game && question && (question.prompt || question.imageId));
  box.classList.toggle('hidden', !hasContent);
  if (!hasContent) return;
  const hasImage = !!question.imageId;
  box.classList.toggle('no-media', !hasImage);
  $('#questionMedia').classList.toggle('hidden', !hasImage);
  $('#questionLabel').textContent =
    `Vraag ${question.ordinal}${game.questionCount ? ` van ${game.questionCount}` : ''}`;
  $('#questionPrompt').textContent = question.prompt || '';
  $('#questionMeta').textContent = [
    game.quizTitle,
    `${formatPoints(question.points)} punten`,
    game.endedAt ? 'gestopt' : ''
  ]
    .filter(Boolean)
    .join(' · ');
  if (hasImage) {
    $('#questionMedia').classList.remove('hidden');
    const image = $('#questionImage');
    const src = question.imageUrl || `/api/images/${question.imageId}`;
    if (!image.getAttribute || image.getAttribute('src') !== src) {
      image.src = src;
      image.alt = question.prompt || 'Vraagafbeelding';
    }
  }
  // The host always receives answers in the state snapshot; the public
  // scoreboard only after the host reveals them (answer.reveal).
  const answerBox = $('#questionAnswer');
  const hasAnswer = !!question.answer;
  answerBox.classList.toggle('hidden', !hasAnswer);
  if (hasAnswer) {
    $('#answerText').textContent = question.answer;
    const alt = question.answerAlt || '';
    $('#answerAlt').textContent = alt;
    $('#answerAlt').classList.toggle('hidden', !alt);
    $('#revealAnswerLabel').textContent = question.answerRevealed ? 'Verberg op scoreboard' : 'Toon op scoreboard';
    $('#revealAnswer').classList.toggle('revealed', !!question.answerRevealed);
  }
}

$('#questionImage').onerror = () => {
  $('#questionMedia').classList.add('hidden');
  $('#currentQuestion').classList.add('no-media');
};

/* ---------- Game controls ---------- */

$('#gameForm').onsubmit = event => {
  event.preventDefault();
  if (!$('#gameForm').reportValidity()) return;
  const quizId = $('#quizSelect').value;
  if (quizId) {
    if (send({ type: 'game.start', quizId })) toast('Quiz gestart.');
    return;
  }
  if (send({ type: 'game.start', pointsPerQuestion: Number($('#pointsPerQuestion').value) }))
    $('#pointsPerQuestion').value = '';
};

$('#quizSelect').onchange = updateGameFormMode;

$$('[data-points]').forEach(button => {
  button.onclick = () => {
    $('#pointsPerQuestion').value = button.dataset.points;
    $('#pointsPerQuestion').focus();
  };
});

$('#stopGame').onclick = async () => {
  if (
    await ask(
      'Spel stoppen?',
      'De scores blijven bewaard, maar daarna zijn geen correcties meer mogelijk.',
      'Spel stoppen'
    )
  )
    gameAction('game.stop');
};

$('#next').onclick = async () => {
  if (state?.game?.questionCount && state.game.question >= state.game.questionCount) {
    if (
      await ask(
        'Quiz afronden?',
        'Alle vragen zijn gespeeld. De scores blijven bewaard in de spelhistoriek.',
        'Quiz afronden'
      )
    )
      gameAction('game.stop');
    return;
  }
  gameAction('question.next');
};

$('#previous').onclick = () => {
  const previous = state.game.questions.find(question => question.ordinal === state.game.question - 1);
  if (previous) gameAction('question.select', { targetQuestionId: previous.id });
};

$('#questionSelect').onchange = () => gameAction('question.select', { targetQuestionId: $('#questionSelect').value });
$('#questionStepper').onclick = event => {
  const button = event.target.closest?.('[data-step]');
  if (button && canScore()) gameAction('question.select', { targetQuestionId: button.dataset.step });
};
$('#gameHistory').onchange = () => {
  if (ws?.readyState === 1) send({ type: 'game.select', gameId: $('#gameHistory').value || null });
};
$('#undo').onclick = () => gameAction('award.undo');

$('#revealAnswer').onclick = () => {
  const question = currentQuestion();
  if (!question || !question.answer) return;
  const revealed = !question.answerRevealed;
  // The answer belongs to the question view: show that instead of the scores.
  if (gameAction('answer.reveal', { revealed }) && revealed && state.displayMode !== 'question')
    send({ type: 'display.mode', mode: 'question' });
};

$('#winners').onclick = event => {
  const button = event.target.closest('[data-remove-winner]');
  if (button) gameAction('winner.remove', { playerId: button.dataset.removeWinner });
};

$('#viewGame').onclick = () => {
  send({ type: 'game.select', gameId: $('#gameHistory').value });
  page('scores');
};

$('#returnToGame').onclick = () => send({ type: 'game.select', gameId: null });
