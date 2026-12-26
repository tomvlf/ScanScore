'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  vm = require('node:vm');
const { loadPageScripts } = require('./helper-scripts.js');

function browser(
  fetch,
  { savedSession = null, loginStatus = 200, sessionResponse = null, sessionFetch = null, storage = new Map() } = {}
) {
  const elements = new Map(),
    sockets = [],
    sessionRequests = [];
  const document = {
    querySelector(selector) {
      if (!elements.has(selector)) {
        const classes = new Set(['hidden']);
        elements.set(selector, {
          value: '',
          textContent: '',
          classList: {
            add(x) {
              classes.add(x);
            },
            remove(x) {
              classes.delete(x);
            },
            toggle(x, on) {
              if (on) classes.add(x);
              else classes.delete(x);
            },
            contains(x) {
              return classes.has(x);
            }
          },
          focus() {
            this.focused = true;
          },
          reportValidity() {
            return true;
          }
        });
      }
      return elements.get(selector);
    },
    querySelectorAll() {
      return [];
    }
  };
  class WebSocket {
    constructor() {
      this.readyState = 1;
      this.messages = [];
      sockets.push(this);
    }
    send(message) {
      this.messages.push(JSON.parse(message));
    }
    close() {}
  }
  const context = vm.createContext({
    document,
    fetch: async (url, options) => {
      if (!url.startsWith('/api/session')) return fetch(url, options);
      sessionRequests.push(options);
      if (sessionFetch) return sessionFetch(options, sessionRequests);
      const status = options.method === 'GET' ? (savedSession ? 200 : 401) : loginStatus;
      const response =
        sessionResponse ||
        savedSession ||
        (options.method === 'POST'
          ? { roomName: 'Family Quiz', socketTicket: 'signed-ticket' }
          : { roomName: 'Family Quiz' });
      return { status, ok: status === 200, json: async () => response };
    },
    WebSocket,
    crypto: globalThis.crypto,
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    location: { protocol: 'https:', host: 'quiz.example.test' },
    confirm() {
      return true;
    },
    setTimeout() {},
    clearTimeout() {}
  });
  loadPageScripts(context, 'index.html');
  const $ = selector => document.querySelector(selector);
  const prefilledRoom = $('#roomName').value;
  $('#roomName').value = 'Family Quiz';
  $('#secret').value = 'a long host password';
  $('#newRoomName').value = 'Family Quiz';
  $('#newSecret').value = 'a long host password';
  $('#scoreView').value = 'total';
  return { $, sockets, sessionRequests, storage, prefilledRoom };
}

test('duplicate room name explains how to create a different room or sign in', async () => {
  const { $, sockets } = browser(async () => ({ status: 409, ok: false }));
  await $('#createForm').onsubmit({ preventDefault() {} });
  assert.match($('#loginMessage').textContent, /ruimtenaam bestaat al/);
  assert.match($('#loginMessage').textContent, /andere naam/);
  assert.match($('#loginMessage').textContent, /Aanmelden.*bestaande wachtwoord/);
  assert.equal($('#toast').textContent, '', 'said once, next to the form');
  assert.equal($('#newRoomName').focused, true);
  assert.equal(sockets.length, 0);
});

test('weak passwords explain which pattern to avoid', async () => {
  const { $ } = browser(async () => ({ status: 400, ok: false, json: async () => ({ error: 'weak_password' }) }));
  await $('#createForm').onsubmit({ preventDefault() {} });
  assert.match($('#loginMessage').textContent, /onvoorspelbare wachtzin/);
  assert.match($('#loginMessage').textContent, /cijferreeksen/);
});

test('room creation rate limits explain when the user can retry', async () => {
  const { $ } = browser(async () => ({ status: 429, ok: false, json: async () => ({ error: 'rate_limited' }) }));
  await $('#createForm').onsubmit({ preventDefault() {} });
  assert.match($('#loginMessage').textContent, /15 seconden/);
  assert.match($('#loginMessage').textContent, /Aanmelden|meld je aan/);
});

test('room creation explains when the database schema is not ready', async () => {
  const { $ } = browser(async () => ({
    status: 503,
    ok: false,
    json: async () => ({ error: 'temporarily_unavailable' })
  }));
  await $('#createForm').onsubmit({ preventDefault() {} });
  assert.match($('#loginMessage').textContent, /server of database is nog niet gereed/);
});

