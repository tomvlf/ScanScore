'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  net = require('node:net'),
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
    'layout'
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

test('server pins stream errors, timeouts and cookie hardening', () => {
  assert(server.includes('server.headersTimeout = 10000'));
  assert(server.includes('server.requestTimeout = 180000'));
  assert(server.includes("vendor.on('error'"));
  assert(server.includes("stream.on('error'"));
  assert(server.includes('__Host-scorescan_session'));
  assert(server.includes('Date.now() >= x.sessionExpiresAt'));
});

test('server resists slow-body and brute-force abuse', () => {
  assert(server.includes('login-pair:'));
  assert(server.includes('loginThrottle'));
  assert(server.includes('LOGIN_ROOM_DELAY_THRESHOLD'));
  assert(server.includes('hashActive < HASH_CONCURRENCY'));
  assert(server.includes('sec.imageReads.inFlight >= MAX_IMAGE_READS'));
  assert(server.includes('server.maxConnections = 256'));
  assert(server.includes('sessionCheck(req'));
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
