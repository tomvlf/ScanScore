'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  crypto = require('node:crypto'),
  fs = require('node:fs'),
  net = require('node:net'),
  os = require('node:os'),
  path = require('node:path'),
  { EventEmitter } = require('node:events'),
  { Writable } = require('node:stream'),
  WebSocket = require('ws');
const { serverSource } = require('./helper-source.js');
const { application } = require('./helper-app.js');
const { startServer, ORIGIN } = require('./helper-server.js');
const schema = fs.readFileSync('postgres-init/003-schema.sql', 'utf8'),
  server = serverSource();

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

/* Drives app.handle() with a real writable response so static file streams
   can pipe into it. */
function requester(app) {
  return (url, { method = 'GET', headers = {} } = {}) =>
    new Promise((resolve, reject) => {
      const chunks = [],
        response = new Writable({
          write(chunk, _encoding, done) {
            chunks.push(Buffer.from(chunk));
            done();
          }
        });
      response.statusCode = 200;
      response.headers = {};
      response.setHeader = (name, value) => {
        response.headers[name.toLowerCase()] = value;
      };
      response.writeHead = status => {
        response.statusCode = status;
      };
      response.on('error', reject);
      response.on('finish', () =>
        resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) })
      );
      app.handle({ method, url, headers, socket: { remoteAddress: 'test-client' } }, response).catch(reject);
    });
}

/* Sends a raw request over a TCP socket and resolves with the full reply.
   Used when the exact request bytes matter, such as upgrade headers. */
function rawRequest(port, lines) {
  return new Promise(resolve => {
    let reply = '';
    const socket = net.connect(port, '127.0.0.1', () => socket.write(lines.join('\r\n')));
    socket.setTimeout(2000, () => socket.destroy());
    socket.on('data', chunk => {
      reply += chunk;
      if (reply.includes('\r\n\r\n')) socket.end();
    });
    socket.on('error', () => {});
    socket.on('close', () => resolve(reply));
  });
}

test('fresh schema covers final application model and public auth controls', () => {
  for (const x of [
    'CREATE TABLE rooms',
    'CREATE TABLE games',
    'CREATE TABLE quiz_images',
    'CREATE TABLE host_sessions',
    'socket_role',
    'CREATE TABLE socket_tickets',
    'CREATE TABLE login_attempts',
    'display_mode',
    'display_language',
    'language_primary',
    'language_secondary',
    'prompt_alt',
    'layout',
    'scan_mode',
    'CREATE TABLE question_exclusions'
  ])
    assert(schema.includes(x));
  assert(!schema.includes('CREATE TABLE display_tokens'));
});

test('game actions lock the room row while they run', () => {
  // TODO(P2-1): the behaviour replacement (two parallel scans against real
  // PostgreSQL splitting the pool correctly) belongs in the Docker-based
  // suite test/functional-e2e.js. Left as a source assertion for now.
  assert(server.includes('FOR UPDATE'));
});

test('websocket upgrades do not negotiate per-message deflate', async t => {
  const { port } = await startServer(t);
  const reply = await rawRequest(port, [
    'GET /ws HTTP/1.1',
    'Host: quiz.example.test',
    `Origin: ${ORIGIN}`,
    'Connection: Upgrade',
    'Upgrade: websocket',
    'Sec-WebSocket-Version: 13',
    'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
    'Sec-WebSocket-Extensions: permessage-deflate; client_max_window_bits',
    '\r\n'
  ]);
  const [statusLine, ...headerLines] = reply.split('\r\n');
  assert.equal(statusLine, 'HTTP/1.1 101 Switching Protocols');
  assert.ok(
    !headerLines.some(line => /^sec-websocket-extensions:/i.test(line)),
    'per-message deflate must not be negotiated'
  );
});

test('an oversized websocket message closes the connection', async t => {
  const { port } = await startServer(t);
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { Origin: ORIGIN } });
  await new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  const closed = new Promise(resolve => socket.once('close', code => resolve(code)));
  socket.send(JSON.stringify({ type: 'auth', role: 'host', socketTicket: 'a'.repeat(43), padding: 'x'.repeat(20000) }));
  assert.equal(await closed, 1009, 'oversized frames are rejected with 1009');
});