test('creating a room automatically signs in with the chosen name and password', async () => {
  let request;
  const { $, sockets, sessionRequests } = browser(async (_url, options) => {
    request = JSON.parse(options.body);
    return { status: 201, ok: true, json: async () => ({ roomId: 'internal-room-id' }) };
  });
  const creating = $('#createForm').onsubmit({ preventDefault() {} });
  $('#newRoomName').value = 'Changed while creating';
  $('#newSecret').value = 'another password';
  await creating;
  assert.deepEqual(request, { roomName: 'Family Quiz', hostSecret: 'a long host password' });
  assert.equal(sockets.length, 1);
  const socket = sockets[0];
  socket.onopen();
  assert.deepEqual(socket.messages[0], { type: 'auth', role: 'host', socketTicket: 'signed-ticket' });
  assert.deepEqual(JSON.parse(sessionRequests.find(r => r.method === 'POST').body), {
    roomName: 'Family Quiz',
    secret: 'a long host password'
  });
  assert.equal($('#secret').value, '');
  assert.ok(!JSON.stringify(sessionRequests).includes('test-display-token'));
  socket.onmessage({
    data: JSON.stringify({
      type: 'auth.ok',
      roomId: 'internal-room-id',
      state: { games: [], game: null, activeGameId: null, players: [], revision: 1 }
    })
  });
  assert.equal($('#login').classList.contains('hidden'), true);
  assert.equal($('#app').classList.contains('hidden'), false);
  assert.equal($('#displayMore').href, '/scoreboard.html');
});

test('the sign-in and create screens each have their own form and one submit button', () => {
  const html = fs.readFileSync('public/index.html', 'utf8');
  for (const [form, button] of [
    ['loginForm', 'connect'],
    ['createForm', 'create']
  ]) {
    const markup = html.match(new RegExp(`<form id="${form}"[\\s\\S]*?</form>`))[0];
    const submits = [...markup.matchAll(/<button\b[^>]*>/g)]
      .map(match => match[0])
      .filter(tag => !/type="button"/.test(tag));
    assert.equal(submits.length, 1, `Enter in ${form} has one possible meaning`);
    assert.match(submits[0], new RegExp(`id="${button}"`));
  }
});

test('creating a room suggests a password that a typed one replaces', async () => {
  let request;
  const { $ } = browser(async (_url, options) => {
    request = JSON.parse(options.body);
    return { status: 201, ok: true, json: async () => ({ roomId: 'r' }) };
  });
  $('#newSecret').value = '';
  $('#showCreate').onclick();
  assert.equal($('#loginForm').classList.contains('hidden'), true);
  assert.equal($('#createForm').classList.contains('hidden'), false);
  const first = $('#newSecret').value;
  assert.match(first, /^[a-z]+(-[a-z]+){3}-\d\d$/);
  $('#suggestSecret').onclick();
  assert.notEqual($('#newSecret').value, first);
  const second = $('#newSecret').value;
  $('#newRoomName').onchange();
  assert.equal($('#newSecret').value, second, 'a suggestion someone may have written down stays');
  $('#newRoomName').value = second.split('-')[0];
  $('#newRoomName').onchange();
  assert.notEqual($('#newSecret').value, second, 'the room name may not be in the password');
  $('#newSecret').value = 'mijn eigen wachtzin 7';
  $('#newRoomName').onchange();
  await $('#createForm').onsubmit({ preventDefault() {} });
  assert.equal(request.hostSecret, 'mijn eigen wachtzin 7');
});

test('a sign-in that fails after creating the room can be retried on the sign-in screen', async () => {
  const { $ } = browser(async () => ({ status: 201, ok: true, json: async () => ({ roomId: 'r' }) }), {
    loginStatus: 503
  });
  $('#roomName').value = '';
  $('#secret').value = '';
  $('#showCreate').onclick();
  await $('#createForm').onsubmit({ preventDefault() {} });
  assert.equal($('#loginForm').classList.contains('hidden'), false);
  assert.equal($('#roomName').value, 'Family Quiz');
  assert.equal($('#secret').value, 'a long host password');
  assert.match($('#loginMessage').textContent, /tijdelijk niet beschikbaar/);
});

