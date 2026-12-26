'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  net = require('node:net'),
  WebSocket = require('ws');
const { serverSource } = require('./helper-source.js');
const { startServer, ORIGIN } = require('./helper-server.js');
const schema = fs.readFileSync('postgres-init/003-schema.sql', 'utf8'),
  server = serverSource();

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

test('server pins static containment, image read limits, stream errors and timeouts', () => {
  assert(server.includes('startsWith(config.publicDir + path.sep)'));
  assert(server.includes('sec.limited(sec.imageReadBuckets, sec.ip(req), 300, 60000)'));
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
