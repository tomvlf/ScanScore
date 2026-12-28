'use strict';

const assert = require('node:assert/strict'),
  crypto = require('node:crypto'),
  WebSocket = require('ws');
const APP = (process.env.APP_URL || 'http://app:8080').replace(/\/$/, ''),
  ORIGIN = process.env.PUBLIC_ORIGIN || 'https://quiz.example.test',
  // Compose can reuse a one-off container's IP. Keep this suite in its own
  // rate-limit bucket when the app trusts the test proxy header.
  CLIENT_IP = process.env.TEST_CLIENT_IP || `198.51.100.${crypto.randomInt(1, 255)}`;
const room = `Reverse ${crypto.randomBytes(5).toString('hex')}`,
  secret = 'reverse scan test secret';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

class Client {
  constructor(role) {
    this.role = role;
    this.queue = [];
    this.waiters = [];
  }
  async open() {
    const login = await fetch(APP + '/api/session?role=' + this.role, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json', 'x-forwarded-for': CLIENT_IP },
      body: JSON.stringify({ roomName: room, secret })
    });
    assert.equal(login.status, 200);
    const ticket = (await login.json()).socketTicket;
    this.ws = new WebSocket(APP.replace(/^http/, 'ws') + '/ws', {
      headers: { Origin: ORIGIN, 'x-forwarded-for': CLIENT_IP }
    });
    this.ws.on('message', data => this.push(JSON.parse(data)));
    this.ws.on('close', (code, reason) => {
      for (const waiter of this.waiters) {
        clearTimeout(waiter.timer);
        waiter.reject(Error(`WebSocket closed (${code}: ${reason})`));
      }
      this.waiters = [];
    });
    await new Promise((resolve, reject) => {
      this.ws.once('open', resolve);
      this.ws.once('error', reject);
    });
    this.send({ type: 'auth', role: this.role, socketTicket: ticket });
    return this.next(message => message.type === 'auth.ok');
  }
  push(message) {
    const index = this.waiters.findIndex(waiter => waiter.predicate(message));
    if (index >= 0) {
      const [waiter] = this.waiters.splice(index, 1);
      clearTimeout(waiter.timer);
      waiter.resolve(message);
    } else this.queue.push(message);
  }
  next(predicate, timeout = 7000) {
    const index = this.queue.findIndex(predicate);
    if (index >= 0) return Promise.resolve(this.queue.splice(index, 1)[0]);
    return new Promise((resolve, reject) => {
      const waiter = { predicate, resolve, reject, timer: null };
      waiter.timer = setTimeout(() => {
        this.waiters = this.waiters.filter(candidate => candidate !== waiter);
        reject(Error('Timed out waiting for message'));
      }, timeout);
      this.waiters.push(waiter);
    });
  }
  send(message) {
    this.ws.send(JSON.stringify(message));
  }
  close() {
    this.ws?.close();
  }
}

async function stateAfter(client, type, payload = {}) {
  client.send({ type, ...payload });
  return client.next(message => message.type === 'state');
}

async function rejected(client, type, payload = {}) {
  client.send({ type, ...payload });
  const message = await client.next(message => message.type === 'error');
  assert.equal(message.code, 'action_rejected');
  return message;
}

async function scan(client, code, key, gameId, questionId, scanMode) {
  client.send({ type: 'scan.award', code, idempotencyKey: key, gameId, questionId, ...(scanMode ? { scanMode } : {}) });
  return client.next(message => message.type === 'scan.result' || message.type === 'error');
}

function player(state, name) {
  return state.players.find(entry => entry.name === name);
}

function score(state, name) {
  return player(state, name)?.score || 0;
}

function currentQuestion(state) {
  return state.game.questions.find(question => question.ordinal === state.game.question);
}

function assertScores(state, expected) {
  for (const [name, points] of Object.entries(expected))
    assert.ok(Math.abs(score(state, name) - points) < 1e-9, `${name}: expected ${points}, got ${score(state, name)}`);
}

