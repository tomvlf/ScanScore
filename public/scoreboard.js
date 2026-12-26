'use strict';

/* Public scoreboard — read-only, big-screen presentation. It shows one thing at
   a time: the room name before a game, the theme of a round, the question (with
   the answer once the host reveals it), the podium or the points. */

const $ = s => document.querySelector(s);

const STANDINGS_PER_PAGE = 20;
const STANDINGS_PAGE_MS = 10000;

let ws, state;
let standingsPage = 0,
  standingsTimer = null;

/* The status line only appears when something is wrong with the connection. */
function setStatus(text, problem = false) {
  $('#status').textContent = text;
  $('#status').classList.toggle('hidden', !problem);
}

function render(next) {
  state = next;
  $('#auth').classList.add('hidden');
  $('#authMessage').classList.add('hidden');
  $('#board').classList.remove('hidden');
  $('#logout').classList.remove('hidden');
  $('#title').textContent = next.title;

  const game = next.game;
  const question = game?.questions?.find(entry => entry.ordinal === game.question);
  // A game without prepared questions and a finished game show the points.
  const questionView =
    next.displayMode === 'question' && !game?.endedAt && !!(question && (question.prompt || question.imageId));
  const round = roundInfo(game);
  const roundView = next.displayMode === 'round' && !game?.endedAt && !!round?.number;
  // Without any points there is no podium yet.
  const podiumView = next.displayMode === 'podium' && !!game && next.players.some(player => player.score > 0);
  const standingsView = !questionView && !roundView && !podiumView && !!game && next.players.length > 0;
  $('#questionStage').classList.toggle('hidden', !questionView);
  $('#standings').classList.toggle('hidden', !standingsView);
  $('#roundStage').classList.toggle('hidden', !roundView);
  $('#podiumStage').classList.toggle('hidden', !podiumView);
  $('#title').classList.toggle('hidden', questionView || standingsView || roundView || podiumView);

  if (questionView) {
    const image = question.imageUrl || (question.imageId ? `/api/images/${question.imageId}` : null);
    // Without the role the server could look in the room of a host session in
    // this same browser.
    const imageUrl = image && `${image}?role=display`;
    renderStage(
      $('#questionStage'),
      { ...question, imageUrl },
      next.displayLanguage || 'primary',
      `${question.ordinal}${game.questionCount ? ` van ${game.questionCount}` : ''}`
    );
  }
  if (roundView) renderRound(round, next.displayLanguage || 'primary');
  if (podiumView) renderPodiumStage(next, round);
  else $('#podiumSteps').podiumHtml = null;
  if (standingsView) renderStandings(next, question);
  else stopStandings();
  setStatus('Live');
}

/* ---------- Round theme: shown before the first question of a round ---------- */

function showRoundImage(visible) {
  $('#roundMedia').classList.toggle('hidden', !visible);
  $('#roundStage').classList.toggle('has-media', visible);
}
// Without its picture the theme still fills the screen.
$('#roundImage').onerror = () => showRoundImage(false);

function renderRound(round, language) {
  const theme = stageLanguage(round.title, round.titleAlt, language);
  $('#roundNumber').textContent = `Ronde ${round.number}${round.count > 1 ? ` van ${round.count}` : ''}`;
  $('#roundTitle').textContent = theme.main;
  $('#roundTitle').classList.toggle('long', theme.main.length > 36);
  $('#roundTitleAlt').textContent = theme.sub;
  $('#roundTitleAlt').classList.toggle('hidden', !theme.sub);
  // The role: see the question image above.
  const src = round.imageId && `/api/images/${round.imageId}?role=display`;
  const image = $('#roundImage');
  if (src && image.getAttribute('src') !== src) {
    showRoundImage(true);
    image.setAttribute('src', src);
  } else if (!src) showRoundImage(false);
}

/* ---------- Podium: the first three places ---------- */

const PODIUM_NAMES = 3;

