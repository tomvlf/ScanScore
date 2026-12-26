'use strict';

/* Pairing a big screen by scanning it: the screen asks for a request, a host
   approves the code, the screen claims its session with a secret that never
   appears in the QR code. */

const test = require('node:test'),
  assert = require('node:assert/strict'),
  { EventEmitter } = require('node:events');
const { application: buildApp } = require('./helper-app.js');

const ROOM = { id: 'room-id', title: 'Testruimte' };

function application() {
  const requests = [],
    sessions = new Map(),
    clock = { now: 0 },
    audits = [];
  const key = value => value.toString('hex');
  const open = row => row.expires > clock.now;
  const client = {
    async query(sql, values = []) {
      const found = rows => ({ rows, rowCount: rows.length });
      if (sql.includes('FROM host_sessions s JOIN rooms')) {
        const role = sessions.get(key(values[0]));
        return found(
          !role || (values[1] && values[1] !== role) ? [] : [{ ...ROOM, session_id: 's', socket_role: role }]
        );
      }
      if (sql.startsWith('INSERT INTO host_sessions')) {
        sessions.set(key(values[1]), sql.includes("'display'") ? 'display' : 'host');
        return found([{ id: 'new-session' }]);
      }
      if (sql.startsWith('INSERT INTO display_requests')) {
        requests.push({ code: key(values[0]), claim: key(values[1]), room: null, expires: clock.now + values[2] });
        return found([]);
      }
      if (sql.startsWith('UPDATE display_requests')) {
        const row = requests.find(entry => entry.code === key(values[1]) && !entry.room && open(entry));
        if (row) Object.assign(row, { room: values[0], expires: clock.now + values[2] });
        return { rows: [], rowCount: row ? 1 : 0 };
      }
      if (sql.includes('DELETE FROM display_requests WHERE claim_hash')) {
        const index = requests.findIndex(entry => entry.claim === key(values[0]) && entry.room && open(entry));
        return found(index < 0 ? [] : (requests.splice(index, 1), [ROOM]));
      }
      if (sql.startsWith('SELECT 1 FROM display_requests'))
        return found(requests.filter(entry => entry.claim === key(values[0]) && open(entry)));
      if (sql.startsWith('DELETE FROM display_requests WHERE room_id'))
        for (const row of requests.filter(entry => entry.room === values[0])) requests.splice(requests.indexOf(row), 1);
      if (sql.startsWith('INSERT INTO audit_events')) audits.push(values);
      return found([]);
    },
    release() {}
  };
  class Pool {
    on() {}
    async connect() {
      return client;
    }
  }
  const built = buildApp({ Pool });
  sessions.set(key(built.context.sec.hmac('browser-session:' + 'h'.repeat(43))), 'host');
  const cookies = { host: 'scorescan_session=' + 'h'.repeat(43) };

  async function call(
    path,
    body = {},
    { cookie, ip = 'client', origin = 'http://localhost:8080', method = 'POST' } = {}
  ) {
    const req = new EventEmitter();
    Object.assign(req, {
      method,
      url: path,
      headers: { origin, ...(cookie && { cookie }) },
      socket: { remoteAddress: ip }
    });
    const res = {
      statusCode: 200,
      headers: {},
      setHeader(name, value) {
        this.headers[name.toLowerCase()] = value;
      },
      writeHead(status) {
        this.statusCode = status;
      },
      end(text = '') {
        this.body = text ? JSON.parse(text) : null;
      }
    };
    const done = built.app.handle(req, res);
    process.nextTick(() => {
      req.emit('data', Buffer.from(JSON.stringify(body)));
      req.emit('end');
    });
    await done;
    return res;
  }
  return {
    clock,
    audits,
    requests,
    cookies,
    call,
    ask: options => call('/api/display/requests', {}, options),
    approve: (code, options = { cookie: cookies.host }) => call('/api/display/requests/approve', { code }, options),
    claim: secret => call('/api/display/requests/claim', { secret })
  };
}

