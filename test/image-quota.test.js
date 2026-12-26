'use strict';

/* Storage limit (P3-2): every room has an image quota (originals plus
   thumbnails). Uploads, thumbnails and imports over the limit get
   413 {"error":"quota_exceeded"} and store nothing. The room row is locked
   (FOR UPDATE) inside the transaction so parallel uploads cannot both pass
   the limit. */

const test = require('node:test'),
  assert = require('node:assert/strict'),
  { EventEmitter } = require('node:events');
const { application: buildApp } = require('./helper-app.js');
const { buildQuizExport } = require('../lib/features/quizzes/quizTransfer.js');

const MB = 1024 * 1024,
  ROOM = { id: 'room-id', slug: 'room-slug', title: 'Testruimte', session_id: 'session-id' },
  COOKIE = 'scorescan_session=' + 'a'.repeat(43);

let imageSeq = 0;
const nextImageId = () => `00000000-0000-4000-8000-${String(++imageSeq).padStart(12, '0')}`;

function png(size) {
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(size - 8, 7)]);
}

function application({ quotaMb = '1', seedImages = [] } = {}) {
  const db = {
    images: seedImages.map(image => ({ ...image })),
    quizzes: [],
    questions: []
  };
  /* Models the database row lock: FOR UPDATE on the room row excludes other
     transactions until COMMIT/ROLLBACK. */
  const mutex = {
    locked: false,
    waiters: [],
    async acquire() {
      if (this.locked) await new Promise(resolve => this.waiters.push(resolve));
      this.locked = true;
    },
    release() {
      this.locked = false;
      const next = this.waiters.shift();
      if (next) next();
    }
  };
  const usage = () => db.images.reduce((sum, image) => sum + image.bytes + (image.thumb_bytes || 0), 0);
  class Pool {
    on() {}
    async connect() {
      const client = {
        locked: false,
        async query(sql, values = []) {
          if (sql === 'BEGIN') return { rows: [], rowCount: 0 };
          if (sql === 'COMMIT' || sql === 'ROLLBACK') {
            if (client.locked) {
              mutex.release();
              client.locked = false;
            }
            return { rows: [], rowCount: 0 };
          }
          if (sql.includes('FROM host_sessions s JOIN rooms')) return { rows: [ROOM], rowCount: 1 };
          if (sql.includes('FOR UPDATE')) {
            await mutex.acquire();
            client.locked = true;
            return { rows: [{ id: ROOM.id }], rowCount: 1 };
          }
          if (sql.startsWith('SELECT COALESCE(SUM(bytes)')) {
            // Yield to the event loop so concurrent transactions interleave
            // here exactly like they would around real database round-trips.
            await new Promise(resolve => setImmediate(resolve));
            return { rows: [{ total: String(usage()) }], rowCount: 1 };
          }
          if (sql.startsWith('SELECT thumb_bytes FROM quiz_images')) {
            const image = db.images.find(i => i.id === values[0] && i.room_id === values[1]);
            return { rows: image ? [{ thumb_bytes: image.thumb_bytes }] : [], rowCount: image ? 1 : 0 };
          }
          if (sql.startsWith('INSERT INTO quiz_images')) {
            const id = nextImageId();
            db.images.push({ id, room_id: values[0], mime: values[1], bytes: values[2], thumb_bytes: null });
            return { rows: [{ id }], rowCount: 1 };
          }
          if (sql.startsWith('UPDATE quiz_images SET thumb_mime')) {
            const image = db.images.find(i => i.id === values[3] && i.room_id === values[4]);
            if (!image) return { rows: [], rowCount: 0 };
            image.thumb_mime = values[0];
            image.thumb_bytes = values[1];
            return { rows: [{ id: image.id }], rowCount: 1 };
          }
          if (sql.startsWith('SELECT lower(btrim(title))'))
            return { rows: db.quizzes.map(q => ({ t: q.title.toLowerCase() })), rowCount: db.quizzes.length };
          if (sql.startsWith('INSERT INTO quizzes')) {
            const id = 'quiz-' + (db.quizzes.length + 1);
            db.quizzes.push({ id, title: values[1] });
            return { rows: [{ id }], rowCount: 1 };
          }
          if (sql.startsWith('INSERT INTO quiz_questions')) {
            db.questions.push(values);
            return { rows: [], rowCount: 1 };
          }
          if (sql.startsWith('UPDATE rooms')) return { rows: [], rowCount: 1 };
          if (sql.startsWith('INSERT INTO audit_events')) return { rows: [], rowCount: 1 };
          return { rows: [], rowCount: 0 };
        },
        release() {}
      };
      return client;
    }
  }
  class WebSocketServer extends EventEmitter {
    constructor() {
      super();
      this.clients = new Set();
    }
  }
  const built = buildApp({ env: { ROOM_IMAGE_QUOTA_MB: quotaMb }, Pool, WebSocketServer });
  return { ...built, db, usage };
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

function rawRequest(app, { method = 'POST', url, headers = {}, buffer }) {
  const req = new EventEmitter();
  Object.assign(req, {
    method,
    url,
    headers: { origin: 'http://localhost:8080', cookie: COOKIE, ...headers },
    socket: { remoteAddress: 'test-client' }
  });
  const res = mockResponse();
  const done = app.handle(req, res);
  return { req, res, done };
}

async function uploadImage(app, buffer, url = '/api/images') {
  const { req, res, done } = rawRequest(app, { url, headers: { 'content-type': 'image/png' } });
  await new Promise(resolve => setTimeout(resolve, 20));
  req.emit('data', buffer);
  req.emit('end');
  await done;
  return res;
}

async function importDoc(app, doc) {
  const { req, res, done } = rawRequest(app, {
    url: '/api/quizzes/import',
    headers: { 'content-type': 'application/json' }
  });
  await new Promise(resolve => setTimeout(resolve, 20));
  req.emit('data', Buffer.from(JSON.stringify(doc)));
  req.emit('end');
  await done;
  return res;
}

function importableDoc(imageBytes) {
  return buildQuizExport([
    {
      title: 'Geografie',
      questions: [{ ordinal: 1, prompt: 'Hoofdstad van Frankrijk?', points: 10, imageId: 'img-x' }],
      images: [{ id: 'img-x', mime: 'image/png', data: png(imageBytes) }]
    }
  ]);
}

test('an upload exactly at the quota passes and one byte over is refused with 413', async () => {
  const atLimit = application({ quotaMb: '1' });
  const exact = await uploadImage(atLimit, png(MB));
  assert.equal(exact.statusCode, 201);
  assert.equal(atLimit.db.images.length, 1);

  const over = application({ quotaMb: '1' });
  const tooBig = await uploadImage(over, png(MB + 1));
  assert.equal(tooBig.statusCode, 413);
  assert.deepEqual(JSON.parse(tooBig.body), { error: 'quota_exceeded' });
  assert.equal(over.db.images.length, 0, 'nothing is stored over the limit');
});

test('two parallel uploads cannot both pass the quota', async () => {
  const app = application({ quotaMb: '1' });
  const [a, b] = await Promise.all([uploadImage(app, png(600 * 1024)), uploadImage(app, png(600 * 1024))]);
  assert.deepEqual(
    [a.statusCode, b.statusCode].sort((x, y) => x - y),
    [201, 413],
    'exactly one of the two parallel uploads is stored'
  );
  assert.equal(app.db.images.length, 1);
  const refused = a.statusCode === 413 ? a : b;
  assert.deepEqual(JSON.parse(refused.body), { error: 'quota_exceeded' });
});

test('a thumbnail over the quota is refused and nothing is stored', async () => {
  const app = application({ quotaMb: '1' });
  const uploaded = await uploadImage(app, png(MB));
  assert.equal(uploaded.statusCode, 201, 'the original exactly at the limit passes');
  const id = JSON.parse(uploaded.body).id;
  const thumb = await uploadImage(app, png(100), `/api/images/${id}/thumbnail`);
  assert.equal(thumb.statusCode, 413);
  assert.deepEqual(JSON.parse(thumb.body), { error: 'quota_exceeded' });
  assert.equal(app.db.images[0].thumb_bytes, null, 'no thumbnail is stored over the limit');
});

test('a thumbnail within the quota is stored', async () => {
  const app = application({ quotaMb: '1' });
  const uploaded = await uploadImage(app, png(1024));
  const id = JSON.parse(uploaded.body).id;
  const thumb = await uploadImage(app, png(100), `/api/images/${id}/thumbnail`);
  assert.equal(thumb.statusCode, 200);
  assert.equal(app.db.images[0].thumb_bytes, 100);
});

test('an import over the quota stores nothing (all or nothing)', async () => {
  const app = application({
    quotaMb: '1',
    seedImages: [{ id: nextImageId(), room_id: ROOM.id, mime: 'image/png', bytes: 600 * 1024, thumb_bytes: null }]
  });
  const res = await importDoc(app, importableDoc(600 * 1024));
  assert.equal(res.statusCode, 413);
  assert.deepEqual(JSON.parse(res.body), { error: 'quota_exceeded' });
  assert.equal(app.db.images.length, 1, 'only the seeded image remains');
  assert.equal(app.db.quizzes.length, 0, 'no quiz is stored');
  assert.equal(app.db.questions.length, 0, 'no question is stored');
});

test('an import within the quota succeeds', async () => {
  const app = application({ quotaMb: '1' });
  const res = await importDoc(app, importableDoc(1024));
  assert.equal(res.statusCode, 201);
  assert.equal(app.db.images.length, 1);
  assert.equal(app.db.quizzes.length, 1);
  assert.equal(app.db.questions.length, 1);
});
