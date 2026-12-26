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

/* ---------- The round ---------- */

/* The red button leads the round and the big screen follows:
   'answer' (reveal it) -> 'standings' -> 'next' (question). Everything follows
   from the server state, so a reload or a second host device continues at the
   same step. 'question' only appears when the big screen shows the points while
   this question is still open, for example after a restart. A quick game has no
   question to show and always offers the next one. */
function roundStep(question = currentQuestion()) {
  if (!question || !(question.prompt || question.imageId)) return 'next';
  const open = !!question.answer && !question.answerRevealed;
  if (state.displayMode === 'question') return open ? 'answer' : 'standings';
  return open ? 'question' : 'next';
}

function isLastQuestion(game = state?.game) {
  return !!(game?.questionCount && game.question >= game.questionCount);
}

async function goToNextQuestion() {
  if (isLastQuestion()) {
    if (
      await ask(
        'Quiz afronden?',
        'Alle vragen zijn gespeeld. De scores blijven bewaard en het grote scherm toont de eindstand.',
        'Quiz afronden'
      )
    )
      gameAction('game.stop');
    return;
  }
  const quiz = !!state?.game?.questionCount;
  if (gameAction('question.next') && quiz && state.displayMode !== 'question')
    send({ type: 'display.mode', mode: 'question' });
}

function advanceRound() {
  const step = roundStep();
  if (step === 'answer') return gameAction('answer.reveal', { revealed: true });
  if (step === 'question') return send({ type: 'display.mode', mode: 'question' });
  if (step === 'standings') return send({ type: 'display.mode', mode: 'scores' });
  return goToNextQuestion();
}

/* ---------- Rendering the console ---------- */

/* While a game runs on the play page, the console has the whole screen. This
   page is only for the running game: when this device still looks at an older
   one, for example because another device started a new game, open the running
   game. Asked once per game, so a refusal cannot loop. */
let openedGameId = null;
function updatePlaying() {
  const onPlay = $('#play').classList.contains('active');
  if (canScore()) openedGameId = null;
  else if (onPlay && state?.activeGameId && openedGameId !== state.activeGameId) {
    openedGameId = state.activeGameId;
    send({ type: 'game.select', gameId: null });
  }
  document.body?.classList.toggle('playing', canScore() && onPlay);
}

function renderPlay(game, question) {
  const winners = question?.winners || [];
  const editable = canScore();

  if (lastQuestionId !== question?.id) {
    if (editable)
      feedback(
        'ready',
        `Vraag ${game.question}`,
        scanner ? 'Scan de eerste winnaar.' : 'Start de camera en scan een winnaar.'
      );
    lastQuestionId = question?.id;
  }

  $('#play').classList.toggle('is-playing', editable);
  $('#console').classList.toggle('hidden', !editable);
  $('#playHead').classList.toggle('hidden', !!state.activeGameId);
  $('#gameForm').classList.toggle('hidden', !!state.activeGameId);
  $('#gameStatus').textContent =
    game?.endedAt && !game.legacy
      ? `${game.quizTitle ? `“${game.quizTitle}”` : 'Het vorige spel'} is afgelopen. De stand vind je onder Scores.`
      : 'Kies een quiz, of speel zonder voorbereide vragen.';
  $('#returnToGame').classList.toggle('hidden', !state.activeGameId || editable);
  $('#liveBanner').classList.toggle('hidden', !state.activeGameId || editable);
  updatePlaying();
  if (!editable) $('#gameMenu').close?.();

  renderCurrentQuestion(question);
  renderRoundButton(game, question);
  renderWinners(question, winners, editable);
  renderDisplayMenu(game, question);

  $('#playTitle').textContent = game
    ? `Vraag ${game.question}${game.questionCount ? ` van ${game.questionCount}` : ''}`
    : '';
  $('#questionSelect').innerHTML = (game?.questions || [])
    .map(entry => {
      const prompt = entry.prompt ? ' · ' + splitPrompt(entry.prompt).question.slice(0, 48) : '';
      return `<option value="${entry.id}">${scoreEscape((entry.label || 'Vraag ' + entry.ordinal) + prompt)}</option>`;
    })
    .join('');
  $('#questionSelect').value = question?.id || '';
  $('#questionSelect').disabled = !editable;
  $('#previous').disabled = !editable || game.question === 1;
  $('#stopGame').disabled = !editable;
  $('#start').disabled = !editable;
}

