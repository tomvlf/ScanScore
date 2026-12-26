'use strict';

/* The two pages of pairing by scanning: the unpaired big screen with its QR
   code, and the host who scans it or opens it as a link. */

const test = require('node:test'),
  assert = require('node:assert/strict'),
  vm = require('node:vm'),
  qrcode = require('qrcode-generator');
const { loadPageScripts } = require('./helper-scripts.js');
const { host } = require('./helper-host.js');

const tick = async () => {
  for (let i = 0; i < 8; i++) await new Promise(setImmediate);
};

async function screen(answers, { library = true } = {}) {
  const elements = new Map(),
    timers = [],
    calls = [],
    sockets = [],
    clock = { now: 1e6 };
  const $ = selector => {
    if (!elements.has(selector)) {
      const classes = new Set(['hidden']);
      elements.set(selector, {
        value: '',
        textContent: '',
        innerHTML: '',
        classList: {
          add: name => classes.add(name),
          remove: name => classes.delete(name),
          toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)),
          contains: name => classes.has(name)
        }
      });
    }
    return elements.get(selector);
  };
  const context = vm.createContext({
    document: { querySelector: $ },
    location: { protocol: 'https:', host: 'quiz.example.test', origin: 'https://quiz.example.test', hash: '' },
    clock,
    WebSocket: class {
      constructor() {
        sockets.push(this);
      }
      close() {}
    },
    ...(library && { qrcode }),
    fetch: async (url, options) => {
      if (!url.startsWith('/api/display/requests')) return { status: 401, ok: false };
      calls.push({ url: url.replace('/api/display/requests', '') || '/', body: JSON.parse(options.body) });
      const [status, body] = answers.shift() || [200, { waiting: true }];
      if (!status) throw TypeError('Failed to fetch');
      return { status, ok: status === 200, json: async () => body };
    },
    setTimeout: (run, ms) => timers.push({ run, ms }),
    clearTimeout: id => delete timers[id - 1]
  });
  vm.runInContext('Date.now = () => clock.now', context);
  loadPageScripts(context, 'scoreboard.html');
  await tick();
  return {
    $,
    calls,
    sockets,
    clock,
    waits: () => timers.filter(Boolean).map(timer => timer.ms),
    async wait() {
      for (const [index, timer] of [...timers.entries()])
        if (timer) {
          delete timers[index];
          timer.run();
        }
      await tick();
    }
  };
}

const request = (code, secret) => [200, { code, secret, expiresIn: 600 }];

test('the screen shows a QR code, keeps asking and connects once approved', async () => {
  const app = await screen([
    request('K7QF2M9X', 'geheim'),
    [200, { waiting: true }],
    [0],
    [200, { roomName: 'Quiz', socketTicket: 'ticket' }]
  ]);
  assert.equal(app.$('#screenCode').classList.contains('hidden'), false);
  assert.equal(app.$('#screenCodeText').textContent, 'K7QF 2M9X');
  assert.match(app.$('#screenQr').innerHTML, /^<svg viewBox="0 0 \d+ \d+"/);
  assert.ok(!app.$('#screenQr').innerHTML.includes('style='), 'the CSP forbids inline styles');
  await app.wait();
  await app.wait(); // a failed request does not end the wait
  await app.wait();
  assert.deepEqual(
    app.calls.map(call => call.url),
    ['/', '/claim', '/claim', '/claim']
  );
  assert.deepEqual(app.calls[1].body, { secret: 'geheim' });
  assert.equal(app.sockets.length, 1);
  assert.deepEqual(app.waits(), [], 'a paired screen stops asking');
});

test('the screen takes a new code when the old one ends', async () => {
  const app = await screen([request('AAAA2222', 'een'), [403, { error: 'pair_invalid' }], request('BBBB3333', 'twee')]);
  await app.wait();
  assert.equal(app.$('#screenCodeText').textContent, 'BBBB 3333');
  app.clock.now += 571000;
  await app.wait();
  assert.equal(app.calls.at(-2).body.secret, 'twee', 'asks once more before renewing');
  assert.equal(app.calls.at(-1).url, '/');
});

test('without a QR code the screen offers to type a code', async () => {
  for (const app of [
    await screen([[429, { error: 'rate_limited' }]]),
    await screen([request('AAAA2222', 'een')], { library: false })
  ]) {
    assert.equal(app.$('#screenCode').classList.contains('hidden'), true);
    assert.equal(app.$('#typeCode').open, true);
    assert.equal(app.waits().length, 1);
  }
});

/* ---------- The host ---------- */

function hostWithServer(status = 200) {
  const app = host();
  const calls = [];
  app.run('var sent = []; roomSession.post = async (url, body) => (sent.push([url, body.code]), reply);');
  app.set({ reply: { ok: status === 200, status } });
  return { app, calls: () => app.run('JSON.stringify(sent)') };
}

test('a scanned screen is only connected after the host confirms', async () => {
  const { app, calls } = hostWithServer();
  await app.run("approveScreen('K7QF2M9X')");
  assert.match(app.answers[0], /K7QF 2M9X/, 'the question shows the code to compare');
  assert.equal(calls(), '[["/api/display/requests/approve","K7QF2M9X"]]');
  app.run('confirm = () => false');
  await app.run("approveScreen('AAAA2222')");
  assert.equal(JSON.parse(calls()).length, 1, 'a refusal sends nothing');
});

test('an expired code tells the host to scan again', async () => {
  const { app } = hostWithServer(403);
  await app.run("approveScreen('K7QF2M9X')");
  assert.match(app.$('#toast').textContent, /verlopen of al gebruikt/);
});

test('only the link of a big screen counts as a screen code', () => {
  const app = host();
  const read = text => app.run(`screenCodeIn(${JSON.stringify(text)})`);
  assert.equal(read('https://quiz.example.test/#koppel=K7QF2M9X'), 'K7QF2M9X');
  for (const text of ['kaart-1', 'K7QF2M9X', 'https://x.test/#koppel=K7QF2M9', 'https://x.test/#koppel=K7QF2M9XX', ''])
    assert.equal(read(text), null, text);
});

test('a link opened in the browser asks once, after signing in', async () => {
  const { app, calls } = hostWithServer();
  app.set({ location: { hash: '#koppel=K7QF2M9X', pathname: '/' }, history: { replaceState() {} } });
  app.run('state = null; takeScreenLink()');
  assert.equal(calls(), '[]');
  assert.match(app.$('#loginMessage').textContent, /Meld je aan/);
  app.show({});
  await app.run('offerScreen()');
  await app.run('offerScreen()');
  assert.equal(JSON.parse(calls()).length, 1);
});
