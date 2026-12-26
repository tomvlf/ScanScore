'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  vm = require('node:vm');
const { loadPageScripts } = require('./helper-scripts.js');
const context = vm.createContext({});
vm.runInContext(fs.readFileSync('public/scores.js', 'utf8'), context);
function element() {
  return {
    classList: {
      toggle(name, on) {
        this[name] = on;
      }
    },
    innerHTML: ''
  };
}
test('scoreboard switches between totals and question details without rounding stored shares', () => {
  const list = element(),
    table = element(),
    s = {
      game: {
        questions: [
          { id: 'q1', ordinal: 1 },
          { id: 'q2', ordinal: 2 },
          { id: 'q3', ordinal: 3 }
        ]
      },
      players: [{ name: 'Alice', scores: { q1: 50 / 3, q2: 50 / 3, q3: 50 / 3 }, score: 50 }]
    };
  context.renderScores(s, 'total', list, table);
  assert.equal(table.classList.hidden, true);
  assert.match(list.innerHTML, />50</);
  context.renderScores(s, 'questions', list, table);
  assert.equal(list.classList.hidden, true);
  assert.equal(table.classList.hidden, false);
  assert.equal((table.innerHTML.match(/16,67/g) || []).length, 3);
  assert.match(table.innerHTML, />50</);
  assert.ok(!table.innerHTML.includes('50,01'));
  assert.equal(s.players[0].scores.q1, 50 / 3);
});
test('historical results retain removed players and escape names and old question labels', () => {
  const list = element(),
    table = element();
  context.renderScores(
    {
      game: { questions: [{ id: 'q', label: '<Finale>' }] },
      players: [
        { name: '<Alice>', deleted: true, score: 25, scores: { q: 25 } },
        { name: 'Bravo', score: 50, scores: { q: 50 } }
      ]
    },
    'questions',
    list,
    table
  );
  assert.ok(list.innerHTML.indexOf('Bravo') < list.innerHTML.indexOf('&lt;Alice&gt;'));
  assert.match(table.innerHTML, /&lt;Finale&gt;/);
  assert.match(table.innerHTML, /&lt;Alice&gt;/);
  assert.match(table.innerHTML, /verwijderd/);
  assert.ok(!table.innerHTML.includes('<Alice>'));
});
test('scoreLayout only allows the four slide templates and defaults to stacked', () => {
  assert.equal(vm.runInContext('QUESTION_LAYOUTS.join("|")', context), 'stacked|split|overlay|text');
  for (const layout of ['stacked', 'split', 'overlay', 'text']) assert.equal(context.scoreLayout(layout), layout);
  for (const bad of ['banner', '', null, undefined, 'SPLIT', 42]) assert.equal(context.scoreLayout(bad), 'stacked');
});
test('podium shows the top three, highlights the leader and escapes names', () => {
  const box = {
    innerHTML: '',
    classList: {
      one: true,
      few: true,
      toggle(name, on) {
        this[name] = on;
      }
    }
  };
  context.renderPodium(
    {
      players: [
        { name: '<b>Alice</b>', score: 100 },
        { name: 'Bravo', score: 50 },
        { name: 'Charlie', score: 25 },
        { name: 'Delta', score: 10 }
      ]
    },
    box
  );
  assert.equal((box.innerHTML.match(/podium-card place-/g) || []).length, 3);
  assert.match(box.innerHTML, /place-1/);
  assert.match(box.innerHTML, /100/);
  assert.ok(!box.innerHTML.includes('<b>Alice</b>'));
  assert.ok(!box.innerHTML.includes('Delta'));
  assert.equal(box.classList.one, false);
  assert.equal(box.classList.few, false);
});