/* Tied players share a step, and the place after them stays empty, as in the
   standings (1, 1, 3). */
function renderPodiumStage(next, round) {
  $('#podiumTitle').textContent = next.game.endedAt
    ? 'Eindstand'
    : round?.number && round.isLastQuestion
      ? `Top 3 na ronde ${round.number}`
      : 'Top 3';
  const ranked = standings(next);
  const html = [2, 1, 3]
    .map(place => {
      const here = ranked.filter(entry => entry.rank === place);
      if (!here.length) return '';
      const names = here
        .slice(0, here.length > PODIUM_NAMES ? PODIUM_NAMES - 1 : PODIUM_NAMES)
        .map(({ player }) => `<span class="podium-player">${scoreEscape(player.name)}</span>`);
      if (here.length > PODIUM_NAMES)
        names.push(`<span class="podium-more">en ${here.length - names.length} anderen</span>`);
      return `<li class="step-${place}${here.length > 1 ? ' shared' : ''}">
      <div class="podium-names">${names.join('')}</div>
      <b class="podium-score">${formatPoints(here[0].player.score)}</b>
      <span class="podium-step" aria-label="${place}e plaats">${place}</span>
    </li>`;
    })
    .join('');
  // Unchanged steps stay in place, so a broadcast does not replay the reveal.
  const list = $('#podiumSteps');
  if (list.podiumHtml !== html) list.innerHTML = list.podiumHtml = html;
}

/* ---------- Standings: rank, name and points ---------- */

function stopStandings() {
  clearTimeout(standingsTimer);
  standingsTimer = null;
  standingsPage = 0;
}

/* One column up to 10 players, two up to 20, then pages that take turns. */
function renderStandings(next, question) {
  const ranked = standings(next);
  const pages = Math.ceil(ranked.length / STANDINGS_PER_PAGE);
  if (standingsPage >= pages) standingsPage = 0;
  const first = standingsPage * STANDINGS_PER_PAGE;
  const visible = ranked.slice(first, first + STANDINGS_PER_PAGE);
  const portrait = typeof innerWidth === 'number' && innerWidth < innerHeight;
  const columns = ranked.length > 10 && !portrait ? 2 : 1;
  const rows = pages > 1 ? STANDINGS_PER_PAGE / columns : Math.ceil(ranked.length / columns);
  const gained = new Map((question?.winners || []).map(winner => [winner.playerId, winner.points]));

  const list = $('#scoreList');
  list.classList.toggle('two-columns', columns === 2);
  list.style?.setProperty('--rows', String(rows));
  list.innerHTML = visible
    .map(
      ({ player, rank }) => `<li${rank === 1 ? ' class="leader"' : ''}>
      <span class="rank" aria-label="${rank ? `${rank}e plaats` : 'Geen punten'}">${rank || '–'}</span>
      <span class="name">${scoreEscape(player.name)}</span>
      <span class="gained">${gained.get(player.id) ? `+${formatPoints(gained.get(player.id))}` : ''}</span>
      <b class="points">${formatPoints(player.score)}</b>
    </li>`
    )
    .join('');
  $('#standingsPage').textContent = pages > 1 ? `${first + 1}–${first + visible.length} van ${ranked.length}` : '';

  if (pages < 2) stopStandings();
  else if (!standingsTimer)
    standingsTimer = setTimeout(() => {
      standingsTimer = null;
      standingsPage++;
      if (state) render(state);
    }, STANDINGS_PAGE_MS);
}

$('#stageImage').onerror = () => {
  $('#stageMedia').classList.add('hidden');
  $('#questionStage').classList.add('no-media');
};
if (typeof window !== 'undefined')
  window.addEventListener?.('resize', () => {
    if (state) render(state);
  });
document.fonts?.ready?.then(() => fitQuestionStage($('#questionStage')));

/* ---------- Screen tools: visible only while someone uses this device ---------- */