(async () => {
  for (let i = 0; i < 40; i++) {
    try {
      if ((await fetch(APP + '/readyz')).ok) break;
    } catch {}
    await wait(250);
  }
  const created = await fetch(APP + '/api/rooms', {
    method: 'POST',
    headers: { origin: ORIGIN, 'content-type': 'application/json', 'x-forwarded-for': CLIENT_IP },
    body: JSON.stringify({ roomName: room, hostSecret: secret })
  });
  assert.equal(created.status, 201);
  const host = new Client('host');
  await host.open();
  for (const [name, code, playerType] of [
    ['Alice', 'qr-alice', 'person'],
    ['Bram', 'qr-bram', 'person'],
    ['Charlie', 'qr-charlie', 'team']
  ])
    await stateAfter(host, 'player.add', { name, code, playerType });

  const started = await stateAfter(host, 'game.start', { pointsPerQuestion: 50 });
  const gameId = started.state.activeGameId,
    questionId = currentQuestion(started.state).id,
    aliceId = player(started.state, 'Alice').id,
    charlieId = player(started.state, 'Charlie').id;
  assert.equal(currentQuestion(started.state).scanMode, 'normal');
  assert.equal(currentQuestion(started.state).scanLocked, false);

  const firstKey = crypto.randomUUID();
  let result = await scan(host, 'qr-alice', firstKey, gameId, questionId, 'reverse');
  assert.equal(result.ok, true);
  assert.equal(result.mode, 'reverse');
  assert.equal(result.recipientCount, 2);
  assert.equal(result.points, 25);
  let state = (await host.next(message => message.type === 'state')).state;
  assertScores(state, { Alice: 0, Bram: 25, Charlie: 25 });
  assert.equal(currentQuestion(state).scanMode, 'reverse');
  assert.equal(currentQuestion(state).scanLocked, true);
  assert.deepEqual(currentQuestion(state).excludedPlayerIds, [aliceId]);

  result = await scan(host, 'qr-bram', crypto.randomUUID(), gameId, questionId, 'reverse');
  assert.equal(result.ok, true);
  state = (await host.next(message => message.type === 'state')).state;
  assertScores(state, { Alice: 0, Bram: 0, Charlie: 50 });

  const emptyKey = crypto.randomUUID();
  result = await scan(host, 'qr-charlie', emptyKey, gameId, questionId, 'reverse');
  assert.equal(result.type, 'error');
  assert.equal(result.reason, 'no_recipients');
  state = (await stateAfter(host, 'game.select', { gameId })).state;
  assertScores(state, { Alice: 0, Bram: 0, Charlie: 50 });

  state = (await stateAfter(host, 'award.undo', { gameId, questionId })).state;
  assertScores(state, { Alice: 0, Bram: 25, Charlie: 25 });
  assert.deepEqual(currentQuestion(state).excludedPlayerIds, [aliceId]);

  result = await scan(host, 'qr-charlie', emptyKey, gameId, questionId, 'reverse');
  assert.equal(result.ok, true, 'the rejected key can be reused after a correction');
  state = (await host.next(message => message.type === 'state')).state;
  assertScores(state, { Alice: 0, Bram: 50, Charlie: 0 });

  const mixed = await rejected(host, 'scan.award', {
    code: 'qr-bram',
    idempotencyKey: crypto.randomUUID(),
    gameId,
    questionId,
    scanMode: 'normal'
  });
  assert.equal(mixed.reason, 'scan_mode_locked');

  state = (await stateAfter(host, 'exclusion.remove', { gameId, questionId, playerId: aliceId })).state;
  assertScores(state, { Alice: 25, Bram: 25, Charlie: 0 });
  state = (await stateAfter(host, 'exclusion.remove', { gameId, questionId, playerId: charlieId })).state;
  assertScores(state, { Alice: 0, Bram: 0, Charlie: 0 });
  assert.equal(currentQuestion(state).winners.length, 0);
  assert.equal(currentQuestion(state).exclusions.length, 0);
  assert.equal(currentQuestion(state).scanLocked, true);
  assert.equal(currentQuestion(state).scanMode, 'reverse');

  const oldKey = await rejected(host, 'scan.award', {
    code: 'qr-alice',
    idempotencyKey: firstKey,
    gameId,
    questionId,
    scanMode: 'reverse'
  });
  assert.equal(oldKey.reason, 'duplicate_request');

  result = await scan(host, 'qr-alice', crypto.randomUUID(), gameId, questionId, 'reverse');
  assert.equal(result.ok, true);
  state = (await host.next(message => message.type === 'state')).state;
  assertScores(state, { Alice: 0, Bram: 25, Charlie: 25 });

  state = (await stateAfter(host, 'player.add', { name: 'Dana', code: 'qr-dana', playerType: 'team' })).state;
  assertScores(state, { Alice: 0, Bram: 25, Charlie: 25, Dana: 0 });
  result = await scan(host, 'qr-bram', crypto.randomUUID(), gameId, questionId, 'reverse');
  assert.equal(result.ok, true);
  state = (await host.next(message => message.type === 'state')).state;
  assertScores(state, { Alice: 0, Bram: 0, Charlie: 25, Dana: 25 });

  const display = new Client('display');
  const displayAuth = await display.open();
  const displayQuestion = currentQuestion(displayAuth.state);
  assert.equal(displayQuestion.scanMode, 'reverse');
  assert.equal('exclusions' in displayQuestion, false);
  assert.equal('excludedPlayerIds' in displayQuestion, false);

  host.close();
  display.close();
  console.log('Reverse scan end-to-end feature suite passed');
})().catch(error => {
  console.error(error);
  process.exit(1);
});
