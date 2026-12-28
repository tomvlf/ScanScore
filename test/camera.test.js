'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  vm = require('node:vm');
const { loadPageScripts } = require('./helper-scripts.js');

function browser({ startGate, failOnce, secure = true, lateScanningFlag = false } = {}) {
  const elements = new Map(),
    events = [],
    instances = [],
    messages = [],
    clock = { now: 1_000_000 };
  let active,
    requested,
    scans = 0;
  const started = new Promise(resolve => {
    requested = resolve;
  });
  const $ = selector => {
    if (!elements.has(selector)) {
      const listeners = new Map();
      elements.set(selector, {
        value: '',
        textContent: '',
        classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
        focus() {
          this.focused = true;
        },
        addEventListener(event, listener) {
          listeners.set(event, listener);
        },
        removeEventListener(event) {
          listeners.delete(event);
        },
        emit(event) {
          listeners.get(event)?.();
        }
      });
    }
    return elements.get(selector);
  };
  class Html5Qrcode {
    constructor(id) {
      this.id = id;
      this.isScanning = false;
      this.state = 1;
      instances.push(this);
    }
    getState() {
      return this.state;
    }
    async start(_camera, config, onScan) {
      this.config = config;
      events.push('start:' + this.id);
      requested();
      this.onScan = onScan;
      if (active) throw Object.assign(Error('Camera in use'), { name: 'NotReadableError' });
      if (instances.length === 1 && startGate) await startGate;
      if (failOnce) {
        const error = failOnce;
        failOnce = null;
        throw error;
      }
      active = this;
      this.state = 2;
      this.isScanning = !lateScanningFlag;
      if (lateScanningFlag)
        setImmediate(() => {
          this.isScanning = true;
          $('#' + this.id + ' video').emit('playing');
        });
    }
    async stop() {
      events.push('stop:' + this.id);
      await Promise.resolve();
      active = null;
      this.isScanning = false;
      this.state = 1;
    }
    clear() {
      assert.equal(active === this, false);
      events.push('clear:' + this.id);
    }
  }
  const context = vm.createContext({
    document: {
      querySelector: $,
      querySelectorAll() {
        return [];
      }
    },
    Html5Qrcode,
    Html5QrcodeScannerState: { NOT_STARTED: 1, SCANNING: 2, PAUSED: 3 },
    navigator: { mediaDevices: { getUserMedia() {} } },
    isSecureContext: secure,
    // No saved session: the real public/session.js (loaded from index.html
    // order) gets a 401 on restore, like a first visit.
    fetch: async () => ({ status: 401, ok: false, json: async () => ({ error: 'session_expired' }) }),
    console: { warn() {} },
    crypto: { randomUUID: () => `scan-${++scans}` },
    clock,
    scrollTo() {},
    setTimeout() {},
    clearTimeout() {},
    socket: {
      readyState: 1,
      send(message) {
        messages.push(JSON.parse(message));
      }
    }
  });
  vm.runInContext('Date.now = () => clock.now', context);
  loadPageScripts(context, 'index.html');
  vm.runInContext(
    'ws=socket;state={activeGameId:"game",game:{id:"game",question:1,questions:[{id:"q1",ordinal:1}]}}',
    context
  );
  $('#playerName').value = 'Alice';
  $('#playerType').value = 'person';
  return {
    $,
    context,
    events,
    instances,
    messages,
    clock,
    started,
    get active() {
      return active;
    },
    idle() {
      return vm.runInContext('cameraTask', context);
    }
  };
}

test('switching from scoring to players releases the camera before pairing', async () => {
  const app = browser(),
    { $ } = app;
  await $('#start').onclick();
  await app.context.page('players');
  await $('#pair').onclick();
  assert.deepEqual(app.events, ['start:reader', 'stop:reader', 'clear:reader', 'start:pairReader']);
  assert.equal(app.active.id, 'pairReader');
  await app.context.page('play');
  assert.equal(app.active, null);
  await $('#start').onclick();
  assert.equal(app.active.id, 'reader');
});

test('page changes and pairing wait for a pending scoring-camera startup', async () => {
  let release;
  const startGate = new Promise(resolve => {
    release = resolve;
  });
  const app = browser({ startGate, lateScanningFlag: true }),
    { $ } = app;
  const scoring = $('#start').onclick();
  await app.started;
  const switching = app.context.page('players'),
    pairing = $('#pair').onclick();
  assert.deepEqual(app.events, ['start:reader']);
  release();
  await Promise.all([scoring, switching, pairing]);
  assert.deepEqual(app.events, ['start:reader', 'stop:reader', 'clear:reader', 'start:pairReader']);
  assert.equal(app.active.id, 'pairReader');
});

