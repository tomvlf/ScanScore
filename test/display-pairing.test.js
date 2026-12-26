'use strict';

/* Display pairing (P3-3): the host screen issues an 8-character one-time code;
   the public scoreboard exchanges it for a display session without the room
   password. Only the HMAC is stored, codes expire after 10 minutes and are
   claimed with one DELETE ... RETURNING, so a code works exactly once. Wrong,
   used, expired and malformed codes all answer the same 403 pair_invalid.
   Guesses are rate-limited per client (route bucket) and globally (handler).
   Password rotation and "log out everywhere" invalidate open codes. */

const test = require('node:test'),
  assert = require('node:assert/strict'),
  { EventEmitter } = require('node:events');
const { application: buildApp } = require('./helper-app.js');
const { PAIR_CODE_ALPHABET, PAIR_CODE_LENGTH, PAIR_TTL_SECONDS } = require('../lib/core/constants.js');

const ROOM_ID = '11111111-1111-4111-8111-111111111111';
const ROOM_TITLE = 'Testruimte';
const OLD_PASSWORD = 'Old password 123!';
const NEW_PASSWORD = 'New password 456!';

function application() {
  const pairings = new Map(),
    tokenRoles = new Map();
  let currentHash = null,
    sessionCounter = 0;
  const client = {
    async query(sql, values = []) {
      if (sql.includes('FROM host_sessions s JOIN rooms')) {
        const required = values[1],
          actual = tokenRoles.get(values[0].toString('hex'));
        if (!actual || (required && required !== actual)) return { rows: [], rowCount: 0 };
        return {
          rows: [
            {
              id: ROOM_ID,
              title: ROOM_TITLE,
              login_name: ROOM_TITLE.toLowerCase(),
              session_id: 'session-' + actual,
              socket_role: actual,
              host_secret_hash: currentHash
            }
          ],
          rowCount: 1
        };
      }
      if (sql.startsWith('INSERT INTO display_pairings')) {
        pairings.set(values[0].toString('hex'), { roomId: values[1], expiresAt: Date.now() + values[2] * 1000 });
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('WITH claimed AS(')) {
        const key = values[0].toString('hex'),
          entry = pairings.get(key);
        if (entry && entry.expiresAt > Date.now()) {
          pairings.delete(key);
          return { rows: [{ id: entry.roomId, title: ROOM_TITLE }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }
      if (sql.startsWith('DELETE FROM display_pairings WHERE room_id')) {
        let removed = 0;
        for (const [key, entry] of [...pairings])
          if (entry.roomId === values[0]) {
            pairings.delete(key);
            removed++;
          }
        return { rows: [], rowCount: removed };
      }
      if (sql.startsWith('INSERT INTO host_sessions')) {
        const id = 'session-new-' + sessionCounter++;
        return { rows: [{ id }], rowCount: 1 };
      }
      if (sql.startsWith('INSERT INTO socket_tickets')) return { rows: [], rowCount: 1 };
      if (sql.startsWith('INSERT INTO login_attempts'))
        return { rows: values[0].map(value => ({ key_hash: value, attempts: 1 })), rowCount: values[0].length };
      if (sql.startsWith('SELECT host_secret_hash FROM rooms'))
        return { rows: [{ host_secret_hash: currentHash }], rowCount: 1 };
      if (sql.startsWith('SELECT * FROM rooms WHERE id=$1 FOR UPDATE'))
        return { rows: [{ id: values[0], host_secret_hash: currentHash }], rowCount: 1 };
      if (sql.startsWith('UPDATE rooms SET host_secret_hash')) {
        currentHash = values[0];
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('UPDATE host_sessions SET revoked_at')) return { rows: [], rowCount: 1 };
      if (sql.startsWith('DELETE FROM socket_tickets')) return { rows: [], rowCount: 1 };
      if (sql.startsWith('INSERT INTO audit_events')) return { rows: [], rowCount: 1 };
      if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql)) return { rows: [], rowCount: 0 };
      return { rows: [], rowCount: 0 };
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

  function request({ method = 'POST', url, body, headers = {}, ip = 'test-client' } = {}) {
    const req = new EventEmitter();
    Object.assign(req, {
      method,
      url,
      headers: { origin: 'http://localhost:8080', ...headers },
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
      end(body = '') {
        this.body = body ? JSON.parse(body) : null;
      }
    };
    const done = built.app.handle(req, res);
    if (body !== undefined) {
      // On the next tick: the router may await enforcement (session, rate
      // limit) before the handler attaches its body listeners, so a
      // synchronous emit here would be lost.
      setImmediate(() => {
        req.emit('data', Buffer.from(JSON.stringify(body)));
        req.emit('end');
      });
    }
    return done.then(() => res);
  }

  /* Register a known token as a session of the given role, so the fake
     savedSession join can recognize the cookie. */
  function cookieFor(role) {
    const token = role[0].repeat(43);
    tokenRoles.set(built.context.hmac('browser-session:' + token).toString('hex'), role);
    return 'scorescan_session=' + token;
  }

  /* The pairing exchange sets a display cookie; remember its role. */
  function rememberCookie(res, role) {
    const cookie = res.headers['set-cookie'];
    if (!cookie) return;
    const token = /scorescan_(?:session|display)=([A-Za-z0-9_-]{43})/.exec(cookie)?.[1];
    if (token) tokenRoles.set(built.context.hmac('browser-session:' + token).toString('hex'), role);
  }

  return { ...built, request, cookieFor, rememberCookie, pairings, setHash: hash => (currentHash = hash) };
}

async function issueCode(app) {
  const res = await app.request({ url: '/api/display/pairing', headers: { cookie: app.cookieFor('host') } });
  assert.equal(res.statusCode, 200);
  return res.body.code;
}

async function exchange(app, code, ip) {
  const res = await app.request({ url: '/api/display/pair', body: { code }, ...(ip ? { ip } : {}) });
  app.rememberCookie(res, 'display');
  return res;
}

test('the host issues 8-character codes without look-alike characters', async () => {
  const app = application();
  const pattern = new RegExp(`^[${PAIR_CODE_ALPHABET}]{${PAIR_CODE_LENGTH}}$`);
  for (let i = 0; i < 20; i++) {
    const code = await issueCode(app);
    assert.match(code, pattern);
    assert.ok(!/[ILO01]/.test(code), `code ${code} contains a look-alike character`);
  }
  assert.equal(PAIR_TTL_SECONDS, 600, 'codes are valid for 10 minutes');
});

test('a code exchanges once for a display session and then is spent', async () => {
  const app = application();
  const code = await issueCode(app);
  const first = await exchange(app, code);
  assert.equal(first.statusCode, 200);
  assert.equal(first.body.roomName, ROOM_TITLE);
  assert.match(first.body.socketTicket, /^[A-Za-z0-9_-]{43}$/);
  assert.match(first.headers['set-cookie'], /^scorescan_display=/, 'the host cookie of this browser stays');
  const second = await exchange(app, code);
  assert.equal(second.statusCode, 403);
  assert.equal(second.body.error, 'pair_invalid', 'a spent code gets the same error as a wrong one');
});

test('two parallel exchanges of one code yield exactly one success', async () => {
  const app = application();
  const code = await issueCode(app);
  const [a, b] = await Promise.all([exchange(app, code), exchange(app, code)]);
  assert.deepEqual([a.statusCode, b.statusCode].sort(), [200, 403], 'one exchange wins, the other gets pair_invalid');
});

test('wrong and malformed codes all answer the same pair_invalid', async () => {
  const app = application();
  const code = await issueCode(app);
  for (const bad of ['WRONGCODE', code.slice(0, 7), code + 'A', '00000000', '', null, 42]) {
    const res = await exchange(app, bad);
    assert.equal(res.statusCode, 403, `input ${JSON.stringify(bad)} is refused`);
    assert.equal(res.body.error, 'pair_invalid');
  }
  // Still valid: the failed guesses did not spend the real code, and
  // lowercase input is normalized to uppercase.
  const lower = await exchange(app, code.toLowerCase());
  assert.equal(lower.statusCode, 200);
});

test('an expired code is refused with pair_invalid', async () => {
  const app = application();
  const code = await issueCode(app);
  for (const [key, entry] of app.pairings) app.pairings.set(key, { ...entry, expiresAt: Date.now() - 1000 });
  const res = await exchange(app, code);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.error, 'pair_invalid');
});

test('pair guesses are rate limited per client', async () => {
  const app = application();
  for (let i = 0; i < 10; i++) {
    const res = await exchange(app, 'WRONGCODE', '198.51.100.7');
    assert.equal(res.statusCode, 403, `guess ${i + 1} is refused as pair_invalid`);
  }
  const eleventh = await exchange(app, 'WRONGCODE', '198.51.100.7');
  assert.equal(eleventh.statusCode, 429);
  assert.equal(eleventh.body.error, 'rate_limited');
  const other = await exchange(app, 'WRONGCODE', '198.51.100.8');
  assert.equal(other.statusCode, 403, 'a different client can still try');
});

test('pair guesses are rate limited globally', async () => {
  const app = application();
  for (let i = 0; i < 100; i++) {
    const res = await exchange(app, 'WRONGCODE', `198.51.100.${i + 1}`);
    assert.equal(res.statusCode, 403, `guess ${i + 1} is refused as pair_invalid`);
  }
  const hundredFirst = await exchange(app, 'WRONGCODE', '198.51.100.200');
  assert.equal(hundredFirst.statusCode, 429);
  assert.equal(hundredFirst.body.error, 'rate_limited');
});

test('a display session cannot create pairing codes or use host routes', async () => {
  const app = application();
  const code = await issueCode(app);
  const paired = await exchange(app, code);
  assert.equal(paired.statusCode, 200);
  const cookie = paired.headers['set-cookie'].split(';')[0];
  const create = await app.request({ url: '/api/display/pairing', headers: { cookie } });
  assert.equal(create.statusCode, 401, 'a display session cannot issue codes');
  const hostRoute = await app.request({ url: '/api/quizzes', body: {}, headers: { cookie } });
  assert.equal(hostRoute.statusCode, 401, 'a display session is refused on host routes');
});

test('"log out everywhere" invalidates open pairing codes', async () => {
  const app = application();
  const code = await issueCode(app);
  const revoke = await app.request({
    method: 'DELETE',
    url: '/api/session/all',
    headers: { cookie: app.cookieFor('host') }
  });
  assert.equal(revoke.statusCode, 200);
  const res = await exchange(app, code);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.error, 'pair_invalid');
});

test('a password rotation invalidates open pairing codes', async () => {
  const app = application();
  app.setHash(await app.context.sec.passHash(OLD_PASSWORD, ROOM_TITLE));
  const code = await issueCode(app);
  const rotated = await app.request({
    url: '/api/session/password',
    body: { roomName: ROOM_TITLE, currentPassword: OLD_PASSWORD, newPassword: NEW_PASSWORD },
    headers: { cookie: app.cookieFor('host') }
  });
  assert.equal(rotated.statusCode, 200);
  const res = await exchange(app, code);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.error, 'pair_invalid', 'rotation revoked the open code');
});

test('pairing routes refuse a foreign origin and a missing host session', async () => {
  const app = application();
  const foreign = await app.request({
    url: '/api/display/pair',
    body: { code: 'ABCDEFGH' },
    headers: { origin: 'https://evil.example' }
  });
  assert.equal(foreign.statusCode, 403);
  assert.equal(foreign.body.error, 'origin_denied');
  const anonymous = await app.request({ url: '/api/display/pairing' });
  assert.equal(anonymous.statusCode, 401);
  assert.equal(anonymous.body.error, 'session_expired');
});