test('static file serving never returns files outside public/', async () => {
  class Pool {
    on() {}
  }
  const { app } = application({ Pool });
  const request = requester(app);
  for (const url of [
    '/../lib/store.js',
    '/..%2flib%2fstore.js',
    '/%2e%2e/lib/store.js',
    '/..%2f..%2fetc%2fpasswd',
    '/%2e%2e%2f%2e%2e%2fetc%2fpasswd'
  ]) {
    const response = await request(url);
    assert.ok([403, 404].includes(response.status), `${url} answered ${response.status}`);
    assert.ok(!response.body.includes('use strict'), `${url} leaked a file outside public/`);
    assert.ok(!response.body.includes('CREATE TABLE'), `${url} leaked a file outside public/`);
  }
  const index = await request('/index.html');
  assert.equal(index.status, 200, 'files inside public/ are still served');
  assert.match(index.body.toString(), /<!DOCTYPE html>/i);
});

test('image reads are rate limited: the 301st request within a minute gets 429', async () => {
  class Pool {
    on() {}
    async connect() {
      return {
        async query() {
          return { rows: [], rowCount: 0 };
        },
        release() {}
      };
    }
  }
  const { app } = application({ Pool });
  const statuses = [];
  for (let i = 0; i < 301; i++) {
    const req = new EventEmitter();
    Object.assign(req, {
      method: 'GET',
      url: '/api/images/33333333-3333-4333-8333-333333333333',
      headers: {},
      socket: { remoteAddress: 'test-client' }
    });
    const res = mockResponse();
    await app.handle(req, res);
    statuses.push(res.statusCode);
  }
  assert.deepEqual([...new Set(statuses.slice(0, 300))], [401], 'the first 300 reads pass the limiter');
  assert.equal(statuses[300], 429, 'the 301st read within a minute is rate limited');
});

test('the HTTP server is configured with hard timeouts and a connection cap', () => {
  class Pool {
    on() {}
  }
  const { app } = application({ Pool });
  assert.equal(app.server.headersTimeout, 10000);
  assert.equal(app.server.requestTimeout, 180000);
  assert.equal(app.server.maxConnections, 256);
});