function ranking(players) {
  const box = element(),
    list = element();
  context.renderPodium({ players }, box);
  context.renderScores({ players }, 'total', list, element());
  return {
    podium: [
      ...box.innerHTML.matchAll(
        /podium-card place-(\w+)[\s\S]*?podium-medal[^>]*>([^<]*)<[\s\S]*?podium-sub">([^<]*)</g
      )
    ].map(match => match.slice(1).join('|')),
    ranks: [...list.innerHTML.matchAll(/class="rank"[^>]*>([^<]*)</g)].map(match => match[1])
  };
}
test('tied players share a rank and the next rank is skipped', () => {
  const { podium, ranks } = ranking([
    { name: 'Anna', score: 25 },
    { name: 'Bram', score: 50 },
    { name: 'Zoë', score: 50 },
    { name: 'Dirk', score: 25 },
    { name: 'Els', score: 10 }
  ]);
  assert.deepEqual(podium, ['1|1|Gedeelde eerste plaats', '1|1|Gedeelde eerste plaats', '3|3|Gedeelde derde plaats']);
  assert.deepEqual(ranks, ['1', '1', '3', '3', '5']);
});
test('distinct scores keep the plain podium labels', () => {
  assert.deepEqual(
    ranking([
      { name: 'Anna', score: 30 },
      { name: 'Bram', score: 20 },
      { name: 'Zoë', score: 10 }
    ]).podium,
    ['1|1|Koploper', '2|2|Tweede plaats', '3|3|Derde plaats']
  );
});
test('equal totals tie even when their fractional shares were summed in another order', () => {
  const a = 0.1 + 0.2 + 0.3,
    b = 0.3 + 0.2 + 0.1;
  assert.notEqual(a, b);
  assert.deepEqual(
    ranking([
      { name: 'Zoë', score: a },
      { name: 'Anna', score: b }
    ]).ranks,
    ['1', '1']
  );
});
test('players without points get no rank and nobody leads before the first score', () => {
  assert.deepEqual(
    ranking([
      { name: 'Anna', score: 0 },
      { name: 'Bram', score: 0 }
    ]),
    { podium: ['none|–|Geen punten', 'none|–|Geen punten'], ranks: ['–', '–'] }
  );
  assert.deepEqual(
    ranking([
      { name: 'Anna', score: 0 },
      { name: 'Bram', score: 50 }
    ]).podium,
    ['1|1|Koploper', 'none|–|Geen punten']
  );
});

async function scoreboard({
  savedSession = null,
  pairStatus = 200,
  sessionResponse = null,
  hostHere = false,
  hash = ''
} = {}) {
  const elements = new Map(),
    sockets = [],
    requests = [],
    location = { protocol: 'https:', host: 'quiz.example.test', pathname: '/scoreboard.html', hash };
  const document = {
    querySelector(selector) {
      if (!elements.has(selector)) {
        const classes = new Set(selector === '#board' || selector === '#logout' ? ['hidden'] : []);
        elements.set(selector, {
          value: '',
          textContent: '',
          innerHTML: '',
          attrs: {},
          setAttribute(name, value) {
            this.attrs[name] = String(value);
          },
          getAttribute(name) {
            return name in this.attrs ? this.attrs[name] : null;
          },
          classList: {
            add(name) {
              classes.add(name);
            },
            remove(name) {
              classes.delete(name);
            },
            toggle(name, on) {
              if (on) classes.add(name);
              else classes.delete(name);
            },
            contains(name) {
              return classes.has(name);
            }
          }
        });
      }
      return elements.get(selector);
    }
  };
  class WebSocket {
    constructor() {
      this.readyState = 1;
      this.messages = [];
      sockets.push(this);
    }
    send(message) {
      this.messages.push(JSON.parse(message));
    }
    close() {}
  }
  const browser = vm.createContext({
    document,
    location,
    WebSocket,
    fetch: async (url, options) => {
      // The QR code of an unpaired screen has its own tests.
      if (url.startsWith('/api/display/requests')) return { status: 503, ok: false };
      assert.ok(url.startsWith('/api/session') || url.startsWith('/api/display/pair'));
      requests.push({ url, ...options });
      // Only a browser with a host session may issue a code.
      if (url === '/api/display/pairing')
        return { status: hostHere ? 200 : 401, ok: hostHere, json: async () => ({ code: 'HERECODE' }) };
      const status = options.method === 'GET' ? (savedSession ? 200 : 401) : pairStatus;
      const response =
        sessionResponse ||
        savedSession ||
        (options.method === 'POST'
          ? { roomName: 'Family Quiz', socketTicket: 'signed-ticket' }
          : { roomName: 'Family Quiz' });
      return { status, ok: status === 200, json: async () => response };
    },
    history: { replaceState: (_state, _title, url) => (location.hash = url.includes('#') ? url : '') },
    setTimeout() {},
    clearTimeout() {}
  });
  loadPageScripts(browser, 'scoreboard.html');
  await new Promise(setImmediate);
  return { $: selector => document.querySelector(selector), sockets, requests, location };
}

