'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  net = require('node:net'),
  WebSocket = require('ws');
const { startServer, ORIGIN } = require('./helper-server.js');

/* Sends a raw upgrade request, so the request target can be malformed.
   Resolves with the status line, or '' when the server never answers. */
function rawUpgrade(port, target, origin = ORIGIN) {
  return new Promise(resolve => {
    let reply = '';
    const socket = net.connect(port, '127.0.0.1', () =>
      socket.write(
        [
          `GET ${target} HTTP/1.1`,
          'Host: quiz.example.test',
          `Origin: ${origin}`,
          'Connection: Upgrade',
          'Upgrade: websocket',
          'Sec-WebSocket-Version: 13',
          'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
          '\r\n'
        ].join('\r\n')
      )
    );
    socket.setTimeout(2000, () => socket.destroy());
    socket.on('data', chunk => (reply += chunk));
    socket.on('error', () => {});
    socket.on('close', () => resolve(reply.split('\r\n')[0]));
  });
}

test('a malformed upgrade target is refused and the server keeps running', async t => {
  const { port, url } = await startServer(t);
  assert.equal(await rawUpgrade(port, '//'), 'HTTP/1.1 403 Forbidden');
  assert.equal((await fetch(url + '/healthz')).status, 200);
});

test('upgrades are refused for other paths and foreign origins', async t => {
  const { port } = await startServer(t);
  assert.equal(await rawUpgrade(port, '/other'), 'HTTP/1.1 403 Forbidden');
  assert.equal(await rawUpgrade(port, '/ws', 'https://evil.example'), 'HTTP/1.1 403 Forbidden');
});

test('a valid upgrade on /ws still opens a WebSocket', async t => {
  const { port } = await startServer(t);
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { Origin: ORIGIN } });
  await new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  const closed = new Promise(resolve => socket.once('close', resolve));
  socket.close();
  await closed;
});