function renderRoundButton(game, question) {
  const step = roundStep(question);
  const last = isLastQuestion(game);
  $('#next').textContent = {
    question: 'Toon vraag',
    answer: 'Toon antwoord',
    standings: 'Toon stand',
    next: last ? 'Quiz afronden' : 'Volgende vraag'
  }[step];
  $('#next').disabled = !canScore();
  $('#skipStandings').classList.toggle('hidden', step !== 'standings' || last);
  const shown = { answer: 'vraag', standings: question?.answer ? 'vraag met antwoord' : 'vraag' }[step] || 'stand';
  $('#tvState').textContent = `Groot scherm: ${shown}`;
}

/* The question as the host reads it. The right choice is marked at once: only
   the host sees this page. */
function renderCurrentQuestion(question) {
  const hasContent = !!(question && (question.prompt || question.imageId));
  $('#currentQuestion').classList.toggle('hidden', !hasContent);
  if (!hasContent) return;
  const { question: prompt, options } = splitPrompt(question.prompt);
  const right = question.answer ? answerOption(options, question.answer) : -1;
  $('#questionPrompt').textContent = prompt;
  $('#questionOptions').classList.toggle('hidden', !options.length);
  $('#questionOptions').innerHTML = options
    .map(
      (option, index) =>
        `<li${index === right ? ' class="correct"' : ''}><span>${scoreEscape(option.marker)}</span> ${scoreEscape(option.text)}${index === right ? icon('check') + '<span class="sr-only">(juist)</span>' : ''}</li>`
    )
    .join('');

  $('#questionMedia').classList.toggle('hidden', !question.imageId);
  if (question.imageId) {
    const image = $('#questionImage');
    const src = question.imageUrl || `/api/images/${question.imageId}`;
    if (!image.getAttribute || image.getAttribute('src') !== src) {
      image.src = src;
      image.alt = prompt || 'Vraagafbeelding';
    }
  }

  const separateAnswer = !!question.answer && right < 0;
  $('#questionAnswer').classList.toggle('hidden', !separateAnswer);
  $('#answerText').textContent = separateAnswer ? question.answer : '';
  $('#answerAlt').textContent = (separateAnswer && question.answerAlt) || '';
  $('#answerAlt').classList.toggle('hidden', !separateAnswer || !question.answerAlt);
}

$('#questionImage').onerror = () => $('#questionMedia').classList.add('hidden');

function renderWinners(question, winners, editable) {
  const names = winners.map(
    winner => state.players.find(player => player.id === winner.playerId)?.name || 'Onbekende speler'
  );
  $('#poolInfo').textContent = !question?.points
    ? ''
    : winners.length
      ? `${winners.length} ${winners.length === 1 ? 'winnaar' : 'winnaars'} · ${formatPoints(question.points / winners.length)} punten${winners.length === 1 ? '' : ' elk'}`
      : 'Nog geen winnaars';
  // The latest scan first: that is the one "Ongedaan" removes.
  $('#winnerNames').textContent = winners.length
    ? [...names].reverse().join(', ')
    : question?.points
      ? `${formatPoints(question.points)} punten te verdelen`
      : '';
  $('#undo').disabled = !editable || !winners.length;
  $('#winnerCount').textContent = winners.length;
  $('#winners').innerHTML = winners.length
    ? winners
        .map(
          (winner, index) => `<li>
          <span class="winner-name">${scoreEscape(names[index])}</span>
          <b class="winner-points">${formatPoints(winner.points)}</b>
          ${editable ? `<button class="remove-winner" type="button" data-remove-winner="${winner.playerId}" aria-label="${scoreEscape(names[index])} uit deze vraag verwijderen" title="Verwijder uit deze vraag">${icon('trash')}</button>` : ''}
        </li>`
        )
        .join('')
    : '<li class="empty">Nog geen winnaars</li>';
}