test('scoreboard uses a pairing code, clears it and opens a read-only connection', async () => {
  const app = await scoreboard(),
    { $ } = app;
  $('#pairCode').value = 'ABCDEFGH';
  await $('#auth').onsubmit({ preventDefault() {} });
  const pair = app.requests.find(r => r.url === '/api/display/pair');
  assert.deepEqual(JSON.parse(pair.body), { code: 'ABCDEFGH' });
  assert.equal($('#pairCode').value, '');
  app.sockets[0].onopen();
  assert.deepEqual(app.sockets[0].messages, [{ type: 'auth', role: 'display', socketTicket: 'signed-ticket' }]);
  app.sockets[0].onmessage({
    data: JSON.stringify({
      type: 'auth.ok',
      state: { title: 'Family Quiz', games: [], players: [], game: null, revision: 1 }
    })
  });
  assert.equal($('#auth').classList.contains('hidden'), true);
  assert.equal($('#board').classList.contains('hidden'), false);
  assert.equal($('#logout').classList.contains('hidden'), false);
});

test('scoreboard authenticates a new socket once with a short-lived ticket', async () => {
  const app = await scoreboard({ sessionResponse: { roomName: 'Family Quiz', socketTicket: 'signed-ticket' } });
  app.$('#pairCode').value = 'ABCDEFGH';
  await app.$('#auth').onsubmit({ preventDefault() {} });
  app.sockets[0].onopen();
  assert.deepEqual(app.sockets[0].messages, [{ type: 'auth', role: 'display', socketTicket: 'signed-ticket' }]);
});

test('scoreboard restores after reopening without a password and can log out', async () => {
  const app = await scoreboard({ savedSession: { roomName: 'Family Quiz' } });
  assert.equal(app.sockets.length, 1);
  app.sockets[0].onopen();
  assert.deepEqual(app.sockets[0].messages, [{ type: 'auth', role: 'display' }]);
  assert.deepEqual(
    app.requests.map(r => r.method),
    ['GET']
  );
  await app.$('#logout').onclick();
  assert.deepEqual(
    app.requests.map(r => r.method),
    ['GET', 'DELETE']
  );
  assert.equal(app.location.href, '/');
});

test('the host opens the big screen in the same browser without a code', async () => {
  const app = await scoreboard({ hostHere: true });
  assert.deepEqual(
    app.requests.map(r => `${r.method} ${r.url}`),
    ['GET /api/session?role=display', 'POST /api/display/pairing', 'POST /api/display/pair']
  );
  assert.deepEqual(JSON.parse(app.requests[2].body), { code: 'HERECODE' });
  app.sockets[0].onopen();
  assert.deepEqual(app.sockets[0].messages, [{ type: 'auth', role: 'display', socketTicket: 'signed-ticket' }]);
  await app.$('#logout').onclick();
  assert.equal(app.requests.at(-1).url, '/api/session?role=display', 'disconnecting ends only the screen');
});

test('without a host in this browser the screen asks for a code', async () => {
  const app = await scoreboard();
  assert.equal(app.sockets.length, 0);
  assert.equal(app.$('#auth').classList.contains('hidden'), false);
  assert.equal(app.$('#authMessage').classList.contains('hidden'), true, 'no error before anything was tried');
});

