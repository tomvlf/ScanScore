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
    toast('Open eerst het lopende spel.');
    return false;
  }
  return send({ type, gameId: state.game.id, questionId: currentQuestion().id, ...extra });
}

/* ---------- Game-start form ---------- */

/* The first quiz is chosen in advance: that is the usual game. Picking a quick
   game by hand stays picked. */
let quickGame = false;
let scoringScanMode = 'normal';

function renderQuizPicker() {
  const select = $('#quizSelect');
  if (!select) return;
  const previous = select.value;
  const quizzes = state?.quizzes || [];
  select.innerHTML =
    quizzes
      .map(
        quiz =>
          `<option value="${quiz.id}">${scoreEscape(quiz.title)} · ${quiz.questions.length} ${quiz.questions.length === 1 ? 'vraag' : 'vragen'}</option>`
      )
      .join('') + '<option value="">Snel spel zonder quiz</option>';
  select.value = quizzes.some(quiz => quiz.id === previous)
    ? previous
    : (!quickGame && quizzes.find(quiz => quiz.questions.length)?.id) || '';
  updateGameFormMode();
}

function updateGameFormMode() {
  const select = $('#quizSelect');
  if (!select) return;
  const quiz = (state?.quizzes || []).find(entry => entry.id === select.value);
  $('#gameForm').classList.toggle('quiz-mode', !!quiz);
  $('#pointsField').classList.toggle('hidden', !!quiz);
  const points = $('#pointsPerQuestion');
  points.disabled = !!quiz;
  points.required = !quiz;
  $('#startGameLabel').textContent = quiz ? 'Quiz starten' : 'Spel starten';
  $('#startQuizRow').classList.toggle('ready', !!quiz || !!points.value);
  $('#quizHint').textContent = quiz
    ? `${formatPoints(quiz.questions.reduce((sum, question) => sum + question.points, 0))} punten te verdienen`
    : 'Je stelt de vragen zelf. De winnaars van een vraag delen de punten.';
}

function renderScanModeControl(question = currentQuestion()) {
  if (question?.scanLocked) scoringScanMode = question.scanMode === 'reverse' ? 'reverse' : 'normal';
  $$('[data-scan-mode]').forEach(button => {
    const active = button.dataset.scanMode === scoringScanMode;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', active ? 'true' : 'false');
    button.disabled = !!question?.scanLocked || !canScore();
  });
  $('#scanModeHint').textContent =
    scoringScanMode === 'reverse'
      ? 'Iedereen behalve de gescande speler krijgt punten.'
      : 'De gescande speler krijgt punten.';
}

$$('[data-scan-mode]').forEach(button => {
  button.onclick = () => {
    if (currentQuestion()?.scanLocked || !canScore()) return;
    if (!['normal', 'reverse'].includes(button.dataset.scanMode)) return;
    scoringScanMode = button.dataset.scanMode;
    renderScanModeControl();
  };
});

/* ---------- The round ---------- */

/* The red button leads the round and the big screen follows:
   'answer' (reveal it) -> 'standings' -> 'next' (question). After the last
   question of a round 'podium' comes between the standings and the next round,
   and a round opens with its theme on the big screen, followed by 'question'.
   Without any points there is no podium to show. Everything follows
   from the server state, so a reload or a second host device continues at the
   same step. 'question' only appears when the big screen shows the points while
   this question is still open, for example after a restart. A quick game has no
   question to show and always offers the next one. */
function roundStep(question = currentQuestion()) {
  if (!question || !(question.prompt || question.imageId)) return 'next';
  const open = !!question.answer && !question.answerRevealed;
  if (state.displayMode === 'round') return 'question';
  if (state.displayMode === 'question') return open ? 'answer' : 'standings';
  if (open) return 'question';
  return state.displayMode !== 'podium' && endsRound() ? 'podium' : 'next';
}

/* Whether the podium follows the standings of the current question. */
function endsRound() {
  return !!roundInfo(state.game)?.isLastQuestion && state.players.some(player => player.score > 0);
}

function isLastQuestion(game = state?.game) {
  return !!(game?.questionCount && game.question >= game.questionCount);
}

function opensRound(game = state?.game) {
  return !!game?.questions.find(question => question.ordinal === game.question + 1)?.roundTitle;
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
  // The server itself shows the theme when the next question opens a round.
  if (gameAction('question.next') && quiz && !opensRound() && state.displayMode !== 'question')
    send({ type: 'display.mode', mode: 'question' });
}

