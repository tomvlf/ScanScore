'use strict';

/* Invite code (P3-2): when ROOM_INVITE_CODE is set, room creation requires it.
   Missing and wrong codes get 403 {"error":"invite_required"}, guesses are
   rate-limited, and the correct code lets the room through. When unset,
   nothing changes. */

const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path'),
  { EventEmitter } = require('node:events');
const { application: buildApp, baseEnv } = require('./helper-app.js');
const { loadConfig } = require('../lib/core/config.js');

const CODE = 'geheim-uitnodigingswoord-42';

function application(env = {}) {
  const rooms = new Map(),
    attempts = new Map();
  const client = {
    async query(sql, values = []) {
      if (sql.startsWith('INSERT INTO login_attempts')) {
        const rows = [];
        for (const value of values[0]) {
          const hash = value.toString('hex'),
            entry = attempts.get(hash);
          const count = entry && entry.expires_at > Date.now() ? entry.attempts + 1 : 1;
          attempts.set(hash, { attempts: count, expires_at: Date.now() + 15000 });
          rows.push({ key_hash: value, attempts: count });
        }
        return { rows, rowCount: rows.length };
      }
      if (sql.startsWith('INSERT INTO rooms')) {
        const [slug, title, hash] = values,
          login = title.toLowerCase();
        if (rooms.has(login)) throw Object.assign(Error('duplicate'), { code: '23505' });
        const room = { id: 'room-' + rooms.size, slug, title, login_name: login, host_secret_hash: hash };
        rooms.set(login, room);
        return { rows: [room], rowCount: 1 };
      }
      if (sql.startsWith('INSERT INTO audit_events')) return { rows: [], rowCount: 1 };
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
  class WebSocketServer extends EventEmitter {
    constructor() {
      super();
      this.clients = new Set();
    }
  }
  const built = buildApp({ env, Pool, WebSocketServer });
  return { ...built, rooms, attempts };
}

function request(app, { method = 'POST', url = '/api/rooms', body, headers = {} } = {}) {
  const req = new EventEmitter();
  Object.assign(req, {
    method,
    url,
    headers: { origin: 'http://localhost:8080', ...headers },
    socket: { remoteAddress: 'test-client' }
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
  const done = app.handle(req, res);
  if (body !== undefined) {
    req.emit('data', Buffer.from(JSON.stringify(body)));
    req.emit('end');
  }
  return done.then(() => res);
}

const create = (app, body, headers) => request(app, { body, headers });

test('room creation requires the invite code when one is configured', async () => {
  const app = application({ ROOM_INVITE_CODE: CODE });
  const missing = await create(app, { roomName: 'Family Quiz', hostSecret: 'a long host password' });
  assert.equal(missing.statusCode, 403);
  assert.equal(missing.body.error, 'invite_required');
  const wrong = await create(app, {
    roomName: 'Family Quiz',
    hostSecret: 'a long host password',
    inviteCode: 'het-foute-woord'
  });
  assert.equal(wrong.statusCode, 403);
  assert.equal(wrong.body.error, 'invite_required');
  assert.equal(app.rooms.size, 0, 'nothing is stored without a valid invite code');
  const correct = await create(app, {
    roomName: 'Family Quiz',
    hostSecret: 'a long host password',
    inviteCode: CODE
  });
  assert.equal(correct.statusCode, 201);
  assert.equal(app.rooms.size, 1);
});

test('room creation is unchanged when no invite code is configured', async () => {
  const app = application();
  const res = await create(app, { roomName: 'Family Quiz', hostSecret: 'a long host password' });
  assert.equal(res.statusCode, 201);
  assert.equal(app.rooms.size, 1);
});

test('invite code guesses are rate limited per client, other clients can still try', async () => {
  const app = application({ ROOM_INVITE_CODE: CODE, TRUST_PROXY_HOPS: '1' });
  const from = ip => ({ 'x-forwarded-for': ip });
  for (let i = 0; i < 10; i++) {
    const res = await create(
      app,
      { roomName: 'Quiz ' + i, hostSecret: 'a long host password', inviteCode: 'wrong' },
      from('198.51.100.7')
    );
    assert.equal(res.statusCode, 403, `guess ${i + 1} is refused as invite_required`);
    assert.equal(res.body.error, 'invite_required');
  }
  const eleventh = await create(
    app,
    { roomName: 'Quiz 11', hostSecret: 'a long host password', inviteCode: 'wrong' },
    from('198.51.100.7')
  );
  assert.equal(eleventh.statusCode, 429);
  assert.equal(eleventh.body.error, 'rate_limited');
  const correct = await create(
    app,
    { roomName: 'Quiz 12', hostSecret: 'a long host password', inviteCode: CODE },
    from('198.51.100.8')
  );
  assert.equal(correct.statusCode, 201, 'a different client can still create a room with the correct code');
});

test('GET /api/rooms/invite reports whether a code is required', async () => {
  const open = application(),
    locked = application({ ROOM_INVITE_CODE: CODE });
  const openRes = await request(open, { method: 'GET', url: '/api/rooms/invite' });
  assert.equal(openRes.statusCode, 200);
  assert.deepEqual(openRes.body, { required: false });
  const lockedRes = await request(locked, { method: 'GET', url: '/api/rooms/invite' });
  assert.equal(lockedRes.statusCode, 200);
  assert.deepEqual(lockedRes.body, { required: true });
  const foreign = await request(locked, {
    method: 'GET',
    url: '/api/rooms/invite',
    headers: { origin: 'https://evil.example' }
  });
  assert.equal(foreign.statusCode, 403);
  assert.equal(foreign.body.error, 'origin_denied');
});

test('config: invite code is optional, defaults to unset, and supports _FILE', () => {
  const config = loadConfig(baseEnv(), process.cwd());
  assert.equal(config.roomInviteCode, null);
  assert.equal(config.roomImageQuotaMb, 250);
  const fromEnv = loadConfig(baseEnv({ ROOM_INVITE_CODE: CODE, ROOM_IMAGE_QUOTA_MB: '50' }), process.cwd());
  assert.equal(fromEnv.roomInviteCode, CODE);
  assert.equal(fromEnv.roomImageQuotaMb, 50);
  const invalid = loadConfig(baseEnv({ ROOM_IMAGE_QUOTA_MB: 'not-a-number' }), process.cwd());
  assert.equal(invalid.roomImageQuotaMb, 250, 'an invalid quota falls back to the default');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scorescan-invite-'));
  try {
    const file = path.join(dir, 'invite-code');
    fs.writeFileSync(file, CODE + '\n');
    const fromFile = loadConfig(baseEnv({ ROOM_INVITE_CODE_FILE: file }), process.cwd());
    assert.equal(fromFile.roomInviteCode, CODE, 'the _FILE variant is trimmed like other secrets');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
