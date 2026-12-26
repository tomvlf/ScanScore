'use strict';

/* The round on the host's play page: one button that reveals the answer, shows
   the standings and goes to the next question, while the public screen follows.
   The step comes from the server state only. */

const test = require('node:test'),
  assert = require('node:assert/strict'),
  vm = require('node:vm');
const { loadPageScripts } = require('./helper-scripts.js');

const question = (ordinal, extra = {}) => ({
  id: `q${ordinal}`,
  ordinal,
  points: 10,
  prompt: `Vraag ${ordinal}?\n\n1. Rood\n2. Blauw`,
  answer: 'Blauw',
  answerRevealed: false,
  winners: [],
  ...extra
});

function host(changes = {}) {
  const elements = new Map(),
    messages = [],
    listeners = {},
    clock = { now: 1e6 },
    answers = [];
  const element = () => {
    const classes = new Set();
    return {
      value: '',
      textContent: '',
      innerHTML: '',
      setAttribute() {},
      classList: {
        add: name => classes.add(name),
        remove: name => classes.delete(name),
        toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)),
        contains: name => classes.has(name)
      },
      click() {
        return this.onclick();
      }
    };
  };
  const $ = selector => {
    if (selector === 'dialog[open]') return null;
    if (!elements.has(selector)) elements.set(selector, element());
    return elements.get(selector);
  };
  $('#play').classList.add('active');
  const context = vm.createContext({
    document: {
      body: element(),
      querySelector: $,
      querySelectorAll: () => [],
      addEventListener: (type, run) => ((listeners[type] ||= []).push(run), undefined)
    },
    fetch: async () => ({ status: 401, ok: false, json: async () => ({}) }),
    confirm: text => (answers.push(text), true),
    clock,
    setTimeout() {},
    clearTimeout() {},
    socket: { readyState: 1, send: message => messages.push(JSON.parse(message)) }
  });
  vm.runInContext('Date.now = () => clock.now', context);
  loadPageScripts(context, 'index.html');
  let state = {
    title: 'Quiz',
    games: [],
    players: [
      { id: 'a', name: 'Alice', score: 0 },
      { id: 'b', name: 'Bram', score: 0 }
    ],
    quizzes: [],
    activeGameId: 'g',
    displayMode: 'question',
    game: { id: 'g', quizTitle: 'Test', question: 1, questionCount: 2, questions: [question(1), question(2)] },
    revision: 1,
    ...changes
  };
  const show = next => {
    state = { ...state, ...next };
    context.nextState = state;
    vm.runInContext('ws = socket; state = nextState; render()', context);
  };
  show({});
  return {
    $,
    show,
    clock,
    answers,
    messages,
    document: context.document,
    get game() {
      return state.game;
    },
    key: event => listeners.keydown.forEach(run => run(event)),
    button: () => $('#next').textContent,
    async press() {
      clock.now += 1000;
      messages.length = 0;
      await $('#next').onclick();
      return messages.map(({ type, mode, revealed }) =>
        [type, mode ?? revealed].filter(x => x !== undefined).join(' ')
      );
    }
  };
}

test('one button leads a whole round and the public screen follows', async () => {
  const app = host();
  const { game } = app;
  assert.equal(app.button(), 'Toon antwoord');
  assert.equal(app.$('#tvState').textContent, 'Groot scherm: vraag');
  assert.deepEqual(await app.press(), ['answer.reveal true']);

  const revealed = [question(1, { answerRevealed: true }), question(2)];
  app.show({ game: { ...game, questions: revealed } });
  assert.equal(app.button(), 'Toon stand');
  assert.equal(app.$('#skipStandings').classList.contains('hidden'), false);
  assert.deepEqual(await app.press(), ['display.mode scores']);

  app.show({ displayMode: 'scores' });
  assert.equal(app.button(), 'Volgende vraag');
  assert.equal(app.$('#skipStandings').classList.contains('hidden'), true);
  assert.deepEqual(
    await app.press(),
    ['question.next', 'display.mode question'],
    'the next question appears by itself'
  );
});

