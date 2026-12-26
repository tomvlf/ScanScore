'use strict';

/* The hosts of a room hear how many big screens are connected; nobody else. */

const test = require('node:test'),
  assert = require('node:assert/strict'),
  { EventEmitter } = require('node:events');
const { createConnection } = require('../lib/ws/connection.js');
const { createPresence } = require('../lib/ws/presence.js');

function server() {
  const wss = Object.assign(new EventEmitter(), { clients: new Set() });
  createConnection(
    { config: {}, sec: { limited: () => false, log() {}, ipBuckets: new Map() }, deps: { setInterval: () => ({}) } },
    wss,
    {
      auth: async (ws, message) => {
        if (message.refuse) throw Error('auth');
        Object.assign(ws, {
          authed: true,
          role: message.role,
          room: { id: message.room || 'room' },
          sessionExpiresAt: message.expires || Date.now() + 60000
        });
      },
      act: async () => {},
      presence: createPresence(wss)
    }
  );
  return async function join(message) {
    const sent = [];
    const socket = Object.assign(new EventEmitter(), {
      readyState: 1,
      send: text => sent.push(JSON.parse(text)),
      close() {
        if (socket.readyState !== 1) return;
        socket.readyState = 3;
        wss.clients.delete(socket);
        socket.emit('close');
      }
    });
    wss.clients.add(socket);
    wss.emit('connection', socket, {});
    socket.emit('message', Buffer.from(JSON.stringify(message)));
    await socket.messageTask;
    return {
      socket,
      counts: () => sent.splice(0).map(entry => (assert.equal(entry.type, 'screens'), entry.connected))
    };
  };
}

test('a host hears the current count and every big screen that comes or goes', async () => {
  const join = server();
  const first = await join({ role: 'display' });
  const host = await join({ role: 'host' });
  assert.deepEqual(host.counts(), [1]);
  const second = await join({ role: 'display' });
  assert.deepEqual(host.counts(), [2]);
  first.socket.close();
  second.socket.close();
  assert.deepEqual(host.counts(), [1, 0]);
  assert.deepEqual([...first.counts(), ...second.counts()], [], 'a big screen is told nothing');
});

test('other rooms, other hosts and refused sockets do not count', async () => {
  const join = server();
  const host = await join({ role: 'host' });
  host.counts();
  await join({ role: 'display', room: 'other' });
  const refused = await join({ role: 'display', refuse: true });
  refused.socket.close();
  const colleague = await join({ role: 'host' });
  assert.deepEqual(colleague.counts(), [0]);
  colleague.socket.close();
  assert.deepEqual(host.counts(), [], 'nothing changed for this room');
});

test('an expired big screen does not count and an expired host is told nothing', async () => {
  const join = server();
  const expired = await join({ role: 'host', expires: Date.now() - 1 });
  expired.counts();
  await join({ role: 'display', expires: Date.now() - 1 });
  const host = await join({ role: 'host' });
  assert.deepEqual(host.counts(), [0]);
  await join({ role: 'display' });
  assert.deepEqual(host.counts(), [1]);
  assert.deepEqual(expired.counts(), []);
});