test('the last room name is filled in next time and the password is never stored', async () => {
  const { $, sockets, storage } = browser(() => assert.fail('Unexpected fetch'));
  await $('#loginForm').onsubmit({ preventDefault() {} });
  sockets[0].onmessage({
    data: JSON.stringify({
      type: 'auth.ok',
      state: { title: 'Café & Co', games: [], game: null, activeGameId: null, players: [], revision: 1 }
    })
  });
  assert.deepEqual([...storage.values()], ['Café & Co']);
  assert.equal($('#displayMore').href, '/scoreboard.html#Caf%C3%A9%20%26%20Co');
  assert.equal(browser(() => assert.fail('Unexpected fetch'), { storage }).prefilledRoom, 'Café & Co');
});

test('returning hosts sign in with room name and password, never a generated token', async () => {
  const { $, sockets, sessionRequests } = browser(() => assert.fail('Signing in must not create another room'));
  await $('#loginForm').onsubmit({ preventDefault() {} });
  sockets[0].onopen();
  assert.deepEqual(JSON.parse(sessionRequests.find(r => r.method === 'POST').body), {
    roomName: 'Family Quiz',
    secret: 'a long host password'
  });
  assert.deepEqual(sockets[0].messages[0], { type: 'auth', role: 'host', socketTicket: 'signed-ticket' });
  sockets[0].onclose({ code: 4401 });
  assert.match($('#loginMessage').textContent, /aanmelding is verlopen/);
});

test('hosts restore a saved session without requesting or sending a password', async () => {
  const { sockets, sessionRequests } = browser(() => assert.fail('Unexpected fetch'), {
    savedSession: { roomName: 'Family Quiz' }
  });
  await new Promise(setImmediate);
  assert.equal(sockets.length, 1);
  sockets[0].onopen();
  assert.deepEqual(sockets[0].messages, [{ type: 'auth', role: 'host' }]);
  assert.deepEqual(
    sessionRequests.map(r => r.method),
    ['GET']
  );
});

test('hosts authenticate the new socket once with a short-lived ticket', async () => {
  const { $, sockets } = browser(() => assert.fail('Unexpected fetch'), {
    sessionResponse: { roomName: 'Family Quiz', socketTicket: 'signed-ticket' }
  });
  $('#roomName').value = 'Family Quiz';
  $('#secret').value = 'a long host password';
  await $('#loginForm').onsubmit({ preventDefault() {} });
  sockets[0].onopen();
  assert.deepEqual(sockets[0].messages, [{ type: 'auth', role: 'host', socketTicket: 'signed-ticket' }]);
});

test('a slow boot restore cannot replace the ticket from a newly created room', async () => {
  let releaseRestore;
  const restoreResponse = new Promise(resolve => {
    releaseRestore = resolve;
  });
  const { $, sockets } = browser(() => assert.fail('Unexpected fetch'), {
    sessionFetch: async options => {
      if (options.method === 'GET') return restoreResponse;
      return { status: 200, ok: true, json: async () => ({ roomName: 'New Room', socketTicket: 'new-room-ticket' }) };
    }
  });
  await $('#loginForm').onsubmit({ preventDefault() {} });
  releaseRestore({ status: 401, ok: false, json: async () => ({ error: 'session_expired' }) });
  await new Promise(setImmediate);
  sockets[0].onopen();
  assert.deepEqual(sockets[0].messages, [{ type: 'auth', role: 'host', socketTicket: 'new-room-ticket' }]);
});

test('incorrect login credentials stay on the form without opening a socket', async () => {
  const { $, sockets } = browser(() => assert.fail('Unexpected fetch'), { loginStatus: 401 });
  await $('#loginForm').onsubmit({ preventDefault() {} });
  assert.equal(sockets.length, 0);
  assert.match($('#loginMessage').textContent, /Ruimtenaam of wachtwoord is onjuist/);
});

test('network failures show a persistent failure instead of stale success', async () => {
  const { $, sockets } = browser(async () => {
    throw Error('Network failed');
  });
  $('#loginMessage').textContent = 'Ruimte gemaakt';
  await $('#createForm').onsubmit({ preventDefault() {} });
  assert.match($('#loginMessage').textContent, /Controleer de velden en je verbinding/);
  assert.equal($('#toast').textContent, '', 'said once, next to the form');
  assert.equal(sockets.length, 0);
  assert.equal($('#create').disabled, false);
});