test('a screen of another room moves to the room the host opens it for', async () => {
  const savedSession = { roomName: 'Oude ruimte', socketTicket: 'old-ticket' };
  const moved = await scoreboard({ savedSession, hostHere: true, hash: '#Caf%C3%A9' });
  assert.ok(moved.requests.some(r => r.url === '/api/display/pair'));
  assert.equal(moved.location.hash, '', 'a reload keeps the screen as it is');
  const same = await scoreboard({ savedSession, hostHere: true, hash: '#Oude%20ruimte' });
  assert.ok(!same.requests.some(r => r.url === '/api/display/pair'));
  const signedOut = await scoreboard({ savedSession, hash: '#Caf%C3%A9' });
  assert.equal(signedOut.sockets.length, 0, 'never the wrong room');
});

test('question stage renders in the slide template chosen per question', async () => {
  const app = await scoreboard();
  app.$('#pairCode').value = 'ABCDEFGH';
  await app.$('#auth').onsubmit({ preventDefault() {} });
  app.sockets[0].onopen();
  const base = {
    title: 'Family Quiz',
    displayMode: 'question',
    games: [],
    players: [],
    game: {
      id: 'g1',
      quizTitle: 'Filmavond',
      question: 1,
      questions: [
        { id: 'q1', ordinal: 1, prompt: 'Welke film?', points: 50, layout: 'split' },
        { id: 'q2', ordinal: 2, prompt: 'Volgende?', points: 25, layout: 'banner' }
      ]
    }
  };
  app.sockets[0].onmessage({ data: JSON.stringify({ type: 'auth.ok', state: { ...base, revision: 1 } }) });
  assert.equal(app.$('#questionStage').classList.contains('hidden'), false);
  assert.equal(app.$('#questionStage').getAttribute('data-layout'), 'split');
  app.sockets[0].onmessage({
    data: JSON.stringify({ type: 'state', state: { ...base, game: { ...base.game, question: 2 }, revision: 2 } })
  });
  assert.equal(app.$('#questionStage').getAttribute('data-layout'), 'stacked');
  app.sockets[0].onmessage({
    data: JSON.stringify({ type: 'state', state: { ...base, game: { ...base.game, question: 1 }, revision: 3 } })
  });
  assert.equal(app.$('#questionStage').getAttribute('data-layout'), 'split');
});

test('the public stage reveals the answer only when the host revealed it', async () => {
  const app = await scoreboard();
  app.$('#pairCode').value = 'ABCDEFGH';
  await app.$('#auth').onsubmit({ preventDefault() {} });
  app.sockets[0].onopen();
  const base = {
    title: 'Family Quiz',
    displayMode: 'question',
    displayLanguage: 'both',
    games: [],
    players: [],
    game: {
      id: 'g1',
      quizTitle: 'Filmavond',
      question: 1,
      questions: [{ id: 'q1', ordinal: 1, prompt: 'Welke film?', points: 50, layout: 'stacked', answerRevealed: false }]
    }
  };
  app.sockets[0].onmessage({ data: JSON.stringify({ type: 'auth.ok', state: { ...base, revision: 1 } }) });
  assert.equal(app.$('#stageAnswer').classList.contains('hidden'), true, 'no answer before the reveal');
  const revealed = {
    ...base,
    game: {
      ...base.game,
      questions: [
        { ...base.game.questions[0], answerRevealed: true, answer: 'Oppenheimer', answerAlt: 'Oppenheimer (2023)' }
      ]
    }
  };
  app.sockets[0].onmessage({ data: JSON.stringify({ type: 'state', state: { ...revealed, revision: 2 } }) });
  assert.equal(app.$('#stageAnswer').classList.contains('hidden'), false);
  assert.equal(app.$('#stageAnswerText').textContent, 'Oppenheimer');
  assert.equal(app.$('#stageAnswerAlt').textContent, 'Oppenheimer (2023)');
  assert.equal(app.$('#stageAnswer').classList.contains('answer-in'), true, 'the reveal animation runs');
  app.sockets[0].onmessage({ data: JSON.stringify({ type: 'state', state: { ...base, revision: 3 } }) });
  assert.equal(app.$('#stageAnswer').classList.contains('hidden'), true, 'hiding again hides the answer');
  assert.equal(app.$('#stageAnswer').classList.contains('answer-in'), false);
});