test('a missing vendor script returns 500 and the server keeps running', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scorescan-static-'));
  class Pool {
    on() {}
    async connect() {
      return {
        async query() {
          return { rows: [], rowCount: 0 };
        },
        release() {}
      };
    }
  }
  try {
    const { app } = application({ Pool, rootDir: dir });
    const request = requester(app);
    for (const file of ['html5-qrcode.min.js', 'qrcode.js']) {
      const missing = await request('/vendor/' + file);
      assert.equal(missing.status, 500, 'a read stream error becomes a 500, not a crash');
    }
    assert.equal((await request('/healthz')).status, 200, 'the server keeps serving');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test(
  'an unreadable static file returns 404 instead of crashing the stream',
  { skip: typeof process.getuid === 'function' && process.getuid() === 0 ? 'root can read any file' : false },
  async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scorescan-static-'));
    fs.mkdirSync(path.join(dir, 'public'));
    const hidden = path.join(dir, 'public', 'hidden.html');
    fs.writeFileSync(hidden, '<h1>secret</h1>');
    fs.chmodSync(hidden, 0o000);
    class Pool {
      on() {}
      async connect() {
        return {
          async query() {
            return { rows: [], rowCount: 0 };
          },
          release() {}
        };
      }
    }
    try {
      const { app } = application({ Pool, rootDir: dir });
      const request = requester(app);
      const response = await request('/hidden.html');
      assert.equal(response.status, 404, 'a read stream error after stat becomes a 404');
      assert.ok(!response.body.includes('secret'));
      assert.equal((await request('/healthz')).status, 200, 'the server keeps serving');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
);

test('an expired websocket session is closed on the next broadcast', async () => {
  class Pool {
    on() {}
    async connect() {
      return {
        async query() {
          return { rows: [], rowCount: 0 };
        },
        release() {}
      };
    }
  }
  const { context, wss } = application({ Pool });
  const closed = [],
    sent = [];
  const socket = (roomSlug, sessionExpiresAt) => ({
    authed: true,
    room: { id: 'room-id' },
    roomSlug,
    role: 'host',
    readyState: 1,
    sessionExpiresAt,
    send(message) {
      sent.push(JSON.parse(message));
    },
    close(code, reason) {
      closed.push([code, reason]);
    }
  });
  wss.clients.add(socket('room-slug', Date.now() - 1000));
  wss.clients.add(socket('other-slug', Date.now() + 60000));
  await context.broadcastState('room-slug');
  assert.deepEqual(closed, [[4401, 'authentication_expired']], 'the expired session is kicked');
  assert.deepEqual(sent, [], 'no state is built for sockets that are being closed');
});

test('routes that mutate room data require a session', async () => {
  class Pool {
    on() {}
    async connect() {
      return {
        async query() {
          return { rows: [], rowCount: 0 };
        },
        release() {}
      };
    }
  }
  const { app } = application({ Pool });
  const cases = [
    { method: 'POST', url: '/api/quizzes' },
    { method: 'POST', url: '/api/quizzes/import' },
    { method: 'POST', url: '/api/images', headers: { 'content-type': 'image/png' } },
    {
      method: 'POST',
      url: '/api/session/password',
      body: { roomName: 'Family Quiz', currentPassword: 'a long host password', newPassword: 'violet orchard rain 47!' }
    },
    { method: 'DELETE', url: '/api/session/all' },
    { method: 'DELETE', url: '/api/quizzes/33333333-3333-4333-8333-333333333333' }
  ];
  for (const c of cases) {
    const req = new EventEmitter();
    Object.assign(req, {
      method: c.method,
      url: c.url,
      headers: { origin: 'http://localhost:8080', ...(c.headers || {}) },
      socket: { remoteAddress: 'test-client' }
    });
    const res = mockResponse();
    const done = app.handle(req, res);
    req.emit('data', Buffer.from(JSON.stringify(c.body || {})));
    req.emit('end');
    await done;
    assert.equal(res.statusCode, 401, `${c.method} ${c.url}`);
    assert.equal(res.body, '{"error":"session_expired"}', `${c.method} ${c.url}`);
  }
});

test('password hashing runs at most two at a time with a bounded queue', async t => {
  const original = crypto.scrypt;
  let active = 0,
    maxActive = 0;
  crypto.scrypt = (...args) => {
    const callback = args[args.length - 1];
    active++;
    maxActive = Math.max(maxActive, active);
    setTimeout(() => {
      active--;
      callback(null, Buffer.alloc(64, 7));
    }, 25);
  };
  t.after(() => {
    crypto.scrypt = original;
  });
  class Pool {
    on() {}
  }
  const { context } = application({ Pool });
  const results = await Promise.allSettled(
    Array.from({ length: 12 }, () => context.sec.passHash('a long host password', 'Family Quiz'))
  );
  const fulfilled = results.filter(r => r.status === 'fulfilled'),
    rejected = results.filter(r => r.status === 'rejected');
  assert.equal(fulfilled.length, 10, 'two run at once and eight wait in the queue');
  assert.equal(rejected.length, 2, 'the queue is bounded');
  for (const r of rejected) assert.equal(r.reason.code, 'RESOURCE_BUSY');
  assert.ok(maxActive <= 2, `at most two hashes run at once (saw ${maxActive})`);
  for (const r of fulfilled) assert.match(r.value, /^scrypt\$/);
});

test('at most six image uploads read bodies at once; the seventh gets 503', async () => {
  const room = { id: 'room-id', slug: 'room-slug', session_id: 'session-id' };
  class Pool {
    on() {}
    async connect() {
      return {
        async query(sql) {
          if (sql.includes('FROM host_sessions s JOIN rooms')) return { rows: [room], rowCount: 1 };
          return { rows: [], rowCount: 0 };
        },
        release() {}
      };
    }
  }
  const { app, context } = application({ Pool });
  const headers = {
    origin: 'http://localhost:8080',
    'content-type': 'image/png',
    cookie: 'scorescan_session=' + 'a'.repeat(43)
  };
  const until = async predicate => {
    for (let i = 0; i < 200; i++) {
      if (predicate()) return;
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.fail('timed out waiting for the upload to reach the body reader');
  };
  const held = [];
  for (let i = 0; i < 6; i++) {
    const req = new EventEmitter();
    Object.assign(req, { method: 'POST', url: '/api/images', headers, socket: { remoteAddress: 'test-client' } });
    const res = mockResponse();
    const done = app.handle(req, res);
    await until(() => context.sec.imageReads.inFlight === i + 1);
    req.emit('data', Buffer.from('89504e470d0a1a0a', 'hex'));
    held.push({ req, done });
  }
  assert.equal(context.sec.imageReads.inFlight, 6, 'six upload bodies are in flight');
  const req = new EventEmitter();
  Object.assign(req, { method: 'POST', url: '/api/images', headers, socket: { remoteAddress: 'test-client' } });
  const res = mockResponse();
  const done = app.handle(req, res);
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  req.emit('data', Buffer.from('89504e470d0a1a0a', 'hex'));
  req.emit('end');
  await done;
  assert.equal(res.statusCode, 503, 'the seventh upload is refused while six bodies are in flight');
  assert.equal(res.body, '{"error":"temporarily_unavailable"}');
  for (const h of held) h.req.emit('end');
  await Promise.all(held.map(h => h.done));
});

test('idempotent schema upgrades cover display and bilingual columns', () => {
  const upgrades = fs
    .readdirSync('scripts/schema-upgrades')
    .map(file => fs.readFileSync('scripts/schema-upgrades/' + file, 'utf8'))
    .join('\n');
  for (const x of [
    'ADD COLUMN IF NOT EXISTS display_mode',
    'ADD COLUMN IF NOT EXISTS display_language',
    'ADD COLUMN IF NOT EXISTS language_primary',
    'ADD COLUMN IF NOT EXISTS language_secondary',
    'ADD COLUMN IF NOT EXISTS prompt_alt',
    'ADD COLUMN IF NOT EXISTS layout'
  ])
    assert(upgrades.includes(x));
});

test('static files get their own rate bucket: a page-load burst does not hit the API limit', async () => {
  class Pool {
    on() {}
    async connect() {
      return {
        async query() {
          return { rows: [], rowCount: 0 };
        },
        release() {}
      };
    }
  }
  const { app } = application({ Pool });
  const request = requester(app);
  // A page now loads ~29 static files (split CSS + per-lane scripts); well
  // over the old shared 120/minute API bucket must still serve them all.
  for (let i = 0; i < 150; i++) {
    const res = await request('/index.html');
    assert.equal(res.status, 200, `static request ${i + 1} must not be rate limited`);
  }
});

test('API routes keep the global per-IP limit of 120 requests per minute', async () => {
  class Pool {
    on() {}
    async connect() {
      return {
        async query() {
          return { rows: [], rowCount: 0 };
        },
        release() {}
      };
    }
  }
  const { app } = application({ Pool });
  const statuses = [];
  for (let i = 0; i < 121; i++) {
    const req = new EventEmitter();
    Object.assign(req, {
      method: 'GET',
      url: '/api/rooms/invite',
      headers: {},
      socket: { remoteAddress: 'test-client' }
    });
    const res = mockResponse();
    await app.handle(req, res);
    statuses.push(res.statusCode);
  }
  assert.deepEqual([...new Set(statuses.slice(0, 120))], [200], 'the first 120 API calls pass the limiter');
  assert.equal(statuses[120], 429, 'the 121st API call within a minute is rate limited');
});