test('invalid creation fields do not submit or sign in', async () => {
  const { $, sockets } = browser(() => assert.fail('Invalid form must not submit'));
  $('#createForm').reportValidity = () => false;
  await $('#createForm').onsubmit({ preventDefault() {} });
  assert.equal(sockets.length, 0);
});

test('a new game requires an explicit point pool and sends it to the server', async () => {
  const { $, sockets } = browser(() => assert.fail('Starting a game must not create another room'));
  await $('#loginForm').onsubmit({ preventDefault() {} });
  $('#pointsPerQuestion').value = '50';
  $('#gameForm').reportValidity = () => false;
  $('#gameForm').onsubmit({ preventDefault() {} });
  assert.equal(sockets[0].messages.length, 0);
  $('#gameForm').reportValidity = () => true;
  $('#gameForm').onsubmit({ preventDefault() {} });
  assert.deepEqual(sockets[0].messages, [{ type: 'game.start', pointsPerQuestion: 50 }]);
  assert.equal($('#pointsPerQuestion').value, '');
});

test('question navigation and winner corrections carry the displayed game and question', async () => {
  const { $, sockets } = browser(() => assert.fail('Unexpected fetch'));
  await $('#loginForm').onsubmit({ preventDefault() {} });
  const socket = sockets[0];
  socket.onmessage({
    data: JSON.stringify({
      type: 'auth.ok',
      roomId: 'room',
      state: {
        games: [],
        activeGameId: 'game',
        game: {
          id: 'game',
          question: 2,
          questions: [
            { id: 'q1', ordinal: 1, winners: [] },
            { id: 'q2', ordinal: 2, points: 50, winners: [{ playerId: 'alice', points: 50 }] }
          ]
        },
        players: [{ id: 'alice', name: 'Alice', score: 50, scores: { q2: 50 } }],
        revision: 2
      }
    })
  });
  $('#previous').onclick();
  $('#winners').onclick({
    target: {
      closest() {
        return { dataset: { removeWinner: 'alice' } };
      }
    }
  });
  assert.deepEqual(socket.messages, [
    { type: 'question.select', gameId: 'game', questionId: 'q2', targetQuestionId: 'q1' },
    { type: 'winner.remove', gameId: 'game', questionId: 'q2', playerId: 'alice' }
  ]);
  assert.equal($('#poolInfo').textContent, '1 winnaar · 50 punten');
  assert.equal($('#winnerNames').textContent, 'Alice');
  assert.equal($('#play').classList.contains('is-playing'), true);
  assert.equal($('#console').classList.contains('hidden'), false);
  $('#next').onclick();
  assert.deepEqual(socket.messages[2], { type: 'question.next', gameId: 'game', questionId: 'q2' });
  socket.onmessage({
    data: JSON.stringify({
      type: 'state',
      state: {
        games: [],
        activeGameId: 'game',
        game: { id: 'game', question: 3, questions: [{ id: 'q3', ordinal: 3, points: 50, winners: [] }] },
        players: [],
        revision: 3
      }
    })
  });
  assert.equal($('#playTitle').textContent, 'Vraag 3');
  assert.equal($('#poolInfo').textContent, 'Nog geen winnaars');
  assert.equal($('#winnerNames').textContent, '50 punten te verdelen');
  assert.match($('#feedback').innerHTML, /Vraag 3/);
});

test('stopped games are read-only while player registration remains available', async () => {
  const { $, sockets } = browser(() => assert.fail('Unexpected fetch'));
  await $('#loginForm').onsubmit({ preventDefault() {} });
  sockets[0].onmessage({
    data: JSON.stringify({
      type: 'auth.ok',
      roomId: 'room',
      state: {
        games: [],
        activeGameId: null,
        game: { id: 'old', endedAt: '2026-01-01', question: 1, questions: [{ id: 'q1', ordinal: 1, winners: [] }] },
        players: [],
        revision: 1
      }
    })
  });
  assert.equal($('#next').disabled, true);
  assert.equal($('#start').disabled, true);
  assert.equal($('#gameForm').classList.contains('hidden'), false);
  assert.equal($('#play').classList.contains('is-playing'), false);
  assert.equal($('#console').classList.contains('hidden'), true);
  await $('#start').onclick();
  assert.match($('#toast').textContent, /Start eerst een spel/);
  assert.equal(sockets[0].messages.length, 0);
});
