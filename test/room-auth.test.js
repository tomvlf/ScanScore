'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  { EventEmitter } = require('node:events');
const { application: buildApp } = require('./helper-app.js');

function application({ production = false, trustProxyHops = 0, countConnections = false } = {}) {
  const rooms = new Map(),
    sessions = new Map(),
    tickets = new Map(),
    attempts = new Map(),
    poolState = { open: 0, maxOpen: 0 };
  const client = {
    async query(sql, values = []) {
      if (sql.startsWith('INSERT INTO rooms')) {
        const [slug, title, hash] = values,
          login_name = title.toLowerCase();
        if (rooms.has(login_name)) throw Object.assign(Error('duplicate'), { code: '23505' });
        const room = { id: 'database-room-id', slug, title, login_name, host_secret_hash: hash };
        rooms.set(login_name, room);
        return { rows: [room], rowCount: 1 };
      }
      if (sql.startsWith('SELECT host_secret_hash FROM rooms')) {
        const room = [...rooms.values()].find(r => r.id === values[0]);
        return { rows: room ? [{ host_secret_hash: room.host_secret_hash }] : [], rowCount: room ? 1 : 0 };
      }
      if (sql.startsWith('SELECT * FROM rooms')) {
        const room = sql.includes('WHERE id=$1')
          ? [...rooms.values()].find(r => r.id === values[0])
          : sql.includes('login_name')
            ? rooms.get(values[0].toLowerCase())
            : [...rooms.values()].find(r => r.slug === values[0]);
        return { rows: room ? [room] : [], rowCount: room ? 1 : 0 };
      }
      if (sql.startsWith('UPDATE rooms SET host_secret_hash')) {
        const room = [...rooms.values()].find(r => r.id === values[1]);
        room.host_secret_hash = values[0];
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('INSERT INTO host_sessions')) {
        const id = 'session-' + sessions.size;
        sessions.set(id, {
          id,
          room_id: values[0],
          token_hash: values[1],
          role: values[2],
          expires_at: Date.now() + 24 * 60 * 60e3
        });
        return { rows: [{ id, expires_at: new Date(sessions.get(id).expires_at) }], rowCount: 1 };
      }
      if (sql.startsWith('INSERT INTO login_attempts')) {
        const rows = [];
        for (const value of values[0]) {
          const hash = value.toString('hex'),
            entry = attempts.get(hash);
          const attemptsForKey = entry && entry.expires_at > Date.now() ? entry.attempts + 1 : 1;
          attempts.set(hash, {
            attempts: attemptsForKey,
            expires_at: entry && entry.expires_at > Date.now() ? entry.expires_at : Date.now() + 15 * 60e3
          });
          rows.push({ key_hash: value, attempts: attemptsForKey });
        }
        return { rows, rowCount: rows.length };
      }
      if (sql.startsWith('INSERT INTO socket_tickets')) {
        tickets.set(values[1].toString('hex'), {
          session_id: values[0],
          role: values[2],
          expires_at: Date.now() + 30000
        });
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('WITH claimed AS')) {
        const key = values[0].toString('hex'),
          ticket = tickets.get(key);
        if (ticket && ticket.role === values[1]) tickets.delete(key);
        const session = ticket?.role === values[1] && ticket.expires_at > Date.now() && sessions.get(ticket.session_id);
        const roleMatches = session?.role === values[1];
        const room = session && [...rooms.values()].find(r => r.id === session.room_id);
        const active = roleMatches && session && !session.revoked_at && session.expires_at > Date.now();
        return {
          rows:
            room && active
              ? [{ ...room, session_id: session.id, session_expires_at: new Date(session.expires_at) }]
              : [],
          rowCount: room && active ? 1 : 0
        };
      }
      if (sql.includes('FROM host_sessions s JOIN rooms')) {
        const session = [...sessions.values()].find(
          s =>
            (sql.includes('s.id=$1') ? s.id === values[0] : s.token_hash.equals(values[0])) &&
            (values[1] == null || s.role === values[1]) &&
            !s.revoked_at &&
            s.expires_at > Date.now()
        );
        const room = session && [...rooms.values()].find(r => r.id === session.room_id);
        return {
          rows: room ? [{ ...room, session_id: session.id, session_expires_at: new Date(session.expires_at) }] : [],
          rowCount: room ? 1 : 0
        };
      }
      if (sql.startsWith('UPDATE host_sessions SET revoked_at')) {
        if (sql.includes('WHERE id IN')) return { rows: [], rowCount: 0 };
        for (const session of sessions.values())
          if (session.id === values[0] || session.room_id === values[0]) session.revoked_at = Date.now();
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('DELETE FROM socket_tickets WHERE session_id IN')) {
        for (const [hash, ticket] of tickets)
          if ([...sessions.values()].some(session => session.id === ticket.session_id && session.room_id === values[0]))
            tickets.delete(hash);
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('DELETE FROM socket_tickets WHERE session_id')) {
        for (const [hash, ticket] of tickets) if (ticket.session_id === values[0]) tickets.delete(hash);
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
    release() {}
  };
  class Pool {
    on() {}
    async connect() {
      if (!countConnections) return client;
      poolState.open++;
      poolState.maxOpen = Math.max(poolState.maxOpen, poolState.open);
      return {
        query: (sql, values) => client.query(sql, values),
        release() {
          poolState.open--;
        }
      };
    }
  }
  class WebSocketServer extends EventEmitter {
    constructor() {
      super();
      this.clients = new Set();
    }
  }
  const built = buildApp({
    env: { NODE_ENV: production ? 'production' : 'test', TRUST_PROXY_HOPS: String(trustProxyHops) },
    Pool,
    WebSocketServer
  });
  const context = built.context,
    handle = built.handle,
    wss = built.wss;
  return {
    context,
    wss,
    client,
    rooms,
    sessions,
    tickets,
    attempts,
    poolState,
    async request(method, url, body, headers = {}) {
      const request = new EventEmitter();
      Object.assign(request, {
        method,
        url,
        headers: { origin: 'http://localhost:8080', ...headers },
        socket: { remoteAddress: 'test-client' }
      });
      const response = {
        statusCode: 200,
        headers: {},
        setHeader(name, value) {
          this.headers[name.toLowerCase()] = value;
        },
        writeHead(status) {
          this.statusCode = status;
        },
        end(body) {
          this.body = JSON.parse(body);
        }
      };
      const done = handle(request, response);
      // Emit on the next tick: the router may await enforcement (session,
      // rate limit) before the handler attaches its body listeners, so a
      // synchronous emit here would be lost.
      setImmediate(() => {
        request.emit('data', Buffer.from(JSON.stringify(body)));
        request.emit('end');
      });
      await done;
      return response;
    },
    create(body) {
      return this.request('POST', '/api/rooms', body);
    },
    async signIn(roomName, secret, role = 'host') {
      return this.request('POST', '/api/session?role=' + role, { roomName, secret });
    },
    rotatePassword(roomName, currentPassword, newPassword, cookie) {
      return this.request(
        'POST',
        '/api/session/password',
        { roomName, currentPassword, newPassword },
        { cookie, origin: 'http://localhost:8080' }
      );
    },
    revokeAll(cookie) {
      return this.request('DELETE', '/api/session/all', {}, { cookie, origin: 'http://localhost:8080' });
    },
    clientIp(headers = {}, remoteAddress = 'test-client') {
      return context.ip({ headers, socket: { remoteAddress } });
    },
    async authenticate(message, cookie) {
      const messages = [],
        socket = {
          clientIp: 'test-client',
          send(data) {
            messages.push(JSON.parse(data));
          },
          close(code) {
            this.closed = code;
          }
        };
      await context.auth(
        socket,
        { type: 'auth', ...message },
        { socket: { remoteAddress: 'test-client' }, headers: { cookie } }
      );
      wss.clients.add(socket);
      return { socket, message: messages[0] };
    },
    act(socket, message) {
      return context.act(socket, message);
    }
  };
}

test('room creation accepts a name and password and returning hosts use that name', async () => {
  const app = application(),
    hostSecret = 'a long host password';
  const created = await app.create({ roomName: '  Family Quiz  ', hostSecret });
  assert.equal(created.statusCode, 201);
  assert.match(created.body.roomId, /^[a-f0-9-]{36}$/);
  const login = await app.signIn(' FAMILY QUIZ ', hostSecret, 'host');
  const auth = await app.authenticate({ role: 'host', socketTicket: login.body.socketTicket });
  assert.equal(auth.socket.authed, true);
  assert.equal(auth.message.roomId, created.body.roomId);
  assert.equal(auth.message.state.title, 'Family Quiz');
  const duplicate = await app.create({ roomName: 'family quiz', hostSecret });
  assert.equal(duplicate.statusCode, 409);
});

test('generated room IDs and arbitrary tokens cannot authenticate a host', async () => {
  const app = application(),
    hostSecret = 'a long host password';
  const created = await app.create({ roomName: 'Family Quiz', hostSecret });
  assert.ok(!('displayToken' in created.body));
  await assert.rejects(
    app.authenticate({ role: 'host', roomId: created.body.roomId, secret: hostSecret }),
    /session_expired/
  );
  await assert.rejects(app.authenticate({ role: 'host', socketTicket: 'a'.repeat(43) }), /session_expired/);
  assert.equal((await app.signIn('Family Quiz', 'a'.repeat(15), 'host')).statusCode, 400);
  assert.equal((await app.signIn('Family Quiz', 'violet orchard rain 47!', 'host')).statusCode, 401);
});

test('empty names and invalid passwords cannot create a room', async () => {
  const app = application();
  for (const body of [
    { roomName: ' ', hostSecret: 'a long host password' },
    { roomName: 'Quiz', hostSecret: 'short-password' },
    { roomName: 'Quiz', hostSecret: 'passwordpassword' },
    { roomName: 'Quiz', hostSecret: '1234567890123456' },
    { roomName: 'Family Quiz', hostSecret: 'My Family Quiz password!' },
    { roomName: 'Q'.repeat(81), hostSecret: 'a long host password' }
  ]) {
    const response = await app.create(body);
    assert.equal(response.statusCode, 400);
    if (body.roomName.trim() === 'Quiz' || body.roomName === 'Family Quiz')
      assert.equal(response.body.error, 'weak_password');
  }
});

test('display signs in with room name/password but cannot mutate room data', async () => {
  const app = application(),
    hostSecret = 'a long host password';
  await app.create({ roomName: 'Family Quiz', hostSecret });
  const displayLogin = await app.signIn(' FAMILY QUIZ ', hostSecret, 'display');
  const display = await app.authenticate({ role: 'display', socketTicket: displayLogin.body.socketTicket });
  assert.equal(display.socket.role, 'display');
  assert.equal(display.message.state.title, 'Family Quiz');
  assert.ok(!('quizzes' in display.message.state));
  const hostLogin = await app.signIn('FAMILY QUIZ', hostSecret, 'host');
  const host = await app.authenticate({ role: 'host', socketTicket: hostLogin.body.socketTicket });
  assert.deepEqual(host.message.state.quizzes, []);
  await assert.rejects(app.act(display.socket, { type: 'player.add', name: 'Intruder' }), /forbidden/);
});

test('persistent cookie restores both screens and logout revokes future access', async () => {
  const app = application({ production: true }),
    hostSecret = 'a long host password';
  await app.create({ roomName: 'Family Quiz', hostSecret });
  const login = await app.signIn('family quiz', hostSecret, 'host');
  assert.equal(login.statusCode, 200);
  const cookie = login.headers['set-cookie'];
  assert.match(cookie, /HttpOnly; SameSite=Strict; Max-Age=86400/);
  assert.match(cookie, /; Secure$/);
  assert.match(cookie, /^__Host-scorescan_session=/);
  const tossed = cookie.replace('__Host-scorescan_session=', 'scorescan_session=');
  assert.equal((await app.request('GET', '/api/session?role=host', {}, { cookie: tossed })).statusCode, 401);
  assert.ok(!JSON.stringify(login.body).includes(hostSecret));
  assert.ok(!cookie.includes(hostSecret));
  const restored = await app.request('GET', '/api/session?role=host', {}, { cookie });
  assert.equal(restored.body.roomName, 'Family Quiz');
  const displayLogin = await app.signIn('family quiz', hostSecret, 'display'),
    displayCookie = displayLogin.headers['set-cookie'];
  assert.equal((await app.request('GET', '/api/session?role=host', {}, { cookie: displayCookie })).statusCode, 401);
  assert.equal(
    (
      await app.request('POST', '/api/images', Buffer.from('bad'), {
        cookie: displayCookie,
        origin: 'http://localhost:8080',
        'content-type': 'image/png'
      })
    ).statusCode,
    401
  );
  const sockets = [];
  for (const [role, sessionCookie] of [
    ['host', cookie],
    ['display', displayCookie]
  ]) {
    const ticketed = await app.request('GET', '/api/session?role=' + role, {}, { cookie: sessionCookie });
    const auth = await app.authenticate({ role, socketTicket: ticketed.body.socketTicket });
    sockets.push(auth.socket);
    assert.equal(auth.socket.authed, true);
    assert.equal(auth.socket.role, role);
    assert.ok(!('sessionToken' in auth.message));
  }
  const logout = await app.request('DELETE', '/api/session', {}, { cookie });
  assert.equal(logout.statusCode, 200);
  assert.match(logout.headers['set-cookie'], /Max-Age=0/);
  assert.equal(sockets[0].closed, 4401);
  assert.equal(sockets[1].closed, undefined);
  assert.equal((await app.request('GET', '/api/session?role=host', {}, { cookie })).statusCode, 401);
  await assert.rejects(app.authenticate({ role: 'host' }), /session_expired/);
  await app.request('DELETE', '/api/session', {}, { cookie: displayCookie });
  assert.equal(sockets[1].closed, 4401);
});

test('host and display work side by side in one browser and end separately', async () => {
  const app = application({ production: true }),
    hostSecret = 'a long host password';
  await app.create({ roomName: 'Family Quiz', hostSecret });
  const pair = async () => {
    const host = (await app.signIn('Family Quiz', hostSecret, 'host')).headers['set-cookie'].split(';')[0],
      display = (await app.signIn('Family Quiz', hostSecret, 'display')).headers['set-cookie'].split(';')[0];
    return { host, display, both: `${host}; ${display}` };
  };
  const status = async (role, cookie) =>
    (await app.request('GET', '/api/session?role=' + role, {}, { cookie })).statusCode;

  const first = await pair();
  assert.match(first.host, /^__Host-scorescan_session=/);
  assert.match(first.display, /^__Host-scorescan_display=/);
  assert.equal(await status('host', first.both), 200);
  assert.equal(await status('display', first.both), 200);
  const screenOff = await app.request('DELETE', '/api/session?role=display', {}, { cookie: first.both });
  assert.match(screenOff.headers['set-cookie'], /^__Host-scorescan_display=;.*Max-Age=0/);
  assert.equal(await status('display', first.both), 401);
  assert.equal(await status('host', first.both), 200, 'disconnecting the screen keeps the host signed in');

  const second = await pair();
  const hostOff = await app.request('DELETE', '/api/session?role=host', {}, { cookie: second.both });
  assert.match(hostOff.headers['set-cookie'], /^__Host-scorescan_session=;.*Max-Age=0/);
  assert.equal(await status('host', second.both), 401);
  assert.equal(await status('display', second.both), 200, 'signing out the host keeps the screen connected');

  const third = await pair();
  const allOff = await app.request('DELETE', '/api/session', {}, { cookie: third.both });
  assert.equal(allOff.headers['set-cookie'].length, 2, 'without a role both sessions of this browser end');
  assert.equal(await status('host', third.both), 401);
  assert.equal(await status('display', third.both), 401);
  assert.equal((await app.request('DELETE', '/api/session?role=admin', {}, { cookie: third.both })).statusCode, 400);
});

test('a display session never counts as a host, whichever cookie carries it', async () => {
  const app = application(),
    hostSecret = 'a long host password';
  await app.create({ roomName: 'Family Quiz', hostSecret });
  const token = async role =>
    /=([A-Za-z0-9_-]{43});/.exec((await app.signIn('Family Quiz', hostSecret, role)).headers['set-cookie'])[1];
  const display = await token('display'),
    host = await token('host');
  const upload = cookie =>
    app.request('POST', '/api/images', Buffer.from('bad'), {
      cookie,
      origin: 'http://localhost:8080',
      'content-type': 'image/png'
    });
  for (const cookie of [
    `scorescan_session=${display}`,
    `scorescan_display=${display}`,
    // A host token in the display cookie opens nothing either.
    `scorescan_display=${host}`
  ]) {
    assert.equal((await app.request('GET', '/api/session?role=host', {}, { cookie })).statusCode, 401);
    assert.equal((await app.request('POST', '/api/display/pairing', {}, { cookie })).statusCode, 401);
    assert.equal((await upload(cookie)).statusCode, 401);
  }
  assert.equal(
    (await app.request('GET', '/api/session?role=display', {}, { cookie: `scorescan_display=${host}` })).statusCode,
    401
  );
  // Screens paired before displays had their own cookie stay connected.
  assert.equal(
    (await app.request('GET', '/api/session?role=display', {}, { cookie: `scorescan_session=${display}` })).statusCode,
    200
  );
});

test('one-time opaque tickets authenticate sockets without a forwarded cookie', async () => {
  const app = application({ production: true }),
    hostSecret = 'a long host password';
  await app.create({ roomName: 'Family Quiz', hostSecret });
  const login = await app.signIn('Family Quiz', hostSecret, 'host');
  assert.match(login.body.socketTicket, /^[A-Za-z0-9_-]{43}$/);
  const host = await app.authenticate({ role: 'host', socketTicket: login.body.socketTicket }, '');
  assert.equal(host.socket.authed, true);
  await assert.rejects(
    app.authenticate({ role: 'host', socketTicket: login.body.socketTicket }, ''),
    /session_expired/
  );
  const displayLogin = await app.signIn('Family Quiz', hostSecret, 'display');
  const restored = await app.request(
    'GET',
    '/api/session?role=display',
    {},
    { cookie: displayLogin.headers['set-cookie'] }
  );
  const display = await app.authenticate({ role: 'display', socketTicket: restored.body.socketTicket }, '');
  assert.equal(display.socket.authed, true);
  await assert.rejects(
    app.authenticate({ role: 'host', socketTicket: restored.body.socketTicket }, ''),
    /session_expired/
  );
  const tampered = login.body.socketTicket.slice(0, -1) + (login.body.socketTicket.endsWith('a') ? 'b' : 'a');
  await assert.rejects(app.authenticate({ role: 'host', socketTicket: tampered }, ''), /session_expired/);
  const expired = await app.request('GET', '/api/session?role=host', {}, { cookie: login.headers['set-cookie'] });
  for (const ticket of app.tickets.values()) ticket.expires_at = Date.now() - 1;
  await assert.rejects(
    app.authenticate({ role: 'host', socketTicket: expired.body.socketTicket }, ''),
    /session_expired/
  );
  const beforeLogout = await app.request('GET', '/api/session?role=host', {}, { cookie: login.headers['set-cookie'] });
  await app.request('DELETE', '/api/session', {}, { cookie: login.headers['set-cookie'] });
  await assert.rejects(
    app.authenticate({ role: 'host', socketTicket: beforeLogout.body.socketTicket }, ''),
    /session_expired/
  );
});

test('missing, forged and expired sessions cannot restore access', async () => {
  const app = application(),
    hostSecret = 'a long host password';
  await app.create({ roomName: 'Family Quiz', hostSecret });
  const login = await app.signIn('Family Quiz', hostSecret, 'host'),
    cookie = login.headers['set-cookie'];
  for (const invalid of ['', `scorescan_session=${'a'.repeat(43)}`]) {
    assert.equal((await app.request('GET', '/api/session?role=host', {}, { cookie: invalid })).statusCode, 401);
    await assert.rejects(app.authenticate({ role: 'host' }), /session_expired/);
  }
  for (const session of app.sessions.values()) session.expires_at = Date.now() - 1;
  assert.equal((await app.request('GET', '/api/session?role=display', {}, { cookie })).statusCode, 401);
  await assert.rejects(app.authenticate({ role: 'display' }), /session_expired/);
});

test('session login rejects wrong passwords and cross-origin login or logout', async () => {
  const app = application();
  await app.create({ roomName: 'Family Quiz', hostSecret: 'a long host password' });
  const body = { roomName: 'Family Quiz', secret: 'wrong password xx' };
  assert.equal((await app.request('POST', '/api/session?role=host', body)).statusCode, 401);
  for (const method of ['POST', 'DELETE']) {
    assert.equal(
      (await app.request(method, '/api/session?role=host', body, { origin: 'https://evil.example' })).statusCode,
      403
    );
  }
  assert.equal(app.sessions.size, 0);
});

test('database login limits throttle brute force attempts independently of socket limits', async () => {
  const app = application({ trustProxyHops: 1 }),
    hostSecret = 'a long host password';
  await app.create({ roomName: 'Family Quiz', hostSecret });
  const attacker = { 'x-forwarded-for': '198.51.100.1' };
  for (let i = 0; i < 8; i++)
    assert.equal(
      (
        await app.request(
          'POST',
          '/api/session?role=host',
          { roomName: 'Family Quiz', secret: 'incorrect password' },
          attacker
        )
      ).statusCode,
      401
    );
  assert.equal(
    (
      await app.request(
        'POST',
        '/api/session?role=host',
        { roomName: 'Family Quiz', secret: 'incorrect password' },
        attacker
      )
    ).statusCode,
    429
  );
  assert.ok([...app.attempts.values()].some(entry => entry.attempts >= 8));
  assert.equal(
    (await app.signIn('Family Quiz', hostSecret, 'host')).statusCode,
    200,
    'a different client must not be locked out of the room'
  );
});

test('distributed login failures delay the room instead of locking it out', async () => {
  const app = application(),
    h = app.context.hmac,
    roomKey = h('login-room:family quiz');
  let result;
  for (let i = 0; i < 40; i++)
    result = await app.context.loginThrottle(app.client, [h('login-pair:198.51.100.' + i + ':family quiz'), roomKey]);
  assert.equal(result.blocked, false, 'room-wide failures must not hard-lock the room');
  assert.equal(result.delayMs, 8000, 'progressive delay caps at 8 seconds');
  const pairKey = h('login-pair:192.0.2.1:family quiz');
  let pair;
  for (let i = 0; i < 9; i++) pair = await app.context.loginThrottle(app.client, [pairKey, h('login-room:other room')]);
  assert.equal(pair.blocked, true, 'a single abusive client is still hard-blocked');
  assert.equal(pair.delayMs, 0);
});

test('password rotation revokes every room session and issues a fresh host session', async () => {
  const app = application(),
    oldPassword = 'a long host password',
    newPassword = 'violet orchard rain 47!';
  await app.create({ roomName: 'Family Quiz', hostSecret: oldPassword });
  const host = await app.signIn('Family Quiz', oldPassword, 'host'),
    display = await app.signIn('Family Quiz', oldPassword, 'display');
  const changed = await app.rotatePassword('Family Quiz', oldPassword, newPassword, host.headers['set-cookie']);
  assert.equal(changed.statusCode, 200);
  assert.match(changed.headers['set-cookie'], /scorescan_session=/);
  assert.equal(
    (await app.request('GET', '/api/session?role=host', {}, { cookie: host.headers['set-cookie'] })).statusCode,
    401
  );
  assert.equal(
    (await app.request('GET', '/api/session?role=display', {}, { cookie: display.headers['set-cookie'] })).statusCode,
    401
  );
  assert.equal((await app.signIn('Family Quiz', oldPassword, 'host')).statusCode, 401);
  assert.equal((await app.signIn('Family Quiz', newPassword, 'host')).statusCode, 200);
});

test('all-sessions logout revokes host and display sessions for the room', async () => {
  const app = application(),
    hostSecret = 'a long host password';
  await app.create({ roomName: 'Family Quiz', hostSecret });
  const host = await app.signIn('Family Quiz', hostSecret, 'host'),
    display = await app.signIn('Family Quiz', hostSecret, 'display');
  const revoked = await app.revokeAll(host.headers['set-cookie']);
  assert.equal(revoked.statusCode, 200);
  assert.equal(
    (await app.request('GET', '/api/session?role=host', {}, { cookie: host.headers['set-cookie'] })).statusCode,
    401
  );
  assert.equal(
    (await app.request('GET', '/api/session?role=display', {}, { cookie: display.headers['set-cookie'] })).statusCode,
    401
  );
});

test('only the configured trusted proxy hops determine the client address', () => {
  const app = application({ trustProxyHops: 1 });
  assert.equal(app.clientIp({ 'x-forwarded-for': '198.51.100.9, 203.0.113.12' }, '127.0.0.1'), '203.0.113.12');
  assert.equal(app.clientIp({}, '127.0.0.1'), '127.0.0.1');
  assert.equal(
    application({ trustProxyHops: 0 }).clientIp({ 'x-forwarded-for': '198.51.100.9' }, '127.0.0.1'),
    '127.0.0.1'
  );
});

test('room creation is origin-protected and rate-limited per effective client', async () => {
  const app = application({ trustProxyHops: 1 }),
    secret = 'a long host password';
  const denied = await app.request(
    'POST',
    '/api/rooms',
    { roomName: 'Blocked', hostSecret: secret },
    { origin: 'https://evil.example' }
  );
  assert.equal(denied.statusCode, 403);
  for (let i = 0; i < 5; i++) {
    const response = await app.request(
      'POST',
      '/api/rooms',
      { roomName: `Allowed ${i}`, hostSecret: secret },
      { 'x-forwarded-for': `198.51.100.${i}, 203.0.113.12` }
    );
    assert.equal(response.statusCode, 201);
  }
  const throttled = await app.request(
    'POST',
    '/api/rooms',
    { roomName: 'Throttled', hostSecret: secret },
    { 'x-forwarded-for': '192.0.2.1, 203.0.113.12' }
  );
  assert.equal(throttled.statusCode, 429);
});

test('no database connection is held while a password is hashed', async () => {
  const app = application({ countConnections: true }),
    sec = app.context.sec,
    openDuringHash = [];
  const originalPassOk = sec.passOk,
    originalPassHash = sec.passHash;
  sec.passOk = async (...args) => {
    openDuringHash.push(app.poolState.open);
    return originalPassOk(...args);
  };
  sec.passHash = async (...args) => {
    openDuringHash.push(app.poolState.open);
    return originalPassHash(...args);
  };
  await app.create({ roomName: 'Family Quiz', hostSecret: 'a long host password' });
  const login = await app.signIn('Family Quiz', 'a long host password', 'host');
  assert.equal(login.statusCode, 200);
  // an unknown room still hashes against the dummy hash
  assert.equal((await app.signIn('Unknown Room', 'a long host password', 'host')).statusCode, 401);
  const changed = await app.rotatePassword(
    'Family Quiz',
    'a long host password',
    'violet orchard rain 47!',
    login.headers['set-cookie']
  );
  assert.equal(changed.statusCode, 200);
  assert.equal(
    openDuringHash.length,
    5,
    'room creation, login, dummy login, rotation verify and rotation hash all ran'
  );
  assert.deepEqual(openDuringHash, [0, 0, 0, 0, 0], 'hashing must run with zero open database connections');
});

test('a password rotated during a login keeps the old password rejected', async () => {
  const app = application(),
    oldPassword = 'a long host password',
    newPassword = 'violet orchard rain 47!';
  await app.create({ roomName: 'Family Quiz', hostSecret: oldPassword });
  const sec = app.context.sec,
    originalPassOk = sec.passOk;
  let rotated = false;
  sec.passOk = async (secret, hash) => {
    if (!rotated) {
      rotated = true;
      // a concurrent password rotation lands while the login hash runs
      app.rooms.get('family quiz').host_secret_hash = await sec.passHash(newPassword, 'Family Quiz');
    }
    return originalPassOk(secret, hash);
  };
  const login = await app.signIn('Family Quiz', oldPassword, 'host');
  assert.equal(login.statusCode, 401);
  assert.equal(login.body.error, 'denied');
  assert.equal(app.sessions.size, 0, 'no session is created for the superseded password');
  assert.equal((await app.signIn('Family Quiz', newPassword, 'host')).statusCode, 200);
});

test('a password rotated during a rotation is not overwritten by stale credentials', async () => {
  const app = application(),
    oldPassword = 'a long host password',
    newPassword = 'violet orchard rain 47!',
    otherPassword = 'another strong password 99!';
  await app.create({ roomName: 'Family Quiz', hostSecret: oldPassword });
  const login = await app.signIn('Family Quiz', oldPassword, 'host');
  assert.equal(login.statusCode, 200);
  const sec = app.context.sec,
    originalPassOk = sec.passOk;
  let rotated = false;
  sec.passOk = async (secret, hash) => {
    if (!rotated) {
      rotated = true;
      // a concurrent password rotation lands while this rotation verifies
      app.rooms.get('family quiz').host_secret_hash = await sec.passHash(otherPassword, 'Family Quiz');
    }
    return originalPassOk(secret, hash);
  };
  const changed = await app.rotatePassword('Family Quiz', oldPassword, newPassword, login.headers['set-cookie']);
  assert.equal(changed.statusCode, 401);
  assert.equal(changed.body.error, 'denied');
  // the concurrent rotation wins; the stale rotation must not overwrite it
  assert.equal((await app.signIn('Family Quiz', otherPassword, 'host')).statusCode, 200);
  assert.equal((await app.signIn('Family Quiz', newPassword, 'host')).statusCode, 401);
});