test('a screen is paired after a host approves its code, exactly once', async () => {
  const app = application();
  const { code, secret, expiresIn } = (await app.ask()).body;
  assert.match(code, /^[A-HJKMNP-Z2-9]{8}$/);
  assert.equal(expiresIn, 600);
  assert.deepEqual((await app.claim(secret)).body, { waiting: true });
  assert.equal((await app.approve(code)).statusCode, 200);

  const claimed = await app.claim(secret);
  assert.equal(claimed.body.roomName, ROOM.title);
  assert.match(claimed.body.socketTicket, /^[\w-]{43}$/);
  const cookie = claimed.headers['set-cookie'];
  assert.match(cookie, /^scorescan_display=.*HttpOnly/);
  assert.equal((await app.claim(secret)).statusCode, 403, 'a second claim gets nothing');
  assert.equal((await app.approve(code)).statusCode, 403, 'a used code cannot be approved again');

  // The new session is read-only: it cannot approve another screen.
  const other = (await app.ask()).body;
  assert.equal((await app.approve(other.code, { cookie: cookie.split(';')[0] })).statusCode, 401);
});

test('neither the code nor the stored values are enough to claim a session', async () => {
  const app = application();
  const { code, secret } = (await app.ask()).body;
  await app.approve(code);
  for (const guess of [code, 'x'.repeat(43), '', null, { length: 43 }])
    assert.equal((await app.claim(guess)).statusCode, 403);
  const stored = JSON.stringify([app.requests, app.audits]);
  assert.ok(!stored.includes(code) && !stored.includes(secret), 'only hashes are stored and nothing is logged');
  assert.equal((await app.claim(secret)).statusCode, 200, 'wrong guesses do not use up the request');
});

test('an approval cannot be taken over by a second approval', async () => {
  const app = application();
  const { code } = (await app.ask()).body;
  assert.equal((await app.approve(code)).statusCode, 200);
  assert.equal((await app.approve(code)).statusCode, 403);
});

test('requests expire: ten minutes to approve, one minute to claim', async () => {
  const app = application();
  const late = (await app.ask()).body;
  app.clock.now += 601;
  assert.equal((await app.approve(late.code)).statusCode, 403);
  assert.equal((await app.claim(late.secret)).statusCode, 403, 'the screen has to ask for a new code');
  const missed = (await app.ask()).body;
  await app.approve(missed.code);
  app.clock.now += 61;
  assert.equal((await app.claim(missed.secret)).statusCode, 403);
});

test('"log out everywhere" cancels an approval that was not claimed yet', async () => {
  const app = application();
  const { code, secret } = (await app.ask()).body;
  await app.approve(code);
  const out = await app.call('/api/session/all', {}, { method: 'DELETE', cookie: app.cookies.host });
  assert.equal(out.statusCode, 200);
  assert.equal((await app.claim(secret)).statusCode, 403);
});

test('approving needs a host session, the right origin and a valid code', async () => {
  const app = application();
  const { code } = (await app.ask()).body;
  assert.equal((await app.approve(code, {})).statusCode, 401);
  assert.equal((await app.approve(code, { cookie: app.cookies.host, origin: 'https://evil.example' })).statusCode, 403);
  for (const wrong of ['ABCDEFGH', 'abc', '', null, 12345678]) assert.equal((await app.approve(wrong)).statusCode, 403);
  assert.equal((await app.approve(` ${code.toLowerCase()} `)).statusCode, 200);
});

test('asking for codes is limited per client and for everyone together', async () => {
  const app = application();
  for (let i = 0; i < 30; i++) assert.equal((await app.ask()).statusCode, 200);
  assert.equal((await app.ask()).statusCode, 429, 'per client');
  for (let i = 0; i < 270; i++) assert.equal((await app.ask({ ip: '198.51.100.' + i })).statusCode, 200);
  assert.equal((await app.ask({ ip: '203.0.113.1' })).statusCode, 429, 'in total');
});