test('camera permission errors remain visible and a subsequent retry can start', async () => {
  const app = browser({ failOnce: Object.assign(Error('Permission denied'), { name: 'NotAllowedError' }) }),
    { $ } = app;
  await $('#pair').onclick();
  assert.match($('#pairStatus').textContent, /Cameratoegang is geblokkeerd.*site-instellingen/);
  assert.equal($('#pair').disabled, false);
  await $('#pair').onclick();
  assert.equal(app.active.id, 'pairReader');
  assert.match($('#pairStatus').textContent, /Camera actief/);
});

test('insecure pages explain HTTPS without attempting to open a camera', async () => {
  const app = browser({ secure: false }),
    { $ } = app;
  await $('#pair').onclick();
  assert.match($('#pairStatus').textContent, /HTTPS/);
  assert.equal(app.instances.length, 0);
});

test('pairing submits a QR code once and releases the camera', async () => {
  const app = browser(),
    { $ } = app;
  await $('#pair').onclick();
  const scanner = app.active;
  scanner.onScan('qr-alice');
  scanner.onScan('qr-alice');
  await app.idle();
  assert.deepEqual(app.messages, [{ type: 'player.add', name: 'Alice', playerType: 'person', code: 'qr-alice' }]);
  assert.equal(app.active, null);
  assert.equal($('#playerName').value, '');
  assert.match($('#pairStatus').textContent, /QR-code gescand en verzonden/);
});

test('scoring scan area fits the smaller mobile camera viewport', async () => {
  const app = browser();
  await app.$('#start').onclick();
  for (const [width, height] of [
    [180, 180],
    [240, 320],
    [640, 480]
  ]) {
    const box = app.active.config.qrbox(width, height);
    assert.ok(box.width >= 50 && box.width < width);
    assert.ok(box.height >= 50 && box.height < height);
    assert.equal(box.width, box.height);
  }
});

test('advancing a question clears old scan feedback without restarting the camera', async () => {
  const app = browser();
  vm.runInContext(
    'state={games:[],players:[],activeGameId:"game",game:{id:"game",question:1,questions:[{id:"q1",ordinal:1,points:50,winners:[]}]}};render()',
    app.context
  );
  await app.$('#start').onclick();
  const scanner = app.active;
  app.$('#feedback').innerHTML = 'Old scan result';
  app.$('#next').onclick();
  assert.deepEqual(app.messages, [{ type: 'question.next', gameId: 'game', questionId: 'q1' }]);
  vm.runInContext(
    'state.game.question=2;state.game.questions.push({id:"q2",ordinal:2,points:50,winners:[]});render()',
    app.context
  );
  assert.equal(app.active, scanner);
  assert.deepEqual(app.events, ['start:reader']);
  assert.match(app.$('#feedback').innerHTML, /Vraag 2.*Scan de eerste winnaar/);
});

/* Show a card to the scanner for a while: the library reports it every frame. */
function hold(app, codes, ms) {
  for (const end = app.clock.now + ms; app.clock.now < end; app.clock.now += 100)
    for (const code of codes) app.active.onScan(code);
}
function goToQuestion(app, ordinal) {
  vm.runInContext(
    `state={games:[],players:[],activeGameId:"game",game:{id:"game",question:${ordinal},questions:[{id:"q${ordinal}",ordinal:${ordinal},points:50,winners:[]}]}};render()`,
    app.context
  );
}
const awards = app => app.messages.map(({ type, code, questionId }) => `${type}:${code}:${questionId}`);

test('a card held in view is scanned once', async () => {
  const app = browser();
  goToQuestion(app, 1);
  await app.$('#start').onclick();
  hold(app, ['anna'], 10_000);
  assert.deepEqual(awards(app), ['scan.award:anna:q1']);
});

test('a card still in view does not win the next question until it is shown again', async () => {
  const app = browser();
  goToQuestion(app, 1);
  await app.$('#start').onclick();
  hold(app, ['anna'], 3000);
  goToQuestion(app, 2);
  hold(app, ['anna'], 5000);
  assert.deepEqual(awards(app), ['scan.award:anna:q1']);
  app.clock.now += 2000;
  hold(app, ['anna'], 1000);
  assert.deepEqual(awards(app), ['scan.award:anna:q1', 'scan.award:anna:q2']);
});

test('several cards in view are each scanned once and none carries over', async () => {
  const app = browser();
  goToQuestion(app, 1);
  await app.$('#start').onclick();
  hold(app, ['anna', 'bram'], 3000);
  goToQuestion(app, 2);
  hold(app, ['anna', 'bram', 'zoe'], 3000);
  assert.deepEqual(awards(app), ['scan.award:anna:q1', 'scan.award:bram:q1', 'scan.award:zoe:q2']);
});

test('a scan carries the selected reverse mode', async () => {
  const app = browser();
  goToQuestion(app, 1);
  vm.runInContext('scoringScanMode = "reverse"', app.context);
  await app.$('#start').onclick();
  hold(app, ['anna'], 100);
  const message = app.messages.find(message => message.type === 'scan.award');
  assert.equal(message.scanMode, 'reverse');
});
