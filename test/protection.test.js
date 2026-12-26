'use strict';

/* Coverage for the declaration-driven protection (hardening plan P4-1):
   loops over every route declaration and every action declaration. Each route
   must refuse a wrong Origin, a missing Origin (when origin: 'required'), a
   missing session and a wrong role; each action must refuse a wrong role, and
   every action type must be refused before authentication. New routes and
   actions are covered automatically because the tables are the input. */

const test = require('node:test'),
  assert = require('node:assert/strict'),
  { EventEmitter } = require('node:events');
const { application } = require('./helper-app.js');
const { createRoutes } = require('../lib/http/routes.js');
const { validateRoutes } = require('../lib/http/router.js');
const { actions } = require('../lib/ws/actions.js');
const { validateActions } = require('../lib/ws/dispatcher.js');

const ROUTE_ID = '33333333-3333-4333-8333-333333333333';
const VALID_ORIGIN = 'http://localhost:8080'; // the default ALLOWED_ORIGINS
const FOREIGN_ORIGIN = 'https://evil.example.test';
const COOKIE = 'scorescan_session=' + 'a'.repeat(43);
const ROOM = { id: 'room-id', slug: 'room-slug', session_id: 'session-id' };

/* A Proxy stub: createRoutes only reads handler properties, so any name
   resolves to a function. A handler missing from the real api object still
   fails startup validation (typeof handler === 'function'). */
const apiStub = new Proxy({}, { get: () => () => {} });

function fillParams(path) {
  return path.replace(/:[A-Za-z][A-Za-z0-9]*(<[^>]*>)?/g, ROUTE_ID);
}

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

/* Fake pool whose session join answers per case: no sessions at all, or a
   display session (visible without a role, invisible to a 'host' lookup). */
function poolWithJoin(rows) {
  return class Pool {
    on() {}
    async connect() {
      return {
        async query(sql, values = []) {
          if (sql.includes('FROM host_sessions s JOIN rooms')) {
            const found = rows(values);
            return { rows: found, rowCount: found.length };
          }
          return { rows: [], rowCount: 0 };
        },
        release() {}
      };
    }
  };
}
const EmptyPool = poolWithJoin(() => []);
const DisplayPool = poolWithJoin(values => (values[1] == null ? [ROOM] : []));

async function drive(app, method, url, headers) {
  const req = new EventEmitter();
  Object.assign(req, { method, url, headers, socket: { remoteAddress: 'test-client' } });
  const res = mockResponse();
  await app.handle(req, res);
  return res;
}

test('every declared route refuses a wrong Origin, a missing Origin, a missing session and a wrong role', async t => {
  const routes = createRoutes(apiStub);
  for (const route of routes) {
    const label = `${route.method} ${route.path}`;
    if (route.method === '*') {
      await t.test(`${label} answers 405 for unsupported methods`, async () => {
        const { app } = application({ Pool: EmptyPool });
        const res = await drive(app, 'PUT', fillParams(route.path), { origin: VALID_ORIGIN });
        assert.equal(res.statusCode, 405, label);
        assert.equal(res.body, '{"error":"method_not_allowed"}', label);
      });
      continue;
    }
    const path = fillParams(route.path);
    await t.test(`${label}: a wrong Origin is refused`, async () => {
      const { app } = application({ Pool: EmptyPool });
      const res = await drive(app, route.method, path, { origin: FOREIGN_ORIGIN });
      assert.equal(res.statusCode, 403, label);
      assert.equal(res.body, '{"error":"origin_denied"}', label);
    });
    if (route.origin === 'required') {
      await t.test(`${label}: a missing Origin is refused`, async () => {
        const { app } = application({ Pool: EmptyPool });
        const res = await drive(app, route.method, path, {});
        assert.equal(res.statusCode, 403, label);
        assert.equal(res.body, '{"error":"origin_denied"}', label);
      });
    }
    if (route.session !== 'none') {
      await t.test(`${label}: a missing session is refused`, async () => {
        const { app } = application({ Pool: EmptyPool });
        const res = await drive(app, route.method, path, { origin: VALID_ORIGIN });
        assert.equal(res.statusCode, 401, label);
        assert.equal(res.body, '{"error":"session_expired"}', label);
      });
    }
    if (route.session === 'host') {
      await t.test(`${label}: a display session is refused`, async () => {
        const { app } = application({ Pool: DisplayPool });
        const res = await drive(app, route.method, path, { origin: VALID_ORIGIN, cookie: COOKIE });
        assert.equal(res.statusCode, 401, label);
        assert.equal(res.body, '{"error":"session_expired"}', label);
      });
    }
  }
});

