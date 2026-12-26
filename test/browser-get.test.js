'use strict';

/* Browsers send no Origin header on same-origin GET requests, such as <img>
   and fetch(). These routes must work without one, while a foreign Origin is
   still refused. Mutating routes keep requiring an allowed Origin. */

const test = require('node:test'),
  assert = require('node:assert/strict');
const { startServer, ORIGIN } = require('./helper-server.js');

const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d', 'hex'), Buffer.alloc(64, 7)]);
const ROOM = '11111111-1111-4111-8111-111111111111',
  QUIZ = '22222222-2222-4222-8222-222222222222',
  IMAGE = '33333333-3333-4333-8333-333333333333',
  OTHER_ROOM_IMAGE = '44444444-4444-4444-8444-444444444444';
const cookie = 'scorescan_session=' + 'a'.repeat(43);

async function query(sql, values = []) {
  const rows = found => ({ rows: found, rowCount: found.length });
  if (sql.includes('FROM host_sessions s JOIN rooms')) return rows([{ id: ROOM, slug: 'room', session_id: 'session' }]);
  if (sql.includes('FROM quizzes WHERE room_id=$1'))
    return rows([{ id: QUIZ, title: 'Filmavond', language_primary: 'Nederlands', language_secondary: 'English' }]);
  if (sql.includes('FROM quiz_images WHERE id=$1 AND room_id=$2'))
    return rows(values[0] === IMAGE && values[1] === ROOM ? [{ mime: 'image/png', data: PNG }] : []);
  return rows([]);
}

const routes = {
  image: `/api/images/${IMAGE}`,
  thumbnail: `/api/images/${IMAGE}?thumb=1`,
  'export of all quizzes': '/api/quizzes/export',
  'export of one quiz': `/api/quizzes/${QUIZ}/export`
};

for (const [name, path] of Object.entries(routes))
  test(`${name}: works without Origin, refuses a foreign one and needs a session`, async t => {
    const { url } = await startServer(t, query);
    const status = async headers => (await fetch(url + path, { headers })).status;
    assert.equal(await status({ cookie }), 200, 'same-origin browser GET');
    assert.equal(await status({ cookie, origin: ORIGIN }), 200, 'allowed Origin');
    assert.equal(await status({ cookie, origin: 'https://evil.example' }), 403, 'foreign Origin');
    assert.equal(await status({ cookie, origin: 'null' }), 403, 'opaque Origin');
    assert.equal(await status({}), 401, 'no session');
  });

test('the image bytes arrive intact and images of other rooms stay hidden', async t => {
  const { url } = await startServer(t, query);
  const response = await fetch(url + routes.image, { headers: { cookie } });
  assert.equal(response.headers.get('content-type'), 'image/png');
  assert.ok(Buffer.from(await response.arrayBuffer()).equals(PNG));
  assert.equal((await fetch(`${url}/api/images/${OTHER_ROOM_IMAGE}`, { headers: { cookie } })).status, 404);
});

test('mutating routes still refuse a request without Origin', async t => {
  const { url } = await startServer(t, query);
  for (const [method, path] of [
    ['POST', '/api/rooms'],
    ['POST', '/api/session?role=host'],
    ['DELETE', '/api/session'],
    ['POST', '/api/session/password'],
    ['DELETE', '/api/session/all'],
    ['POST', '/api/images'],
    ['POST', `/api/images/${IMAGE}/thumbnail`],
    ['POST', '/api/quizzes'],
    ['POST', '/api/quizzes/import'],
    ['DELETE', `/api/quizzes/${QUIZ}`]
  ])
    assert.equal((await fetch(url + path, { method, headers: { cookie } })).status, 403, `${method} ${path}`);
});