async function pairedBoard() {
  const app = await scoreboard();
  app.$('#pairCode').value = 'ABCDEFGH';
  await app.$('#auth').onsubmit({ preventDefault() {} });
  app.sockets[0].onopen();
  let revision = 0;
  app.show = state =>
    app.sockets[0].onmessage({
      data: JSON.stringify({
        type: revision++ ? 'state' : 'auth.ok',
        state: { title: 'Family Quiz', displayMode: 'scores', games: [], players: [], game: null, ...state, revision }
      })
    });
  app.view = () =>
    ['#title', '#questionStage', '#standings'].filter(id => !app.$(id).classList.contains('hidden')).join(' ');
  return app;
}
const choice = {
  id: 'q1',
  ordinal: 1,
  points: 10,
  prompt: 'Hoe oud?\n\n1. 120 dagen\n2. 2 jaar\n3. 20 jaar',
  promptAlt: 'Quel âge ?\n\n1. 120 jours\n2. 2 ans\n3. 20 ans',
  winners: []
};
const lena = { id: 'p1', name: 'Lena', score: 15 };

test('the public screen shows one thing: the room name, the question or the points', async () => {
  const app = await pairedBoard();
  app.show({});
  assert.equal(app.view(), '#title');
  const game = { id: 'g1', question: 1, questionCount: 71, questions: [choice] };
  app.show({ game, players: [lena] });
  assert.equal(app.view(), '#standings');
  app.show({ game, players: [lena], displayMode: 'question' });
  assert.equal(app.view(), '#questionStage');
  assert.equal(app.$('#stageNumber').textContent, '1 van 71');
  app.show({ game: { ...game, endedAt: '2026-01-01' }, players: [lena], displayMode: 'question' });
  assert.equal(app.view(), '#standings', 'a finished game shows the final points');
  app.show({ game: { ...game, questions: [{ id: 'q', ordinal: 1 }] }, players: [lena], displayMode: 'question' });
  assert.equal(app.view(), '#standings', 'a quick game has no question to show');
});

test('the standings show what the current question added and escape names', async () => {
  const app = await pairedBoard();
  app.show({
    game: {
      id: 'g1',
      question: 1,
      questions: [{ ...choice, winners: [{ playerId: 'p1', points: 5 }] }]
    },
    players: [lena, { id: 'p2', name: '<b>Bram</b>', score: 0 }]
  });
  const html = app.$('#scoreList').innerHTML;
  assert.match(html, /leader[\s\S]*Lena[\s\S]*\+5[\s\S]*>15</);
  assert.equal((html.match(/\+/g) || []).length, 1);
  assert.match(html, /&lt;b&gt;Bram/);
});

test('more than 20 players are shown in pages', async () => {
  const app = await pairedBoard();
  const players = Array.from({ length: 45 }, (_, i) => ({ id: `p${i}`, name: `Tafel ${i + 1}`, score: 0 }));
  app.show({ game: { id: 'g1', question: 1, questions: [choice] }, players });
  assert.equal((app.$('#scoreList').innerHTML.match(/<li/g) || []).length, 20);
  assert.equal(app.$('#standingsPage').textContent, '1–20 van 45');
});

test('revealing lights up the right choice instead of repeating the answer', async () => {
  const app = await pairedBoard();
  const show = (question, displayLanguage) =>
    app.show({
      displayMode: 'question',
      displayLanguage,
      game: { id: 'g1', question: 1, questions: [{ ...choice, ...question }] }
    });
  show({}, 'primary');
  assert.equal(app.$('#stagePrompt').textContent, 'Hoe oud?');
  assert.equal((app.$('#stageOptions').innerHTML.match(/<li/g) || []).length, 3);
  assert.doesNotMatch(app.$('#stageOptions').innerHTML, /correct/);
  show({ answerRevealed: true, answer: '20 jaar', answerAlt: '20 ans' }, 'both');
  assert.match(app.$('#stageOptions').innerHTML, /class="correct"[^>]*>[\s\S]*20 jaar<small>20 ans<\/small>/);
  assert.equal((app.$('#stageOptions').innerHTML.match(/correct/g) || []).length, 1);
  assert.equal(app.$('#stageAnswer').classList.contains('hidden'), true);
  show({ answerRevealed: true, answer: '20 jaar', answerAlt: '20 ans' }, 'secondary');
  assert.match(app.$('#stageOptions').innerHTML, /class="correct"[^>]*>[\s\S]*20 ans/);
  show({ answerRevealed: true, answer: 'Ongeveer 25 jaar' }, 'primary');
  assert.equal(app.$('#stageAnswer').classList.contains('hidden'), false, 'another answer gets its own box');
  assert.doesNotMatch(app.$('#stageOptions').innerHTML, /correct/);
});

