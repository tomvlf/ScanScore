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
/* Connected big screens as the server counts them; null until it tells. */
let bigScreens = null;

/* ---------- Small helpers ---------- */

function send(message) {
  if (ws?.readyState !== 1) {
    toast('Geen verbinding. Wacht tot de status weer Live is en probeer opnieuw.');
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
  // The console hides the page header on a phone, except while offline.
  document.body?.classList.toggle('offline', !online);
}

function feedback(kind, title, text) {
  const element = $('#feedback');
  element.className = `feedback ${kind}`;
  element.innerHTML = `<b>${kind === 'success' ? '✓' : kind === 'error' ? '!' : '◎'}</b><div><strong>${scoreEscape(title)}</strong><p>${scoreEscape(text)}</p></div>`;
}

function displayUrl() {
  return typeof location !== 'undefined' && location.origin ? `${location.origin}/scoreboard.html` : '/scoreboard.html';
}

/* Opening the big screen on this device: the room name after the # lets
   scoreboard.js notice that this browser still shows another room. */
function displayLink() {
  return '/scoreboard.html' + (state?.title ? '#' + encodeURIComponent(state.title) : '');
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
    for (const id of ['gameMenu', 'roomMenu', 'screenDialog']) $('#' + id).close?.();
    updatePlaying();
    scrollTo({ top: 0, behavior: 'smooth' });
  }).catch(error => {
    const message = cameraError(error);
    $('#pairStatus').textContent = message;
    toast(message);
  });
}

/* ---------- Render ---------- */

function render() {
  if (!state) return;

  const game = state.game;
  const question = currentQuestion();

  renderPlay(game, question);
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
      return `<option value="${entry.id}">${scoreEscape(name)} · ${scoreEscape(date)}${entry.endedAt ? '' : ' (loopt nu)'}</option>`;
    })
    .join('');
  $('#gameHistory').value = state.games.some(entry => entry.id === selected) ? selected : game?.id || '';

  renderScoreViews();
  renderQuizPicker();
  renderQuizList();

  if ($('#displayUrl')) $('#displayUrl').textContent = displayUrl();
  $('#displayMore').href = displayLink();
  $('#roomTitle').textContent = $('#roomMenuTitle').textContent = state.title || 'Ruimte';
  renderScreens();

  if (scanner && !canScore())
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

function ask(title, text, label = 'Verwijderen', harmless = false) {
  const dialog = $('#confirmDialog');
  if (!dialog?.showModal) return Promise.resolve(confirm(text));
  $('#confirmTitle').textContent = title;
  $('#confirmText').textContent = text;
  $('#confirmOk').textContent = label;
  $('#confirmOk').className = harmless ? 'primary' : 'danger-ghost';
  dialog.returnValue = 'cancel';
  dialog.showModal();
  return new Promise(resolve => {
    dialog.onclose = () => resolve(dialog.returnValue === 'confirm');
  });
}
