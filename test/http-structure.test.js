'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path'),
  { EventEmitter } = require('node:events');
const { serverSource } = require('./helper-source.js');
const { application } = require('./helper-app.js');
const { loadConfig } = require('../lib/core/config.js');

/* Lint-style source test, kept on purpose (P2-1 plan): SQL must be built from
   static statements with value arrays, never from interpolated or
   concatenated strings. The behaviour behind it is covered by the
   parameterization test below. */
test('SQL calls use static statements with value arrays', () => {
  const s = serverSource();
  assert.ok(!/query\s*\(\s*`[^`]*\$\{/s.test(s), 'no ${} inside SQL template literals');
  assert.ok(!/query\s*\(\s*'[^']*'\s*\+/s.test(s), 'no string concatenation inside query() calls');
});

function mockResponse() {
  return {
    statusCode: 200,
    headers: {},
    body: '',
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value;
    },
    writeHead(status) {
      this.statusCode = status;
    },
    end(body = '') {
      this.body = String(body);
    }
  };
}

async function request(app, { method = 'GET', url = '/', headers = {}, body } = {}) {
  const req = new EventEmitter();
  Object.assign(req, { method, url, headers, socket: { remoteAddress: 'test-client' } });
  const res = mockResponse();
  const done = app.handle(req, res);
  if (body !== undefined) {
    req.emit('data', Buffer.from(JSON.stringify(body)));
    req.emit('end');
  }
  await done;
  return res;
}

/* Fake pool that records every query and lets each test script the answers. */
function recordingPool(onQuery = () => ({ rows: [], rowCount: 0 })) {
  const queries = [];
  const client = {
    async query(sql, values = []) {
      queries.push({ sql, values });
      return onQuery(sql, values);
    },
    release() {}
  };
  class Pool {
    on() {}
    async connect() {
      return client;
    }
    async query(sql, values) {
      return client.query(sql, values);
    }
  }
  return { Pool, queries };
}

function hostSocket(messages) {
  return {
    room: { id: 'room-id', slug: 'room-slug' },
    role: 'host',
    session: 'session-id',
    req: { headers: {}, socket: { remoteAddress: 'test-client' } },
    readyState: 1,
    send(message) {
      messages.push(JSON.parse(message));
    }
  };
}

test('user input travels in value arrays and never inside SQL text', async () => {
  const marker = "x'); DROP TABLE rooms;--",
    secret = 'a long host password';
  const { Pool, queries } = recordingPool((sql, values) => {
    if (sql.startsWith('INSERT INTO login_attempts'))
      return { rows: values[0].map(key => ({ key_hash: key, attempts: 1 })), rowCount: values[0].length };
    if (sql.includes('FOR UPDATE')) return { rows: [{ id: 'room-id', slug: 'room-slug' }], rowCount: 1 };
    if (sql.startsWith('INSERT INTO rooms')) return { rows: [{ id: 'room-id' }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  });
  const { app, context } = application({ Pool });
  const created = await request(app, {
    method: 'POST',
    url: '/api/rooms',
    headers: { origin: 'http://localhost:8080' },
    body: { roomName: marker, hostSecret: secret }
  });
  assert.equal(created.statusCode, 201);
  const messages = [];
  await context.act(hostSocket(messages), { type: 'player.add', name: marker, code: 'qr-1', playerType: 'person' });
  assert.ok(queries.length > 0);
  for (const { sql, values } of queries) {
    assert.ok(!sql.includes('DROP TABLE'), `SQL text leaked input: ${sql}`);
    assert.ok(
      !sql.includes(secret) && !values.includes(secret),
      'the password is hashed before it reaches the database'
    );
    if (values.length) assert.match(sql, /\$[1-9]/, `values passed without placeholders: ${sql}`);
  }
  assert.ok(
    queries.some(({ values }) => values.includes(marker)),
    'the injected marker travels as a query value, not as SQL text'
  );
});

test('secrets come from the environment or _FILE variables and startup refuses when they are missing', () => {
  assert.throws(() => loadConfig({}, process.cwd()), /required/);
  const env = {
    DATABASE_URL: 'postgresql://test.invalid/test',
    SECRET_PEPPER: 'test-only-pepper',
    QR_ENCRYPTION_KEY: Buffer.alloc(32).toString('base64')
  };
  const config = loadConfig(env, process.cwd());
  assert.equal(config.databaseUrl, env.DATABASE_URL);
  assert.equal(config.pepper, env.SECRET_PEPPER);
  assert.equal(config.qrKey.length, 32);
  assert.throws(
    () => loadConfig({ ...env, QR_ENCRYPTION_KEY: Buffer.alloc(16).toString('base64') }, process.cwd()),
    /required/
  );
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scorescan-config-'));
  try {
    const fileEnv = {};
    const expected = {
      DATABASE_URL_FILE: 'postgresql://from-file.invalid/db',
      SECRET_PEPPER_FILE: 'file-pepper',
      QR_ENCRYPTION_KEY_FILE: Buffer.alloc(32, 7).toString('base64')
    };
    for (const [name, content] of Object.entries(expected)) {
      const file = path.join(dir, name);
      fs.writeFileSync(file, content);
      fileEnv[name] = file;
    }
    const fromFiles = loadConfig(fileEnv, process.cwd());
    assert.equal(fromFiles.databaseUrl, expected.DATABASE_URL_FILE);
    assert.equal(fromFiles.pepper, expected.SECRET_PEPPER_FILE);
    assert.equal(fromFiles.qrKey.length, 32);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('injected database errors never leak their message to clients', async () => {
  const secret = 'hunter2';
  const { Pool } = recordingPool(sql => {
    if (sql.startsWith('INSERT INTO login_attempts'))
      throw Error(`relation login_attempts missing, password=${secret}`);
    if (sql.includes('CROSS JOIN'))
      throw Object.assign(Error(`column socket_role missing, token=${secret}`), { code: '42703' });
    if (sql === 'SELECT 1')
      throw Object.assign(Error(`connection failed, password=${secret}`), { code: 'ECONNREFUSED' });
    if (sql.includes('FOR UPDATE')) return { rows: [{ id: 'room-id', slug: 'room-slug' }], rowCount: 1 };
    if (sql.startsWith('INSERT INTO players')) throw Error(`duplicate key value, secret=${secret}`);
    return { rows: [], rowCount: 0 };
  });
  const { app, context } = application({ Pool });
  const denied = await request(app, {
    method: 'POST',
    url: '/api/rooms',
    headers: { origin: 'http://localhost:8080' },
    body: { roomName: 'Family Quiz', hostSecret: 'a long host password' }
  });
  assert.equal(denied.statusCode, 400);
  assert.equal(denied.body, '{"error":"request_failed"}');
  assert.ok(!denied.body.includes(secret));
  for (const url of ['/healthz', '/readyz']) {
    const probe = await request(app, { url });
    assert.equal(probe.statusCode, 503);
    assert.equal(probe.body, '{"error":"schema_unavailable"}');
    assert.ok(!probe.body.includes(secret), `${url} must not leak the database error`);
  }
  const messages = [];
  await context.act(hostSocket(messages), { type: 'player.add', name: 'Alice', code: 'qr-1', playerType: 'person' });
  const failure = messages.find(m => m.type === 'error');
  assert.equal(failure.code, 'action_rejected');
  assert.equal(failure.reason, 'request_failed');
  assert.ok(!JSON.stringify(failure).includes(secret), 'the WebSocket error must not leak the database error');
});