test('the big screen counts down for a question with a time limit', async () => {
  const app = await pairedBoard();
  const show = (question, displayMode = 'question') =>
    app.show({
      displayMode,
      game: { id: 'g1', question: 1, questionElapsed: 30, questions: [{ ...choice, ...question }] }
    });
  show({ timeLimit: 90 });
  assert.equal(app.$('#stageTimer').textContent, '1:00');
  assert.equal(app.$('#stageTimer').classList.contains('hidden'), false);
  show({ timeLimit: 0 });
  assert.equal(app.$('#stageTimer').classList.contains('hidden'), true);
});

test('splitPrompt only recognises choices that count up at the end', () => {
  const split = text => JSON.parse(JSON.stringify(context.splitPrompt(text)));
  assert.deepEqual(split('Kies\na) Ja\nb) Nee').options, [
    { marker: 'a', text: 'Ja' },
    { marker: 'b', text: 'Nee' }
  ]);
  for (const text of [
    'Wat gebeurde er in\n1. 1830',
    'Kies\n2. Ja\n3. Nee',
    '1. Ja\n2. Nee',
    'Kies\n1. Ja\n2. Nee\nof niets',
    ''
  ])
    assert.deepEqual(split(text), { question: text, options: [] }, text);
});

test('answerOption matches text, line or marker and refuses a guess', () => {
  const options = context.splitPrompt('Hoeveel?\n1. 10\n2. 2\n3. 20').options;
  assert.equal(context.answerOption(options, '20'), 2);
  assert.equal(context.answerOption(options, '2'), 1, 'the text wins over the marker');
  assert.equal(context.answerOption(options, '3'), 2);
  assert.equal(context.answerOption(options, '3. 20'), 2);
  assert.equal(context.answerOption(options, '200'), -1);
  assert.equal(context.answerOption(options, ''), -1);
  assert.equal(context.answerOption(context.splitPrompt('Welk?\n1. Ja\n2. ja').options, 'ja'), -1);
});

test('numbered teams sort by number and keep it in their initials', () => {
  const ranked = context.standings({ players: ['Tafel 10', 'Tafel 2'].map(name => ({ name, score: 0 })) });
  assert.equal(Array.from(ranked, entry => entry.player.name).join(), 'Tafel 2,Tafel 10');
  assert.equal(context.scoreInitials('Tafel 10'), 'T10');
  assert.equal(context.scoreInitials('Lena De Vos'), 'LD');
});

test('scoreboard shows an invalid pairing code and returns to the form when a session expires', async () => {
  const invalid = await scoreboard({ pairStatus: 403 });
  invalid.$('#pairCode').value = 'WRONGCODE';
  await invalid.$('#auth').onsubmit({ preventDefault() {} });
  assert.equal(invalid.sockets.length, 0);
  assert.match(invalid.$('#authMessage').textContent, /ongeldig, verlopen of al gebruikt/);
  const expired = await scoreboard({ savedSession: { roomName: 'Family Quiz' } });
  expired.sockets[0].onclose({ code: 4401 });
  assert.equal(expired.$('#auth').classList.contains('hidden'), false);
  assert.equal(expired.$('#board').classList.contains('hidden'), true);
  assert.match(expired.$('#authMessage').textContent, /koppeling is verlopen/);
});