test('every action refuses a wrong role; game.select is allowed for displays', async () => {
  const { context } = application({ Pool: EmptyPool });
  const displaySocket = () => ({
    role: 'display',
    room: { id: 'room-id', slug: 'room-slug' },
    session: 'session-id',
    req: { headers: {}, socket: { remoteAddress: 'test-client' } },
    readyState: 1,
    send() {}
  });
  for (const action of actions) {
    if (action.type === '*') continue;
    if (action.roles.includes('display')) {
      await assert.doesNotReject(
        () => context.act(displaySocket(), { type: action.type, gameId: null }),
        `${action.type} must be allowed for displays`
      );
    } else {
      await assert.rejects(() => context.act(displaySocket(), { type: action.type }), /forbidden/, action.type);
    }
  }
});

test('every action type is refused before authentication', async () => {
  const { wss } = application({ Pool: EmptyPool });
  for (const action of actions) {
    if (action.type === '*') continue;
    let closed = null;
    const socket = new EventEmitter();
    Object.assign(socket, {
      readyState: 1,
      send() {},
      close(code) {
        closed = code;
      }
    });
    wss.emit('connection', socket, { headers: {}, socket: { remoteAddress: 'test-client' } });
    socket.emit('message', Buffer.from(JSON.stringify({ type: action.type })));
    await socket.messageTask;
    socket.emit('close'); // clears the authentication timeout
    assert.equal(closed, 4403, `${action.type} must be refused before authentication`);
  }
});

test('startup validation refuses incomplete route declarations', () => {
  const buckets = { quiz: new Map() };
  const base = { method: 'POST', path: '/api/x', origin: 'required', session: 'host', handler() {} };
  assert.throws(() => validateRoutes([{ ...base, session: undefined }], buckets), /misses field "session"/);
  assert.throws(() => validateRoutes([{ ...base, origin: 'if-present' }], buckets), /origin: 'required'/);
  assert.throws(() => validateRoutes([{ ...base, origin: 'sometimes' }], buckets), /invalid origin policy/);
  assert.throws(() => validateRoutes([{ ...base, session: 'superuser' }], buckets), /invalid session policy/);
  assert.throws(() => validateRoutes([{ ...base, handler: null }], buckets), /handler must be a function/);
  assert.throws(() => validateRoutes([{ ...base, path: 'api/x' }], buckets), /invalid path/);
  assert.throws(
    () => validateRoutes([{ ...base, limit: { bucket: 'nope', max: 1, ms: 1 } }], buckets),
    /not registered/
  );
  assert.throws(
    () => validateRoutes([{ ...base, limit: { bucket: 'quiz', max: 0, ms: 1 } }], buckets),
    /positive integer/
  );
  assert.throws(() => validateRoutes([base, { ...base }], buckets), /duplicate/);
  // A read-only method may use origin: 'if-present'.
  validateRoutes([{ ...base, method: 'GET', origin: 'if-present' }], buckets);
});

test('startup validation refuses incomplete action declarations', () => {
  const base = { type: 'x', roles: ['host'], scope: 'room', run() {} };
  assert.throws(() => validateActions([{ ...base, run: undefined }]), /misses field "run"/);
  assert.throws(() => validateActions([{ ...base, roles: [] }]), /roles/);
  assert.throws(() => validateActions([{ ...base, roles: ['admin'] }]), /roles/);
  assert.throws(() => validateActions([{ ...base, scope: 'galaxy' }]), /invalid scope/);
  assert.throws(() => validateActions([base, { ...base }]), /duplicate/);
  assert.throws(
    () =>
      validateActions([
        { ...base, type: '*' },
        { ...base, type: '*' }
      ]),
    /fallback/
  );
  validateActions([base]);
});

test('the shipped route and action tables pass startup validation', () => {
  const { context } = application({ Pool: EmptyPool });
  assert.doesNotThrow(() => validateRoutes(createRoutes(apiStub), context.sec.buckets));
  assert.doesNotThrow(() => validateActions(actions));
});