function advanceRound() {
  const step = roundStep();
  if (step === 'answer') return gameAction('answer.reveal', { revealed: true });
  if (step === 'question') return send({ type: 'display.mode', mode: 'question' });
  if (step === 'standings') return send({ type: 'display.mode', mode: 'scores' });
  if (step === 'podium') return send({ type: 'display.mode', mode: 'podium' });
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
    scoringScanMode = 'normal';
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
  const finished = !!game?.endedAt && !game.legacy;
  $('#gameStatus').textContent = finished
    ? `${game.quizTitle ? `“${game.quizTitle}”` : 'Het vorige spel'} is afgelopen.`
    : '';
  $('#lastScores').classList.toggle('hidden', !finished);
  $('#returnToGame').classList.toggle('hidden', !state.activeGameId || editable);
  $('#liveBanner').classList.toggle('hidden', !state.activeGameId || editable);
  updatePlaying();
  if (!editable) $('#gameMenu').close?.();

  renderCurrentQuestion(question);
  renderConsoleBoard(game, question);
  showTimer($('#consoleTimer'), state);
  renderRoundButton(game, question);
  renderWinners(question, winners, editable);
  renderScanModeControl(question);
  renderDisplayMenu(game, question);

  const round = roundInfo(game);
  $('#playTitle').textContent = game
    ? `${round?.number ? `Ronde ${round.number} · ` : ''}Vraag ${game.question}${game.questionCount ? ` van ${game.questionCount}` : ''}`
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

/* The link above the red button: skip the standings or the podium. The end of a
   quiz always shows one of them. */
function skipLabel(step, last) {
  if (step === 'standings' && (!last || endsRound())) return 'Stand overslaan';
  return step === 'podium' && !last ? 'Podium overslaan' : '';
}

function renderRoundButton(game, question) {
  const step = roundStep(question);
  const last = isLastQuestion(game);
  $('#next').textContent = {
    question: 'Toon vraag',
    answer: 'Toon antwoord',
    standings: 'Toon stand',
    podium: 'Toon podium',
    next: last ? 'Quiz afronden' : opensRound(game) ? 'Volgende ronde' : 'Volgende vraag'
  }[step];
  $('#next').disabled = !canScore();
  const link = skipLabel(step, last);
  $('#skipStandings').classList.toggle('hidden', !link);
  $('#skipStandings').textContent = link;
  const shown =
    state.displayMode === 'question' && (question?.prompt || question?.imageId)
      ? question.answerRevealed
        ? 'vraag met antwoord'
        : 'vraag'
      : { round: 'rondethema', podium: 'podium' }[state.displayMode] || 'stand';
  $('#tvState').textContent = `Groot scherm: ${bigScreens === 0 ? 'niet verbonden' : shown}`;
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

/* The round theme, the standings or the podium take the place of the question
   while the big screen shows them. */
function renderConsoleBoard(game, question) {
  const view = boardView(state);
  const shown = ['round', 'podium', 'standings'].includes(view);
  $('#consoleBoard').classList.toggle('hidden', !shown);
  if (!shown) return;
  $('#currentQuestion').classList.add('hidden');
  $('#boardRound').classList.toggle('hidden', view !== 'round');
  $('#boardTitle').classList.toggle('hidden', view === 'round');
  $('#boardPodium').classList.toggle('hidden', view !== 'podium');
  $('#boardStandings').classList.toggle('hidden', view !== 'standings');

  const round = roundInfo(game);
  if (view === 'round') return renderConsoleRound(round);
  $('#boardTitle').textContent = view === 'podium' ? podiumTitle(state, round) : 'Stand';
  const list = $(view === 'podium' ? '#boardPodium' : '#boardStandings');
  const html = view === 'podium' ? podiumSteps(state) : standingsRows(standings(state), question);
  // Unchanged rows stay in place, so a broadcast does not move a scrolled list.
  if (list.boardHtml !== html) list.innerHTML = list.boardHtml = html;
}

function renderConsoleRound(round) {
  const theme = stageLanguage(round.title, round.titleAlt, state.displayLanguage || 'primary');
  $('#boardRoundNumber').textContent = roundLabel(round);
  $('#boardRoundTitle').textContent = theme.main;
  $('#boardRoundAlt').textContent = theme.sub;
  $('#boardRoundAlt').classList.toggle('hidden', !theme.sub);
  const image = $('#boardRoundImage');
  const src = round.imageId && `/api/images/${round.imageId}`;
  if (!src) {
    image.classList.add('hidden');
    image.removeAttribute?.('src');
  } else if (!image.getAttribute || image.getAttribute('src') !== src) {
    image.classList.remove('hidden');
    image.src = src;
  }
}

$('#boardRoundImage').onerror = () => $('#boardRoundImage').classList.add('hidden');

function scanPlayerName(playerId) {
  return state.players.find(player => player.id === playerId)?.name || 'Onbekende speler';
}

function scanExclusionRows(exclusions, editable) {
  if (!exclusions.length) return '<li class="empty">Niemand uitgesloten</li>';
  return exclusions
    .map(exclusion => {
      const name = exclusion.name || scanPlayerName(exclusion.playerId);
      return `<li>
          <span class="winner-name">${scoreEscape(name)}</span>
          ${editable ? `<button class="remove-winner" type="button" data-remove-exclusion="${scoreEscape(exclusion.playerId)}" aria-label="${scoreEscape(name)} niet meer uitsluiten" title="Uitsluiting verwijderen">${icon('trash')}</button>` : ''}
        </li>`;
    })
    .join('');
}

function renderWinners(question, winners, editable) {
  if (question?.scanMode !== 'reverse') {
    const names = winners.map(winner => scanPlayerName(winner.playerId));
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
    $('#winnerHeading').textContent = 'Winnaars';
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
    $('#reversePlayers').classList.add('hidden');
    $('#excludedPlayers').innerHTML = '';
    $('#recipientPlayers').innerHTML = '';
    return;
  }

  const exclusions = question.exclusions || [];
  const excludedNames = exclusions.map(exclusion => exclusion.name || scanPlayerName(exclusion.playerId));
  const count = winners.length;
  $('#poolInfo').textContent = !question?.points
    ? ''
    : count
      ? `${count} ${count === 1 ? 'ontvanger' : 'ontvangers'} · ${formatPoints(question.points / count)} punten${count === 1 ? '' : ' elk'}`
      : 'Nog geen ontvangers';
  $('#winnerNames').textContent = exclusions.length
    ? `Uitgesloten: ${excludedNames.join(', ')}`
    : 'Nog niemand uitgesloten';
  $('#undo').disabled = !editable || !exclusions.length;
  $('#winnerHeading').textContent = 'Uitgesloten';
  $('#winnerCount').textContent = exclusions.length;
  $('#reversePlayers').classList.remove('hidden');
  $('#winners').innerHTML = scanExclusionRows(exclusions, editable);
  $('#excludedPlayers').innerHTML = scanExclusionRows(exclusions, editable);
  $('#recipientPlayers').innerHTML = winners.length
    ? winners
        .map(
          winner => `<li>
          <span class="winner-name">${scoreEscape(scanPlayerName(winner.playerId))}</span>
          <b class="winner-points">${formatPoints(winner.points)}</b>
        </li>`
        )
        .join('')
    : '<li class="empty">Nog geen ontvangers</li>';
}

/* Menu: what the big screen shows, its language and the answer. */
function renderDisplayMenu(game, question) {
  const hasContent = !!(question && (question.prompt || question.imageId));
  const mode = ['question', 'round', 'podium'].includes(state.displayMode) ? state.displayMode : 'scores';
  const revealed = !!question?.answerRevealed;
  $('#displaySwitch').classList.toggle('hidden', !hasContent);
  $('#displaySwitchNote').textContent =
    {
      scores: 'Toont nu de stand.',
      round: 'Toont nu het thema van de ronde.',
      podium: 'Toont nu het podium.'
    }[mode] || (revealed ? 'Toont nu de vraag met het antwoord.' : 'Toont nu de vraag.');
  $('#displayRound').classList.toggle('hidden', !roundInfo(game)?.number);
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
    // A quiz starts with its first question on the big screen, or with the
    // theme of its first round: the server shows that itself.
    const quiz = state.quizzes.find(entry => entry.id === quizId);
    if (send({ type: 'game.start', quizId }) && !quiz?.questions[0]?.roundTitle)
      send({ type: 'display.mode', mode: 'question' });
    return;
  }
  if (send({ type: 'game.start', pointsPerQuestion: Number($('#pointsPerQuestion').value) }))
    $('#pointsPerQuestion').value = '';
};

$('#pointsPerQuestion').oninput = updateGameFormMode;

$('#quizSelect').onchange = () => {
  quickGame = !$('#quizSelect').value;
  updateGameFormMode();
};

$$('[data-points]').forEach(button => {
  button.onclick = () => {
    $('#pointsPerQuestion').value = button.dataset.points;
    updateGameFormMode();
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

$('#skipStandings').onclick = () =>
  roundStep() === 'standings' && endsRound() ? send({ type: 'display.mode', mode: 'podium' }) : goToNextQuestion();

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

function handleScanRemoval(event) {
  const winnerButton = event.target.closest('[data-remove-winner]');
  if (winnerButton) {
    gameAction('winner.remove', { playerId: winnerButton.dataset.removeWinner });
    return;
  }
  const exclusionButton = event.target.closest('[data-remove-exclusion]');
  if (exclusionButton) gameAction('exclusion.remove', { playerId: exclusionButton.dataset.removeExclusion });
}

$('#winners').onclick = handleScanRemoval;
$('#excludedPlayers').onclick = handleScanRemoval;

$('#returnToGame').onclick = () => send({ type: 'game.select', gameId: null });
