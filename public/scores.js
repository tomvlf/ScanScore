'use strict';

/* Shared score presentation for the host screen and the public display. */

function formatPoints(points) {
  return new Intl.NumberFormat('nl-BE', { maximumFractionDigits: 2 }).format(points);
}

function scoreEscape(value) {
  return String(value).replace(
    /[&<>"']/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );
}

function scoreAvatarClass(name) {
  let hash = 0;
  for (const character of String(name)) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return `av${hash % 6}`;
}

function scoreInitials(name) {
  return (
    String(name)
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map(part => (/^\d+$/.test(part) ? part.slice(0, 2) : part[0]))
      .join('')
      .toUpperCase() || '?'
  );
}

/* Slide templates for a question on the public display (quiznight poster
   variants). Stored per question in the `layout` column; anything unknown
   falls back to the default 'stacked'. */
const QUESTION_LAYOUTS = ['stacked', 'split', 'overlay', 'text'];

function scoreLayout(value) {
  return QUESTION_LAYOUTS.includes(value) ? value : 'stacked';
}

/* Players in ranking order. Tied players share a rank and the next rank is
   skipped (1, 1, 3); without points there is no rank (null). Totals are sums of
   fractional shares, so compare them rounded to absorb floating-point noise. */
function standings(state) {
  const key = player => Math.round(player.score * 1e6);
  const players = [...state.players].sort(
    (a, b) => key(b) - key(a) || a.name.localeCompare(b.name, 'nl', { numeric: true })
  );
  return players.map(player => {
    const same = players.filter(other => key(other) === key(player));
    return { player, rank: key(player) > 0 ? players.indexOf(same[0]) + 1 : null, tied: same.length > 1 };
  });
}

/* Rounds of a game. A question with a round title is the first of a round.
   Returns the round the current question belongs to and whether that question is
   the last one of it, or null for a game without rounds. */
function roundInfo(game) {
  const questions = game?.questions || [];
  const starts = questions.filter(question => question.roundTitle);
  if (!starts.length) return null;
  const number = starts.filter(question => question.ordinal <= game.question).length;
  const first = starts[number - 1];
  const next = questions.find(question => question.ordinal === game.question + 1);
  return {
    number,
    count: starts.length,
    title: first?.roundTitle || '',
    titleAlt: first?.roundTitleAlt || '',
    imageId: first?.roundImageId || null,
    isLastQuestion: next ? !!next.roundTitle : true
  };
}

/* What the big screen shows for a state. The host's console follows it, so both
   screens decide here. A game without prepared questions and a finished game show
   the points; without any points there is no podium yet. */
function boardView(state) {
  const { game, players, displayMode } = state;
  if (!game) return 'title';
  const question = game.questions?.find(entry => entry.ordinal === game.question);
  if (displayMode === 'question' && !game.endedAt && (question?.prompt || question?.imageId)) return 'question';
  if (displayMode === 'round' && !game.endedAt && roundInfo(game)?.number) return 'round';
  if (displayMode === 'podium' && players.some(player => player.score > 0)) return 'podium';
  return players.length ? 'standings' : 'title';
}

/* When this page received a state. The server sends how long the question has
   been on the big screen, so both screens count down alike whatever their clocks
   say. */
const stateReceived = new WeakMap();

/* Seconds left for the question on the big screen, or null without a timer: the
   answer is out, the question has no limit or another view is shown. */
function timeLeft(state) {
  if (!stateReceived.has(state)) stateReceived.set(state, Date.now());
  const { game } = state;
  const question = game?.questions?.find(entry => entry.ordinal === game.question);
  if (!question?.timeLimit || question.answerRevealed || typeof game.questionElapsed !== 'number') return null;
  if (boardView(state) !== 'question') return null;
  const elapsed = game.questionElapsed + (Date.now() - stateReceived.get(state)) / 1000;
  return Math.max(0, Math.ceil(question.timeLimit - elapsed));
}

function formatTime(seconds) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/* Shows the countdown and keeps it going until it reaches 0:00. Nothing happens
   by itself then: the host decides when the answer comes. */
let timerTick;
function showTimer(element, state) {
  clearTimeout(timerTick);
  const left = timeLeft(state);
  element.classList.toggle('hidden', left === null);
  if (left === null) return;
  const text = formatTime(left);
  if (element.textContent !== text) element.textContent = text;
  element.classList.toggle('ending', left <= 10);
  if (left > 0) timerTick = setTimeout(() => showTimer(element, state), 200);
}

function roundLabel(round) {
  return `Ronde ${round.number}${round.count > 1 ? ` van ${round.count}` : ''}`;
}

function podiumTitle(state, round) {
  if (state.game.endedAt) return 'Eindstand';
  return round?.number && round.isLastQuestion ? `Top 3 na ronde ${round.number}` : 'Top 3';
}

const PODIUM_NAMES = 3;

/* The steps of the podium as list items. Tied players share a step, and the place
   after them stays empty, as in the standings (1, 1, 3). */
function podiumSteps(state) {
  const ranked = standings(state);
  return [2, 1, 3]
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
}

/* Entries of standings() as list items: rank, name, what the question added and
   the points. */
function standingsRows(entries, question) {
  const gained = new Map((question?.winners || []).map(winner => [winner.playerId, winner.points]));
  return entries
    .map(
      ({ player, rank }) => `<li${rank === 1 ? ' class="leader"' : ''}>
      <span class="rank" aria-label="${rank ? `${rank}e plaats` : 'Geen punten'}">${rank || '–'}</span>
      <span class="name">${scoreEscape(player.name)}</span>
      <span class="gained">${gained.get(player.id) ? `+${formatPoints(gained.get(player.id))}` : ''}</span>
      <b class="points">${formatPoints(player.score)}</b>
    </li>`
    )
    .join('');
}

function placeLabel(rank, tied) {
  if (!rank) return 'Geen punten';
  const place = ['eerste', 'tweede', 'derde'][rank - 1];
  if (tied) return `Gedeelde ${place} plaats`;
  return rank === 1 ? 'Koploper' : `${place[0].toUpperCase()}${place.slice(1)} plaats`;
}

function playerLabel(player) {
  return scoreEscape(player.name) + (player.deleted ? ' <small>(verwijderd)</small>' : '');
}

function setMeters(root, selector) {
  if (!root?.querySelectorAll) return;
  for (const meter of root.querySelectorAll(selector)) {
    const percent = Math.max(0, Math.min(100, Number(meter.dataset.percent) || 0));
    meter.style.width = `${percent}%`;
  }
}

function renderPodium(state, container) {
  if (!container) return;
  const players = standings(state).slice(0, 3);
  container.classList.toggle('one', players.length === 1);
  container.classList.toggle('few', players.length === 2);
  if (!players.length) {
    container.innerHTML = '';
    return;
  }
  const leader = Math.max(1, ...state.players.map(player => player.score));
  container.innerHTML = players
    .map(({ player, rank, tied }) => {
      const percent = player.score > 0 ? Math.round((player.score / leader) * 100) : 0;
      return `<article class="podium-card place-${rank || 'none'}">
      <span class="podium-medal" aria-hidden="true">${rank || '–'}</span>
      <span class="avatar podium-avatar ${scoreAvatarClass(player.name)}" aria-hidden="true">${scoreEscape(scoreInitials(player.name))}</span>
      <span class="podium-name">${playerLabel(player)}</span>
      <b class="podium-points">${formatPoints(player.score)}</b>
      <span class="podium-sub">${placeLabel(rank, tied)}</span>
      <span class="podium-bar" aria-hidden="true"><i data-percent="${percent}"></i></span>
    </article>`;
    })
    .join('');
  setMeters(container, '.podium-bar i');
}

function renderScores(state, view, list, table, from = 0) {
  const ranked = standings(state);
  const players = ranked.map(entry => entry.player);
  const leader = Math.max(1, ...players.map(player => player.score));

  list.classList.toggle('hidden', view !== 'total');
  table.classList.toggle('hidden', view !== 'questions');

  const visible = ranked.slice(from);
  list.innerHTML =
    visible
      .map(({ player, rank }) => {
        const percent = player.score > 0 ? Math.round((player.score / leader) * 100) : 0;
        return `<li>
      <span class="rank" aria-label="${rank ? `${rank}e plaats` : 'Geen punten'}">${rank || '–'}</span>
      <span class="avatar ${scoreAvatarClass(player.name)}" aria-hidden="true">${scoreEscape(scoreInitials(player.name))}</span>
      <span class="score-name">${playerLabel(player)}</span>
      <span class="score-meter" aria-hidden="true"><i data-percent="${percent}"></i></span>
      <b class="scorepoints">${formatPoints(player.score)}</b>
    </li>`;
      })
      .join('') || '<li class="empty">Nog geen spelers</li>';
  setMeters(list, '.score-meter i');

  const questions = state.game?.questions || [];
  const current = state.game?.question;
  table.innerHTML = questions.length
    ? `<table>
        <caption>Punten per vraag</caption>
        <thead><tr><th scope="col">Speler</th>${questions.map(question => `<th scope="col"${question.ordinal === current ? ' class="current-question"' : ''}>${scoreEscape(question.label || 'Vraag ' + question.ordinal)}</th>`).join('')}<th scope="col">Totaal</th></tr></thead>
        <tbody>${players.map(player => `<tr><th scope="row">${playerLabel(player)}</th>${questions.map(question => `<td${question.ordinal === current ? ' class="current-question"' : ''}>${formatPoints(player.scores?.[question.id] || 0)}</td>`).join('')}<td><b>${formatPoints(player.score)}</b></td></tr>`).join('')}</tbody>
      </table>`
    : '<p class="muted">Er is nog geen spel gestart.</p>';
}

/* ---------- Question stage (public screen and quiz editor preview) ---------- */

/* Splits a prompt into the question and its trailing numbered or lettered
   choices ("1. …", "b) …"). Anything else stays one text without options. */
function splitPrompt(text) {
  const whole = String(text || '').trim();
  const lines = whole.split('\n');
  const options = [];
  let start = lines.length;
  while (start > 0) {
    const line = lines[start - 1].trim();
    const match = /^(\d{1,2}|[a-z])[.)]\s+(.+)$/i.exec(line);
    if (match) options.unshift({ marker: match[1], text: match[2] });
    else if (line) break;
    start--;
  }
  const first = /^a$/i.test(options[0]?.marker) ? 'a' : '1';
  const inOrder = options.every(
    ({ marker }, i) => marker.toLowerCase() === (first === 'a' ? String.fromCharCode(97 + i) : String(i + 1))
  );
  const question = lines.slice(0, start).join('\n').trim();
  return question && options.length > 1 && inOrder ? { question, options } : { question: whole, options: [] };
}

/* Index of the choice an answer points at: by its text ("20 jaar"), by its full
   line ("3. 20 jaar") or by its marker ("3"). -1 when it is not exactly one. */
function answerOption(options, answer) {
  const plain = value => String(value).trim().toLowerCase().replace(/\s+/g, ' ');
  const wanted = plain(answer || '');
  if (!wanted) return -1;
  for (const matches of [
    option => plain(option.text) === wanted,
    option => [`${option.marker}. ${option.text}`, `${option.marker}) ${option.text}`].map(plain).includes(wanted),
    option => plain(option.marker) === wanted.replace(/[.)]$/, '')
  ]) {
    const found = options.filter(matches);
    if (found.length) return found.length === 1 ? options.indexOf(found[0]) : -1;
  }
  return -1;
}

