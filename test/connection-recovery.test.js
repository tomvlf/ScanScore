'use strict';
/* A dropped connection must not end a game: the server keeps idle sockets
   open, survives a lost database connection and reports it as temporary, and
   both pages reconnect with the saved session. */
const test = require('node:test'),
  assert = require('node:assert/strict'),
  vm = require('node:vm'),
  { EventEmitter } = require('node:events'),
  WebSocket = require('ws');
const { application } = require('./helper-app.js');
const { startServer, ORIGIN } = require('./helper-server.js');
const { loadPageScripts } = require('./helper-scripts.js');

const tick = () => new Promise(setImmediate);

/* ---------- Server ---------- */

test('the heartbeat pings live sockets and drops a silent one', async t => {
  const { app, port } = await startServer(t);
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { Origin: ORIGIN } });
  await new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  const [server] = app.wss.clients;
  const pinged = new Promise(resolve => socket.once('ping', resolve));
  const answered = new Promise(resolve => server.once('pong', resolve));
  app.internals.heartbeat();
  await pinged;
  await answered;
  assert.equal(server.alive, true, 'an answered ping keeps the socket');
  const closed = new Promise(resolve => socket.once('close', resolve));
  server.alive = false;
  app.internals.heartbeat();
  assert.equal(await closed, 1006, 'a socket that missed a heartbeat is terminated');
});

test('a database connection that drops while in use does not end the process', () => {
  let pool;
  class Pool extends EventEmitter {
    constructor() {
      super();
      pool = this;
    }
  }
  application({ Pool });
  const client = new EventEmitter();
  pool.emit('connect', client);
  assert.doesNotThrow(() => client.emit('error', Error('Connection terminated unexpectedly')));
});

test('an unreachable database answers a login with 503, not with a rejected request', async t => {
  for (const error of [
    Error('Connection terminated due to connection timeout'),
    Error('timeout exceeded when trying to connect'),
    Error('Connection terminated unexpectedly'),
    Object.assign(Error('lookup failed'), { code: 'EAI_AGAIN' })
  ]) {
    const { url } = await startServer(t, async () => {
      throw error;
    });
    const response = await fetch(url + '/api/session?role=host', {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ roomName: 'Family Quiz', secret: 'a long host password' })
    });
    assert.equal(response.status, 503, error.message);
    assert.deepEqual(await response.json(), { error: 'temporarily_unavailable' });
  }
});

test('an action during a database outage reports an error and keeps the socket', async () => {
  class Pool {
    on() {}
    async connect() {
      throw Error('timeout exceeded when trying to connect');
    }
  }
  const { context } = application({ Pool });
  const messages = [];
  const ws = { role: 'host', room: { id: 'room-id' }, send: message => messages.push(JSON.parse(message)) };
  await context.act(ws, { type: 'game.stop' });
  assert.deepEqual(messages, [{ type: 'error', code: 'action_rejected', reason: 'request_failed' }]);
});

/* ---------- Browser ---------- */

function page(html) {
  const elements = new Map(),
    sockets = [],
    timers = new Map(),
    listeners = {};
  const answer = { status: 200, body: { roomName: 'Family Quiz', socketTicket: 'ticket' }, offline: false };
  let timerId = 0;
  const document = {
    visibilityState: 'visible',
    addEventListener: (name, run) => (listeners[name] = run),
    querySelector(selector) {
      if (!elements.has(selector)) {
        const classes = new Set(['hidden']);
        elements.set(selector, {
          value: '',
          textContent: '',
          setAttribute() {},
          reportValidity: () => true,
          classList: {
            add: name => classes.add(name),
            remove: name => classes.delete(name),
            toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)),
            contains: name => classes.has(name)
          }
        });
      }
      return elements.get(selector);
    },
    querySelectorAll: () => []
  };
  class FakeSocket {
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
  const clock = { now: 1e6 };
  const context = vm.createContext({
    document,
    clock,
    WebSocket: FakeSocket,
    location: { protocol: 'https:', host: 'quiz.example.test' },
    fetch: async url => {
      if (!url.startsWith('/api/session')) return { status: 200, ok: true, json: async () => ({}) };
      if (answer.offline) throw TypeError('Failed to fetch');
      return { status: answer.status, ok: answer.status === 200, json: async () => answer.body };
    },
    setTimeout(run, ms) {
      timers.set(++timerId, { run, ms });
      return timerId;
    },
    clearTimeout: id => timers.delete(id)
  });
  vm.runInContext('Date.now = () => clock.now', context);
  loadPageScripts(context, html);
  const state = { title: 'Quiz', games: [], game: null, activeGameId: null, players: [], quizzes: [], revision: 1 };
  return {
    $: selector => document.querySelector(selector),
    sockets,
    answer,
    clock,
    listeners,
    // Reconnect waits only: not the 2600 ms of a toast or the 3000 ms in which an
    // unpaired screen asks whether its code was approved.
    waits: () => [...timers.values()].map(timer => timer.ms).filter(ms => ms !== 2600 && ms !== 3000),
    async elapse() {
      for (const [id, timer] of [...timers]) {
        if (timer.ms === 2600) continue;
        timers.delete(id);
        timer.run();
      }
      await tick();
      await tick();
    },
    login(socket) {
      socket.onopen();
      socket.onmessage({ data: JSON.stringify({ type: 'auth.ok', state }) });
    }
  };
}