let toolsTimer;
function wakeTools() {
  document.body?.classList.remove('idle');
  clearTimeout(toolsTimer);
  toolsTimer = setTimeout(() => document.body?.classList.add('idle'), 3000);
}
for (const type of ['pointermove', 'pointerdown', 'keydown']) document.addEventListener?.(type, wakeTools);

$('#fullscreen').onclick = () => {
  const root = document.documentElement;
  if (!document.fullscreenElement) root.requestFullscreen?.().catch(() => {});
  else document.exitFullscreen?.();
};

roomSession.role = 'display';

const displayReconnect = roomSession.reconnector('display', {
  connect: session => connect(session),
  expired: () => showPairing('De koppeling is verlopen. Koppel het scherm opnieuw.')
});

/* Without a server there is no code to show yet: the reconnector comes back. */
function showPairing(message = '', offline = false) {
  state = null;
  if (offline) stopScreenCode();
  else startScreenCode();
  stopStandings();
  setStatus('Offline');
  $('#auth').classList.remove('hidden');
  $('#board').classList.add('hidden');
  $('#logout').classList.add('hidden');
  $('#authMessage').classList.toggle('hidden', !message);
  $('#authMessage').textContent = message;
}

async function connect(resume = false) {
  try {
    let socketTicket;
    if (!resume) {
      displayReconnect.cancel();
      const session = await roomSession.pair($('#pairCode').value);
      displayReconnect.cancel();
      socketTicket = session.socketTicket;
    } else if (typeof resume === 'object') socketTicket = resume.socketTicket;
    stopScreenCode();
    $('#pairCode').value = '';
    $('#authMessage').textContent = '';
    $('#authMessage').classList.add('hidden');
    ws?.close();
    const socket = (ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`));
    socket.onopen = () => socket.send(JSON.stringify(roomSession.authentication('display', socketTicket)));
    socket.onmessage = event => {
      if (ws !== socket) return;
      const message = JSON.parse(event.data);
      if (
        (message.type === 'auth.ok' || message.type === 'state') &&
        (!state || message.state.revision >= state.revision)
      )
        render(message.state);
      if (message.type === 'auth.ok') {
        displayReconnect.live();
        document.body?.classList.add('idle');
      }
    };
    socket.onclose = event => {
      if (ws !== socket) return;
      if (event.code === 4401) return showPairing('De koppeling is verlopen. Koppel het scherm opnieuw.');
      if (event.code === 4403) return showPairing('De koppeling kon niet worden bevestigd. Probeer opnieuw.');
      // Any other close is a dropped connection: keep the last scores on the big
      // screen and reconnect.
      if (state) setStatus('Verbinding verbroken. Er wordt automatisch opnieuw verbonden.', true);
      else showPairing('Geen verbinding met de server. Er wordt automatisch opnieuw geprobeerd.', true);
      displayReconnect.lost();
    };
  } catch (error) {
    $('#authMessage').classList.remove('hidden');
    $('#authMessage').textContent = error.message;
  }
}

$('#auth').onsubmit = event => {
  event.preventDefault();
  return connect();
};

/* "Groot scherm openen" on the host screen puts the room name after the #. */
function requestedRoom() {
  try {
    return decodeURIComponent((location.hash || '').slice(1));
  } catch {
    return '';
  }
}

/* Boot: restore the saved screen. Without one, or when it belongs to another
   room than the host just asked for, pair with the host of this browser. */
async function boot() {
  const room = requestedRoom();
  if (room && typeof history !== 'undefined') history.replaceState(null, '', location.pathname);
  try {
    let session = await roomSession.restore('display');
    if (!session || (room && session.roomName !== room)) session = await roomSession.pairHere();
    if (session) return await connect(session);
    showPairing();
  } catch (error) {
    showPairing('De koppeling wordt automatisch opnieuw geprobeerd. ' + error.message, true);
    displayReconnect.lost();
  }
}
boot();