const themed = (current, extra = {}) => ({
  id: 'g1',
  question: current,
  questions: [
    { ...choice, id: 'r1', ordinal: 1, roundTitle: '<Film>', roundTitleAlt: 'Movies' },
    { ...choice, id: 'r2', ordinal: 2 },
    { ...choice, id: 'r3', ordinal: 3, roundTitle: 'Muziek' }
  ],
  ...extra
});

test('the big screen shows the theme of the current round and nothing else', async () => {
  const app = await pairedBoard();
  const hidden = id => app.$(id).classList.contains('hidden');
  app.show({ displayMode: 'round', displayLanguage: 'both', game: themed(2), players: [lena] });
  assert.equal(hidden('#roundStage'), false);
  assert.ok(['#questionStage', '#standings', '#podiumStage', '#title'].every(hidden));
  assert.equal(app.$('#roundNumber').textContent, 'Ronde 1 van 2');
  assert.equal(app.$('#roundTitle').textContent, '<Film>');
  assert.equal(app.$('#roundTitleAlt').textContent, 'Movies');
  app.show({ displayMode: 'round', displayLanguage: 'secondary', game: themed(3), players: [lena] });
  assert.equal(app.$('#roundTitle').textContent, 'Muziek', 'without a translation the first language stays');
  app.show({ displayMode: 'round', game: { id: 'g1', question: 1, questions: [choice] }, players: [lena] });
  assert.equal(hidden('#roundStage'), true, 'a quiz without rounds has no theme to show');
});

test('the picture of a round comes with its theme', async () => {
  const app = await pairedBoard();
  const picture = () => [
    app.$('#roundStage').classList.contains('has-media'),
    app.$('#roundMedia').classList.contains('hidden')
  ];
  const game = themed(1);
  game.questions[0].roundImageId = 'pic-1';
  app.show({ displayMode: 'round', game, players: [lena] });
  assert.equal(app.$('#roundImage').getAttribute('src'), '/api/images/pic-1?role=display');
  assert.deepEqual(picture(), [true, false]);
  app.$('#roundImage').onerror();
  assert.deepEqual(picture(), [false, true], 'a picture that does not load leaves the theme alone on the screen');
  app.show({ displayMode: 'round', game: { ...game, question: 3 }, players: [lena] });
  assert.deepEqual(picture(), [false, true], 'the next round has no picture');
});

test('the podium shows the first three places, with shared steps for ties', async () => {
  const app = await pairedBoard();
  const player = (name, score) => ({ id: name, name, score });
  const steps = () =>
    [...app.$('#podiumSteps').innerHTML.matchAll(/<li class="step-(\d)([\s\S]*?)<\/li>/g)].map(([, place, html]) => [
      Number(place),
      [...html.matchAll(/podium-(?:player|more)">([^<]*)</g)].map(match => match[1])
    ]);
  const show = (players, game = themed(2)) => app.show({ displayMode: 'podium', game, players });

  show([player('Dirk', 5), player('Anna', 40), player('<b>Bram</b>', 30), player('Els', 20)]);
  assert.equal(app.$('#standings').classList.contains('hidden'), true);
  assert.equal(app.$('#podiumTitle').textContent, 'Top 3 na ronde 1');
  assert.deepEqual(steps(), [
    [2, ['&lt;b&gt;Bram&lt;/b&gt;']],
    [1, ['Anna']],
    [3, ['Els']]
  ]);

  show([player('Anna', 40), player('Bram', 40), ...[1, 2, 3, 4, 5].map(n => player(`Tafel ${n}`, 10))]);
  assert.deepEqual(steps(), [
    [1, ['Anna', 'Bram']],
    [3, ['Tafel 1', 'Tafel 2', 'en 3 anderen']]
  ]);

  show([player('Anna', 40)], themed(3, { endedAt: '2026-01-01' }));
  assert.equal(app.$('#podiumTitle').textContent, 'Eindstand');
  show([player('Anna', 0)]);
  assert.equal(app.$('#podiumStage').classList.contains('hidden'), true, 'no podium without points');
  assert.equal(app.$('#standings').classList.contains('hidden'), false);
});