/* The main text and the smaller translation for a display language. */
function stageLanguage(primary, alt, language) {
  if (!alt) return { main: primary || '', sub: '' };
  if (!primary || language === 'secondary') return { main: alt, sub: '' };
  return { main: primary, sub: language === 'both' ? alt : '' };
}

/* Fills a .question-stage with one question: image, prompt, choices and the
   answer once question.answerRevealed is set. The caller passes the answer only
   when it may be shown; the server withholds it from displays until then. */
function renderStage(stage, question, language, number) {
  const find = id => document.querySelector(id);
  const setText = (id, text) => {
    find(id).textContent = text;
    find(id).classList.toggle('hidden', !text);
  };
  const prompt = stageLanguage(question.prompt, question.promptAlt, language);
  const main = splitPrompt(prompt.main);
  const sub = splitPrompt(prompt.sub);
  const paired = main.options.length > 0 && main.options.length === sub.options.length;

  stage.setAttribute('data-layout', scoreLayout(question.layout));
  stage.classList.toggle('no-media', !question.imageUrl);
  stage.classList.toggle('has-options', main.options.length > 0);
  setText('#stageNumber', number || '');

  find('#stageMedia').classList.toggle('hidden', !question.imageUrl);
  const image = find('#stageImage');
  if (question.imageUrl && image.getAttribute('src') !== question.imageUrl) {
    image.setAttribute('src', question.imageUrl);
    find('#stageBackdrop').setAttribute('src', question.imageUrl);
  }
  image.alt = main.question || 'Vraagafbeelding';

  setText('#stagePrompt', main.question);
  setText('#stagePromptAlt', paired ? sub.question : prompt.sub);

  const answer = stageLanguage(question.answer, question.answerAlt, language);
  const revealed = !!(question.answerRevealed && answer.main);
  const correct = revealed ? answerOption(main.options, answer.main) : -1;
  stage.classList.toggle('answered', correct >= 0);
  const list = find('#stageOptions');
  list.classList.toggle('hidden', !main.options.length);
  const html = main.options
    .map((option, i) => {
      const translation = paired && sub.options[i].text !== option.text ? sub.options[i].text : '';
      return `<li${i === correct ? ' class="correct" aria-current="true"' : ''}><span class="stage-marker">${scoreEscape(option.marker)}</span><span>${scoreEscape(option.text)}${translation ? `<small>${scoreEscape(translation)}</small>` : ''}</span></li>`;
    })
    .join('');
  // Unchanged choices stay in place, so a broadcast does not replay the reveal.
  if (list.stageHtml !== html) list.innerHTML = list.stageHtml = html;

  const box = find('#stageAnswer');
  const showBox = revealed && correct < 0;
  box.classList.toggle('hidden', !showBox);
  box.classList.toggle('answer-in', showBox);
  setText('#stageAnswerText', showBox ? answer.main : '');
  setText('#stageAnswerAlt', showBox ? answer.sub : '');
  fitQuestionStage(stage);
}

/* Sizes a question stage. --u is 1% of the width of the 16:9 frame that fits the
   stage, so the editor preview is a true miniature of the public screen; older
   TV browsers have no container units. --stage-fit then shrinks the text until
   long prompts, choices and the answer all fit. */
function fitQuestionStage(stage) {
  if (!stage?.style?.setProperty || !stage.clientHeight) return;
  const width = stage.clientWidth,
    height = stage.clientHeight,
    portrait = width < height;
  stage.classList.toggle('portrait', portrait);
  const unit = portrait ? Math.min(width / 56, height / 100) : Math.min(width / 100, height / 56);
  stage.style.setProperty('--u', `${unit}px`);
  const copy = stage.querySelector('.stage-copy');
  // The timer is taller than the question number.
  const clear = stage.querySelector('.stage-timer:not(.hidden)') ? 5.6 : 3.2;
  for (let fit = 100; fit >= 30; fit -= 5) {
    stage.style.setProperty('--stage-fit', String(fit / 100));
    // Stay clear of the number and the timer at the top and of the screen edge.
    const top = copy.offsetTop,
      bottom = height - top - copy.offsetHeight;
    if (Math.min(top, bottom) >= unit * clear && copy.scrollWidth <= copy.clientWidth) return;
  }
}
