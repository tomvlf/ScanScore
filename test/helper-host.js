'use strict';

/* The host page in a fake browser: all its scripts, a connected socket and a
   running two-question game. show() applies a new server state, press() taps
   the red button and returns the messages it sent. Not a test file itself. */

const vm = require('node:vm');
const { loadPageScripts } = require('./helper-scripts.js');

const question = (ordinal, extra = {}) => ({
  id: `q${ordinal}`,
  ordinal,
  points: 10,
  prompt: `Vraag ${ordinal}?\n\n1. Rood\n2. Blauw`,
  answer: 'Blauw',
  answerRevealed: false,
  winners: [],
  scanMode: 'normal',
  scanLocked: false,
  exclusions: [],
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
    run: code => vm.runInContext(code, context),
    set: values => Object.assign(context, values),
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

module.exports = { host, question };