/* Menu: what the big screen shows, its language and the answer. */
function renderDisplayMenu(game, question) {
  const hasContent = !!(question && (question.prompt || question.imageId));
  const mode = state.displayMode === 'question' ? 'question' : 'scores';
  const revealed = !!question?.answerRevealed;
  $('#displaySwitch').classList.toggle('hidden', !hasContent);
  $('#displaySwitchNote').textContent =
    mode === 'scores' ? 'Toont nu de stand.' : revealed ? 'Toont nu de vraag met het antwoord.' : 'Toont nu de vraag.';
  $('#revealAnswer').classList.toggle('hidden', !question?.answer);
  $('#revealAnswer').textContent = revealed ? 'Antwoord verbergen' : 'Antwoord tonen';

  const hasAlt = !!(game?.questions || []).some(entry => entry.promptAlt);
  const language =
    hasAlt && ['primary', 'secondary', 'both'].includes(state.displayLanguage) ? state.displayLanguage : 'primary';
  $('#displayLanguageGroup').classList.toggle('hidden', !hasAlt);
  $('#displayLanguagePrimary').textContent = game?.languagePrimary || 'Nederlands';
  $('#displayLanguageSecondary').textContent = game?.languageSecondary || 'English';
  const press = (selector, isActive) =>
    $$(selector).forEach(button => {
      button.classList.toggle('active', isActive(button));
      button.setAttribute?.('aria-pressed', isActive(button) ? 'true' : 'false');
    });
  press('[data-display-mode]', button => button.dataset.displayMode === mode);
  press('[data-display-language]', button => button.dataset.displayLanguage === language);
}

/* ---------- Game controls ---------- */

$('#gameForm').onsubmit = event => {
  event.preventDefault();
  if (!$('#gameForm').reportValidity()) return;
  const quizId = $('#quizSelect').value;
  if (quizId) {
    // A quiz starts with its first question on the big screen.
    if (send({ type: 'game.start', quizId })) send({ type: 'display.mode', mode: 'question' });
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

/* A second tap right after the first must not skip a step. */
let lastAdvance = 0;
$('#next').onclick = () => {
  if (Date.now() - lastAdvance < 400) return;
  lastAdvance = Date.now();
  return advanceRound();
};

$('#skipStandings').onclick = goToNextQuestion;

/* The space bar presses the red button, unless something else has the focus. */
document.addEventListener?.('keydown', event => {
  if (event.key !== ' ' || event.repeat || !document.body.classList.contains('playing')) return;
  if (event.target.closest?.('button, a, input, select, textarea, dialog') || $('dialog[open]')) return;
  event.preventDefault();
  $('#next').click();
});

/* ---------- Menu: everything that is not needed every round ---------- */

$('#openMenu').onclick = () => $('#gameMenu').showModal?.();
$('#closeMenu').onclick = () => $('#gameMenu').close?.();
$('#gameMenu').onclick = event => {
  if (event.target === $('#gameMenu')) $('#gameMenu').close();
};

function selectQuestion(targetQuestionId) {
  if (gameAction('question.select', { targetQuestionId })) $('#gameMenu').close?.();
}

$('#previous').onclick = () => {
  const previous = state.game.questions.find(question => question.ordinal === state.game.question - 1);
  if (previous) selectQuestion(previous.id);
};

$('#questionSelect').onchange = () => selectQuestion($('#questionSelect').value);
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
