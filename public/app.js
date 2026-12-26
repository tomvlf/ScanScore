'use strict';

/* ScoreScan host shared core — server-authoritative, thin browser client.
   P4-2/P4-3: the per-lane controllers live in host/login.js, host/session.js,
   host/quizzes.js, host/transfer.js, host/game.js, host/players.js,
   host/camera.js and host/display.js; the page wiring lives in host/boot.js
   (loaded last). This file keeps the shared helpers, the shared state and the
   render coordinator. Classic scripts share top-level names: never redeclare
   a name that another loaded script declares. Calls into the lane files
   (renderPlayers, renderQuizPicker, renderCurrentQuestion, cameraAction, ...)
   resolve at runtime, after every script has loaded. */

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];

let ws, state, lastQuestionId;

/* ---------- Small helpers ---------- */

function send(message) {
  if (ws?.readyState !== 1) {
    toast('Verbinding verbroken. Meld je opnieuw aan.');
    return false;
  }
  ws.send(JSON.stringify(message));
  return true;
}

function wsUrl() {
  return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
}

function icon(name) {
  return `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
}

function toast(text) {
  const element = $('#toast');
  element.textContent = text;
  element.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => element.classList.remove('show'), 2600);
}

function status(text, online = false) {
  const element = $('#status');
  const label = element.querySelector?.('.status-label');
  if (label) label.textContent = text;
  else element.textContent = text;
  element.classList.toggle('online', online);
}

function feedback(kind, title, text) {
  const element = $('#feedback');
  element.className = `feedback ${kind}`;
  element.innerHTML = `<b>${kind === 'success' ? '✓' : kind === 'error' ? '!' : '◎'}</b><div><strong>${scoreEscape(title)}</strong><p>${scoreEscape(text)}</p></div>`;
}

function displayUrl() {
  return typeof location !== 'undefined' && location.origin ? `${location.origin}/scoreboard.html` : '/scoreboard.html';
}

function confetti() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const box = $('#confetti');
  const colors = ['#6657e8', '#0e9f6e', '#f5b82e', '#e84d75', '#8b5cf6', '#38bdf8'];
  for (let i = 0; i < 26; i++) {
    const spark = document.createElement('i');
    spark.className = 'spark';
    spark.style.left = `${44 + Math.random() * 12}%`;
    spark.style.top = `${38 + Math.random() * 10}%`;
    spark.style.background = colors[i % colors.length];
    spark.style.setProperty('--x', `${(Math.random() - 0.5) * 420}px`);
    spark.style.setProperty('--y', `${60 + Math.random() * 320}px`);
    spark.style.animationDelay = `${Math.random() * 90}ms`;
    box.append(spark);
    setTimeout(() => spark.remove(), 1000);
  }
}

/* ---------- Navigation ---------- */

function page(name) {
  return cameraAction(async () => {
    await stopCameras();
    $$('.page').forEach(element => element.classList.toggle('active', element.id === name));
    $$('[data-page]').forEach(element => {
      const active = element.dataset.page === name;
      element.classList.toggle('active', active);
      if (active) element.setAttribute?.('aria-current', 'page');
      else element.removeAttribute?.('aria-current');
    });
    scrollTo({ top: 0, behavior: 'smooth' });
  }).catch(error => {
    const message = cameraError(error);
    $('#pairStatus').textContent = message;
    toast(message);
  });
}

$$('[data-page]').forEach(element => (element.onclick = () => page(element.dataset.page)));

/* ---------- Public display controls (lane D: host/display.js) ---------- */

$$('[data-display-mode]').forEach(button => {
  button.onclick = () => {
    if (!state || state.displayMode === button.dataset.displayMode) return;
    send({ type: 'display.mode', mode: button.dataset.displayMode });
  };
});

$$('[data-display-language]').forEach(button => {
  button.onclick = () => {
    if (!state || state.displayLanguage === button.dataset.displayLanguage) return;
    send({ type: 'display.language', language: button.dataset.displayLanguage });
  };
});

/* ---------- Render ---------- */

function render() {
  if (!state) return;

  const game = state.game;
  const question = currentQuestion();
  const winners = question?.winners || [];
  const editable = canScore();

  if (lastQuestionId !== question?.id) {
    if (lastQuestionId && editable) {
      feedback(
        'ready',
        `Vraag ${game.question}`,
        scanner ? 'Scan de eerste winnaar.' : 'Start de camera en scan een winnaar.'
      );
    }
    lastQuestionId = question?.id;
    lastScan = '';
    lastAt = 0;
  }

  const lastQuestion = !!(game?.questionCount && game.question >= game.questionCount);
  $('#play').classList.toggle('is-playing', editable);
  $('#playActions').classList.toggle('hidden', !editable);
  $('#nextHint').textContent = winners.length
    ? `${winners.length} ${winners.length === 1 ? 'winnaar' : 'winnaars'} gescand`
    : lastQuestion
      ? 'Laatste vraag'
      : 'Klaar met scannen?';
  if ($('#nextLabel')) $('#nextLabel').textContent = lastQuestion ? 'Quiz afronden' : 'Volgende vraag';
  if ($('#nextSub')) {
    $('#nextSub').textContent = lastQuestion
      ? 'Rond de quiz af wanneer alle winnaars gescand zijn.'
      : winners.length
        ? `${formatPoints(question.points / winners.length)} punten per winnaar · volgende vraag begint leeg`
        : 'De volgende vraag begint met een lege winnaarslijst.';
  }
  $('#gameForm').classList.toggle('hidden', !!state.activeGameId);
  $('#gameControls').classList.toggle('hidden', !game);
  $('#returnToGame').classList.toggle('hidden', !state.activeGameId || editable);
  $('#liveBanner').classList.toggle('hidden', !state.activeGameId || editable);
  $('#liveBannerText').textContent = game
    ? `Live spel${game.quizTitle ? `: ${game.quizTitle}` : ''} · vraag ${game.question}${game.questionCount ? ` van ${game.questionCount}` : ''}`
    : 'Er loopt een spel in deze ruimte.';
  const stepper = $('#questionStepper');
  if (stepper) {
    stepper.innerHTML = (game?.questions || [])
      .map(q => {
        const cls = game && q.ordinal < game.question ? ' done' : q.ordinal === game?.question ? ' now' : '';
        return `<button type="button" class="step${cls}" data-step="${q.id}" aria-label="Vraag ${q.ordinal}"${q.ordinal === game?.question ? ' aria-current="step"' : ''}${editable ? '' : ' disabled'}>${q.ordinal}</button>`;
      })
      .join('');
  }
  $('#gameBar').classList.toggle('hidden', !game);
  $('.play-meta').classList.toggle('hidden', !game);
  $('#reader').classList.toggle('hidden', !editable);
  const displayMode = state.displayMode === 'question' ? 'question' : 'scores';
  $('#displaySwitch').classList.toggle('hidden', !game && displayMode !== 'question');
  $$('[data-display-mode]').forEach(button => {
    const active = button.dataset.displayMode === displayMode;
    button.classList.toggle('active', active);
    button.setAttribute?.('aria-pressed', active ? 'true' : 'false');
  });
  const languagePrimary = game?.languagePrimary || 'Nederlands';
  const languageSecondary = game?.languageSecondary || 'English';
  const hasAlt = !!(game?.questions || []).some(question => question.promptAlt);
  const displayLanguage = ['primary', 'secondary', 'both'].includes(state.displayLanguage)
    ? state.displayLanguage
    : 'primary';
  const effectiveLanguage = hasAlt ? displayLanguage : 'primary';
  $('#displayLanguageGroup').classList.toggle('hidden', !hasAlt);
  for (const [id, label] of [
    ['displayLanguagePrimary', languagePrimary],
    ['displayLanguageSecondary', languageSecondary]
  ]) {
    $('#' + id).textContent = label;
    $('#' + id).title = label;
  }
  $$('[data-display-language]').forEach(button => {
    const active = button.dataset.displayLanguage === effectiveLanguage;
    button.classList.toggle('active', active);
    button.setAttribute?.('aria-pressed', active ? 'true' : 'false');
  });
  const languageLabel =
    effectiveLanguage === 'both'
      ? 'beide talen'
      : effectiveLanguage === 'secondary'
        ? languageSecondary
        : languagePrimary;
  $('#displaySwitchNote').textContent =
    displayMode === 'question'
      ? `Het grote scherm toont de actieve vraag met afbeelding · ${languageLabel}.`
      : `Het grote scherm toont het klassement · ${languageLabel}.`;
  $('#playTitle').textContent = game ? `${editable ? '' : 'Gestopt spel · '}Vraag ${game.question}` : 'Nog geen spel';
  const quizPrefix = game?.quizTitle ? `Quiz “${game.quizTitle}” · ` : '';
  $('#gameStatus').textContent = game
    ? game.legacy
      ? 'Historische scores uit de vorige versie.'
      : game.endedAt
        ? 'Dit spel is gestopt. De scores blijven bewaard.'
        : `${quizPrefix}Scan alle winnaars en ga daarna naar de volgende vraag.`
    : 'Voeg spelers toe en start een spel.';
  $('#questionSelect').innerHTML = (game?.questions || [])
    .map(q => {
      const prompt = q.prompt ? ' · ' + q.prompt.slice(0, 48) : '';
      return `<option value="${q.id}">${scoreEscape((q.label || 'Vraag ' + q.ordinal) + prompt)}</option>`;
    })
    .join('');
  $('#questionSelect').value = question?.id || '';
  $('#questionSelect').disabled = !editable;
  $('#previous').disabled = !editable || game.question === 1;
  $('#next').disabled = !editable;
  $('#stopGame').disabled = !editable;
  $('#start').disabled = !editable;
  $('#undo').disabled = !editable || !winners.length;

  if ($('#potValue')) $('#potValue').textContent = question?.points ? formatPoints(question.points) : '—';
  if ($('#shareValue'))
    $('#shareValue').textContent =
      winners.length && question?.points ? formatPoints(question.points / winners.length) : '—';
  $('#poolInfo').textContent = question?.points
    ? `${formatPoints(question.points)} punten · ${winners.length} ${winners.length === 1 ? 'winnaar' : 'winnaars'} · ${formatPoints(winners.length ? question.points / winners.length : 0)} per winnaar`
    : '';

  $('#winnerCount').textContent = winners.length;
  $('#winners').innerHTML = winners.length
    ? winners
        .map((winner, index) => {
          const player = state.players.find(candidate => candidate.id === winner.playerId);
          const name = player?.name || 'Onbekende speler';
          return `<li>
          <span class="rank">${index + 1}</span>
          <span class="avatar ${scoreAvatarClass(name)}" aria-hidden="true">${scoreEscape(scoreInitials(name))}</span>
          <span class="winner-name">${scoreEscape(name)}</span>
          <b class="winner-points">${formatPoints(winner.points)}</b>
          ${editable ? `<button class="remove-winner" type="button" data-remove-winner="${winner.playerId}" aria-label="${scoreEscape(name)} uit deze vraag verwijderen" title="Verwijder uit deze vraag">${icon('trash')}</button>` : '<span></span>'}
        </li>`;
        })
        .join('')
    : `<li class="empty"><span class="icon-tile">${icon('qr')}</span><strong>Nog geen winnaars</strong><small>Scan een gekoppelde QR-code tijdens het spel.</small></li>`;

  renderPlayers($('#playerSearch')?.value || '');

  const selected = $('#gameHistory').value;
  $('#gameHistory').innerHTML = state.games
    .map((entry, index) => {
      const date = new Date(entry.startedAt).toLocaleString('nl-BE', {
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit'
      });
      const name = entry.legacy
        ? 'Oude scores'
        : entry.quizTitle
          ? entry.quizTitle
          : `Spel ${state.games.length - index}`;
      return `<option value="${entry.id}">${scoreEscape(name)} · ${scoreEscape(date)}${entry.endedAt ? ' (gestopt)' : ' (actief)'}</option>`;
    })
    .join('');
  $('#gameHistory').value = state.games.some(entry => entry.id === selected) ? selected : game?.id || '';
  $('#viewGame').disabled = !state.games.length;

  renderScoreViews();
  renderQuizPicker();
  renderCurrentQuestion(game, question);
  renderQuizList();

  if ($('#displayUrl')) $('#displayUrl').textContent = displayUrl();
  for (const id of ['display', 'displayTop', 'displayMore']) $('#' + id).href = '/scoreboard.html';
  $('#roomTitle').textContent = state.title || 'Live spelstudio';

  if (scanner && !editable)
    cameraAction(stopCameras).catch(error => feedback('error', 'Camera kon niet stoppen', cameraError(error)));
}

function renderScoreViews() {
  if (!state) return;
  const view = $('#scoreView').value || 'total';
  const players = state.players || [];
  if ($('#podium')) {
    renderPodium(state, $('#podium'));
    $('#podium').classList.toggle('hidden', view !== 'total' || !players.length);
  }
  renderScores(state, view, $('#scoreList'), $('#scoreTable'), 3);
  if (view === 'total' && players.length > 0 && players.length <= 3) $('#scoreList').classList.add('hidden');
}

/* ---------- Shared confirm dialog (used by every lane) ---------- */

function ask(title, text, label = 'Verwijderen') {
  const dialog = $('#confirmDialog');
  if (!dialog?.showModal) return Promise.resolve(confirm(text));
  $('#confirmTitle').textContent = title;
  $('#confirmText').textContent = text;
  $('#confirmOk').textContent = label;
  dialog.returnValue = 'cancel';
  dialog.showModal();
  return new Promise(resolve => {
    dialog.onclose = () => resolve(dialog.returnValue === 'confirm');
  });
}

/* ---------- Shared page wiring ---------- */

$('#scoreView').onchange = renderScoreViews;

$('#copyDisplay').onclick = () => {
  const url = displayUrl();
  if (navigator.clipboard?.writeText) {
    navigator.clipboard
      .writeText(url)
      .then(() => toast('Link naar het scorebord gekopieerd.'))
      .catch(() => toast(url));
  } else {
    toast(url);
  }
};

$('#logoutMore').onclick = () => {
  const button = $('#logout');
  if (typeof button.click === 'function') button.click();
};