for (const [html, main, form] of [
  ['index.html', '#app', '#login'],
  ['scoreboard.html', '#board', '#auth']
]) {
  test(`${html} keeps the game on screen and reconnects after a dropped connection`, async () => {
    const app = page(html);
    await tick();
    app.login(app.sockets[0]);
    app.sockets[0].onclose({ code: 1006 });
    assert.equal(app.$(main).classList.contains('hidden'), false, 'the game stays visible');
    assert.equal(app.$(form).classList.contains('hidden'), true, 'no sign-in form');
    assert.equal(app.waits().length, 1);
    await app.elapse();
    assert.equal(app.sockets.length, 2);
    app.login(app.sockets[1]);
    assert.equal(app.sockets[1].messages[0].socketTicket, 'ticket');
    assert.equal(app.$('#status').textContent, 'Live');
    assert.equal(app.waits().length, 0);
  });

  test(`${html} keeps trying during an outage and stops when the session ended`, async () => {
    const app = page(html);
    await tick();
    app.login(app.sockets[0]);
    app.answer.offline = true;
    app.sockets[0].onclose({ code: 1006 });
    const waits = [];
    for (let i = 0; i < 7; i++) {
      waits.push(app.waits()[0]);
      await app.elapse();
    }
    assert.equal(app.sockets.length, 1, 'no socket without a ticket');
    assert.ok(waits[0] >= 1000 && waits[0] <= 1300, 'the first retry is quick');
    assert.ok(waits[6] >= 30000 && waits[6] <= 39000, 'later retries wait at most about half a minute');
    app.answer.offline = false;
    app.answer.status = 401;
    await app.elapse();
    assert.equal(app.$(form).classList.contains('hidden'), false, 'an ended session returns to the form');
    assert.equal(app.waits().length, 0);
  });

  test(`${html} retries a session restore that fails while loading`, async () => {
    const app = page(html);
    app.answer.status = 503;
    await tick();
    await tick();
    if (!app.waits().length) app.sockets[0]?.onclose({ code: 1006 });
    app.answer.status = 200;
    await app.elapse();
    app.login(app.sockets.at(-1));
    assert.equal(app.$(main).classList.contains('hidden'), false);
  });

  test(`${html} does not reconnect after an explicit logout`, async () => {
    const app = page(html);
    await tick();
    app.login(app.sockets[0]);
    app.sockets[0].onclose({ code: 4401 });
    assert.equal(app.$(form).classList.contains('hidden'), false);
    assert.equal(app.waits().length, 0);
  });
}

test('a flapping connection keeps backing off and a stable one starts over', async () => {
  const app = page('index.html');
  await tick();
  app.login(app.sockets[0]);
  for (let i = 0; i < 3; i++) {
    app.sockets.at(-1).onclose({ code: 1006 });
    await app.elapse();
    app.login(app.sockets.at(-1));
  }
  app.sockets.at(-1).onclose({ code: 1006 });
  assert.ok(app.waits()[0] >= 8000, 'short-lived connections do not reset the wait');
  await app.elapse();
  app.login(app.sockets.at(-1));
  app.clock.now += 31000;
  app.sockets.at(-1).onclose({ code: 1006 });
  assert.ok(app.waits()[0] <= 1300);
});

test('a waking phone reconnects at once', async () => {
  const app = page('index.html');
  await tick();
  app.login(app.sockets[0]);
  app.sockets[0].onclose({ code: 1006 });
  app.listeners.visibilitychange();
  await tick();
  await tick();
  assert.equal(app.sockets.length, 2);
  assert.equal(app.waits().length, 0);
});

test('a failed login says what is wrong', async () => {
  for (const [answer, expected] of [
    [{ status: 503, body: { error: 'temporarily_unavailable' } }, /tijdelijk niet beschikbaar/],
    [{ status: 403, body: { error: 'origin_denied' } }, /juiste HTTPS-adres/],
    [{ status: 400, body: { error: 'weak_password' } }, /minstens 16 tekens/],
    [{ offline: true }, /Geen verbinding met de server/]
  ]) {
    const app = page('index.html');
    app.answer.status = 401;
    await tick();
    Object.assign(app.answer, answer);
    app.$('#roomName').value = 'Family Quiz';
    app.$('#secret').value = 'a long host password';
    await app.$('#loginForm').onsubmit({ preventDefault() {} });
    assert.match(app.$('#loginMessage').textContent, expected);
    assert.equal(app.$('#secret').value, 'a long host password', 'the password stays filled in for a retry');
  }
});