test('the last question ends the quiz after the standings and cannot skip them', async () => {
  const app = host();
  const last = { ...app.game, question: 2, questions: [question(1), question(2, { answerRevealed: true })] };
  app.show({ game: last });
  assert.equal(app.button(), 'Toon stand');
  assert.equal(app.$('#skipStandings').classList.contains('hidden'), true);
  app.show({ displayMode: 'scores' });
  assert.equal(app.button(), 'Quiz afronden');
  assert.deepEqual(await app.press(), ['game.stop']);
  assert.equal(app.answers.length, 1, 'ending the quiz asks for confirmation');
});

test('an open question behind the standings is shown before its answer', async () => {
  const app = host({ displayMode: 'scores' });
  assert.equal(app.button(), 'Toon vraag');
  assert.deepEqual(await app.press(), ['display.mode question']);
});

test('a question without an answer goes straight to the standings', () => {
  const app = host();
  app.show({ game: { ...app.game, questions: [question(1, { answer: null }), question(2)] } });
  assert.equal(app.button(), 'Toon stand');
});

test('a quick game only has the next question', async () => {
  const app = host({ game: { id: 'g', question: 1, questions: [{ id: 'q1', ordinal: 1, points: 50, winners: [] }] } });
  assert.equal(app.button(), 'Volgende vraag');
  assert.equal(app.$('#tvState').textContent, 'Groot scherm: stand');
  assert.equal(app.$('#displaySwitch').classList.contains('hidden'), true);
  assert.deepEqual(await app.press(), ['question.next']);
});

test('a double tap does not skip a step', async () => {
  const app = host();
  assert.equal((await app.press()).length, 1);
  app.show({ game: { ...app.game, questions: [question(1, { answerRevealed: true }), question(2)] } });
  app.clock.now += 200;
  app.$('#next').onclick();
  assert.equal(app.messages.length, 1, 'the second tap sent nothing');
  app.clock.now += 400;
  app.$('#next').onclick();
  assert.equal(app.messages.length, 2);
});

test('the space bar presses the button unless something else has the focus', () => {
  const app = host();
  let pressed = 0;
  app.$('#next').onclick = () => pressed++;
  const event = (extra = {}) => ({ key: ' ', preventDefault() {}, target: { closest: () => null }, ...extra });
  app.key(event());
  assert.equal(pressed, 1);
  app.key(event({ repeat: true }));
  app.key(event({ target: { closest: () => ({}) } }));
  app.key(event({ key: 'a' }));
  app.show({ activeGameId: null });
  app.key(event());
  assert.equal(pressed, 1);
});

test('the host sees the right choice at once and the latest winner first', () => {
  const app = host();
  const winners = [
    { playerId: 'a', points: 5 },
    { playerId: 'b', points: 5 }
  ];
  app.show({ game: { ...app.game, questions: [question(1, { winners }), question(2)] } });
  assert.match(app.$('#questionOptions').innerHTML, /<li class="correct"><span>2<\/span> Blauw/);
  assert.equal(app.$('#questionAnswer').classList.contains('hidden'), true, 'the answer is not repeated');
  assert.equal(app.$('#poolInfo').textContent, '2 winnaars · 5 punten elk');
  assert.equal(app.$('#winnerNames').textContent, 'Bram, Alice');
  app.show({ game: { ...app.game, questions: [question(1, { answer: 'Groen' }), question(2)] } });
  assert.equal(app.$('#answerText').textContent, 'Groen');
  assert.equal(app.$('#questionAnswer').classList.contains('hidden'), false);
});

test('the play page opens the running game when this device still shows an older one', () => {
  const app = host();
  app.messages.length = 0;
  app.show({ activeGameId: 'new' });
  app.show({ revision: 2 });
  assert.deepEqual(app.messages, [{ type: 'game.select', gameId: null }], 'asked once');
  app.$('#play').classList.remove('active');
  app.show({ activeGameId: 'newer' });
  assert.equal(app.messages.length, 1, 'the scores page may keep showing an older game');
});

test('the console only takes over the screen while a game runs on the play page', () => {
  const app = host();
  const playing = () => app.document.body.classList.contains('playing');
  assert.equal(playing(), true);
  assert.match(app.$('#feedback').innerHTML, /Vraag 1/, 'no stale "start a game first"');
  app.show({ activeGameId: null });
  assert.equal(playing(), false);
  assert.equal(app.$('#gameForm').classList.contains('hidden'), false);
});
