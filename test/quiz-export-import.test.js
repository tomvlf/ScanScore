'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  { EventEmitter } = require('node:events');
const { application: buildApp } = require('./helper-app.js');
const { buildQuizExport } = require('../lib/features/quizzes/quizTransfer.js');
const { MAX_IMPORT_BYTES } = require('../lib/core/constants.js');

const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d', 'hex'), Buffer.alloc(64, 7)]);

function seedDb() {
  return {
    quizzes: [
      {
        id: 'q1',
        title: 'Filmavond',
        language_primary: 'Nederlands',
        language_secondary: 'English',
        updated_at: '2026-01-01T00:00:00Z'
      }
    ],
    questions: [
      {
        quiz_id: 'q1',
        ordinal: 1,
        prompt: 'Eerste vraag?',
        prompt_alt: 'First question?',
        answer: 'Oppenheimer',
        answer_alt: 'Oppenheimer',
        points: 25,
        layout: 'split',
        image_id: 'im1',
        round_title: 'Film',
        round_title_alt: 'Movies',
        round_image_id: 'im2'
      },
      {
        quiz_id: 'q1',
        ordinal: 2,
        prompt: 'Tweede vraag?',
        prompt_alt: null,
        answer: null,
        answer_alt: null,
        points: 75,
        layout: 'stacked',
        image_id: null
      }
    ],
    images: [
      { id: 'im1', mime: 'image/png', bytes: PNG.length, data: PNG },
      { id: 'im2', mime: 'image/png', bytes: PNG.length, data: PNG }
    ]
  };
}

function application(seed = seedDb(), { failOnQuizInsert = false } = {}) {
  const db = seed,
    roomUpdates = [],
    audits = [],
    txLog = [];
  let quizSeq = 0,
    imgSeq = 0;
  let snapshot = null;
  const client = {
    async query(sql, values = []) {
      if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql)) {
        txLog.push(sql);
        if (sql === 'BEGIN') snapshot = JSON.parse(JSON.stringify(db));
        else if (sql === 'ROLLBACK' && snapshot) {
          db.quizzes = snapshot.quizzes;
          db.questions = snapshot.questions;
          db.images = snapshot.images.map(i => ({ ...i, data: Buffer.from(i.data.data) }));
        } else snapshot = null;
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes('FROM host_sessions s JOIN rooms'))
        return {
          rows: [{ id: 'room-id', slug: 'room-slug', title: 'Testruimte', session_id: 'session-id' }],
          rowCount: 1
        };
      if (sql.startsWith('SELECT lower(btrim(title)) AS t FROM quizzes'))
        return { rows: db.quizzes.map(q => ({ t: q.title.toLowerCase() })), rowCount: db.quizzes.length };
      if (sql.includes('FROM quizzes WHERE room_id=$1 AND id=$2'))
        return { rows: db.quizzes.filter(q => q.id === values[1]), rowCount: 1 };
      if (sql.startsWith('SELECT id,title,language_primary,language_secondary,updated_at FROM quizzes'))
        return { rows: db.quizzes, rowCount: db.quizzes.length };
      if (
        sql.startsWith(
          'SELECT quiz_id,ordinal,prompt,prompt_alt,answer,answer_alt,points,layout,image_id,round_title,round_title_alt,round_image_id,time_limit FROM quiz_questions'
        )
      )
        return { rows: db.questions.filter(q => values[0].includes(q.quiz_id)), rowCount: 1 };
      if (sql.startsWith('SELECT id,mime,bytes,data FROM quiz_images'))
        return { rows: db.images.filter(i => values[1].includes(i.id)), rowCount: 1 };
      if (sql.startsWith('INSERT INTO quiz_images')) {
        const id = 'new-img-' + ++imgSeq;
        db.images.push({ id, mime: values[1], bytes: values[2], data: values[3] });
        return { rows: [{ id }], rowCount: 1 };
      }
      if (sql.startsWith('INSERT INTO quizzes')) {
        if (failOnQuizInsert) throw Object.assign(Error('duplicate key'), { code: '23505' });
        const id = 'new-quiz-' + ++quizSeq;
        db.quizzes.push({ id, title: values[1], language_primary: values[2], language_secondary: values[3] });
        return { rows: [{ id }], rowCount: 1 };
      }
      if (sql.startsWith('INSERT INTO quiz_questions')) {
        db.questions.push({
          quiz_id: values[0],
          ordinal: values[1],
          prompt: values[2],
          prompt_alt: values[3],
          answer: values[4],
          answer_alt: values[5],
          points: values[6],
          layout: values[7],
          image_id: values[8],
          round_title: values[9],
          round_title_alt: values[10],
          round_image_id: values[11],
          time_limit: values[12]
        });
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('UPDATE rooms')) {
        roomUpdates.push(values[0]);
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('INSERT INTO audit_events')) {
        audits.push(values);
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
    release() {}
  };
  class Pool {
    on() {}
    async connect() {
      return client;
    }
  }
  class WebSocketServer extends EventEmitter {
    constructor() {
      super();
      this.clients = new Set();
    }
  }
  const built = buildApp({ env: { ALLOWED_ORIGINS: 'https://quiz.example.test' }, Pool, WebSocketServer });
  return { context: built.context, handle: built.handle, db, roomUpdates, audits, txLog };
}

function makeRequest({ method = 'GET', url, origin = 'https://quiz.example.test' } = {}) {
  const req = new EventEmitter();
  Object.assign(req, {
    method,
    url,
    headers: {
      origin,
      cookie: 'scorescan_session=' + 'a'.repeat(43),
      'content-type': 'application/json'
    },
    socket: { remoteAddress: 'test-client' },
    resume() {}
  });
  const res = {
    statusCode: 0,
    headers: {},
    body: '',
    setHeader(k, v) {
      this.headers[k.toLowerCase()] = v;
    },
    writeHead(status) {
      this.statusCode = status;
    },
    end(body = '') {
      this.body = String(body);
    }
  };
  return { req, res };
}

async function call(handler, reqOpts, payload, quizId = null) {
  const { req, res } = makeRequest(reqOpts);
  const done = handler(req, res, 'request-id', quizId);
  await new Promise(resolve => setTimeout(resolve, 20));
  if (payload !== undefined) {
    const chunk =
      typeof payload === 'string' || Buffer.isBuffer(payload) ? payload : Buffer.from(JSON.stringify(payload));
    req.emit('data', chunk);
    req.emit('end');
  } else req.emit('end');
  await done;
  return res;
}

const exportAll = app => call(app.context.quizExport, { method: 'GET', url: '/api/quizzes/export' });
const exportOne = (app, id) =>
  call(app.context.quizExport, { method: 'GET', url: `/api/quizzes/${id}/export` }, undefined, id);
const importDoc = (app, doc, origin) =>
  call(app.context.quizImport, { method: 'POST', url: '/api/quizzes/import', origin }, doc);

function importableDoc() {
  return buildQuizExport([
    {
      title: 'Geografie',
      languagePrimary: 'Nederlands',
      languageSecondary: 'English',
      questions: [
        {
          ordinal: 1,
          prompt: 'Hoofdstad van Frankrijk?',
          promptAlt: 'Capital of France?',
          answer: 'Parijs',
          answerAlt: 'Paris',
          points: 10,
          layout: 'text',
          imageId: 'img-x'
        }
      ],
      images: [{ id: 'img-x', mime: 'image/png', data: PNG }]
    }
  ]);
}

test('export returns a versioned backup with embedded images and audits the read', async () => {
  const app = application();
  const res = await exportAll(app);
  assert.equal(res.statusCode, 200);
  assert.match(res.headers['content-disposition'], /^attachment; filename="scorescan-quizzen-\d{8}-\d{4}\.json"$/);
  const doc = JSON.parse(res.body);
  assert.equal(doc.format, 'scanscore-quiz-export');
  assert.equal(doc.version, 1);
  assert.equal(doc.quizzes.length, 1);
  assert.equal(doc.quizzes[0].title, 'Filmavond');
  assert.deepEqual(doc.quizzes[0].questions[0], {
    ordinal: 1,
    prompt: 'Eerste vraag?',
    promptAlt: 'First question?',
    answer: 'Oppenheimer',
    answerAlt: 'Oppenheimer',
    points: 25,
    layout: 'split',
    timeLimit: 60,
    roundTitle: 'Film',
    roundTitleAlt: 'Movies',
    roundImage: 'img-2',
    image: 'img-1'
  });
  assert.equal(doc.quizzes[0].questions[1].image, null);
  assert.equal(doc.quizzes[0].images.length, 2, 'the picture of the round is included');
  assert.ok(Buffer.from(doc.quizzes[0].images[0].data, 'base64').equals(PNG));
  assert.equal(app.audits.at(-1)[3], 'quiz_exported');
  assert.deepEqual(JSON.parse(app.audits.at(-1)[7]), { quizzes: 1, quizId: null });
});

test('export of a single quiz 404s for unknown ids', async () => {
  const app = application();
  const one = await exportOne(app, 'q1');
  assert.equal(one.statusCode, 200);
  assert.equal(JSON.parse(one.body).quizzes.length, 1);
  const missing = await exportOne(app, '99999999-9999-4999-8999-999999999999');
  assert.equal(missing.statusCode, 404);
  assert.equal(JSON.parse(missing.body).error, 'not_found');
});

test('import restores quizzes with remapped image ids in one transaction', async () => {
  const app = application();
  const res = await importDoc(app, importableDoc());
  assert.equal(res.statusCode, 201);
  const body = JSON.parse(res.body);
  assert.equal(body.imported, 1);
  assert.equal(body.skipped, 0);
  assert.equal(body.results[0].status, 'imported');
  assert.equal(body.results[0].questions, 1);
  const quiz = app.db.quizzes.at(-1);
  assert.equal(quiz.id, body.results[0].quizId);
  assert.equal(quiz.title, 'Geografie');
  const image = app.db.images.at(-1);
  assert.ok(image.data.equals(PNG));
  assert.equal(image.mime, 'image/png');
  const question = app.db.questions.at(-1);
  assert.equal(question.quiz_id, quiz.id);
  assert.equal(question.answer, 'Parijs');
  assert.equal(question.answer_alt, 'Paris');
  assert.equal(question.image_id, image.id, 'image key remapped to the new row id');
  assert.deepEqual(app.txLog, ['BEGIN', 'COMMIT']);
  assert.deepEqual(app.roomUpdates, ['room-id']);
  assert.equal(app.audits.at(-1)[3], 'quiz_imported');
  assert.deepEqual(JSON.parse(app.audits.at(-1)[7]), { imported: 1, skipped: 0, questions: 1 });
});

test('import renames duplicate titles by default and skips them on request', async () => {
  const app = application(); // already contains 'Filmavond'
  const renamed = await importDoc(app, {
    ...importableDoc(),
    quizzes: [{ ...importableDoc().quizzes[0], title: 'Filmavond' }]
  });
  assert.equal(renamed.statusCode, 201);
  assert.equal(JSON.parse(renamed.body).results[0].title, 'Filmavond (kopie 2)');
  const renamedAgain = await importDoc(app, {
    ...importableDoc(),
    quizzes: [{ ...importableDoc().quizzes[0], title: 'Filmavond' }]
  });
  assert.equal(JSON.parse(renamedAgain.body).results[0].title, 'Filmavond (kopie 3)');
  const skipped = await importDoc(app, {
    ...importableDoc(),
    onDuplicate: 'skip',
    quizzes: [{ ...importableDoc().quizzes[0], title: 'Filmavond' }]
  });
  assert.equal(skipped.statusCode, 201);
  const body = JSON.parse(skipped.body);
  assert.equal(body.imported, 0);
  assert.equal(body.skipped, 1);
  assert.equal(body.results[0].status, 'skipped');
  assert.equal(app.db.quizzes.filter(q => q.title === 'Filmavond').length, 1, 'no extra rows on skip');
});

test('import rejects wrong origin, invalid files, bad options and oversized bodies', async () => {
  const app = application();
  const denied = await importDoc(app, importableDoc(), 'https://evil.example.test');
  assert.equal(denied.statusCode, 403);
  assert.equal(JSON.parse(denied.body).error, 'origin_denied');
  const badFormat = await importDoc(app, { app: 'other', format: 'scanscore-quiz-export', version: 1, quizzes: [] });
  assert.equal(badFormat.statusCode, 400);
  assert.equal(JSON.parse(badFormat.body).error, 'invalid_export');
  const badOption = await importDoc(app, { ...importableDoc(), onDuplicate: 'fail' });
  assert.equal(badOption.statusCode, 400);
  assert.equal(JSON.parse(badOption.body).error, 'invalid_input');
  const notJson = await importDoc(app, '{nope');
  assert.equal(notJson.statusCode, 400);
  assert.equal(JSON.parse(notJson.body).error, 'invalid_export');
  const huge = await call(
    app.context.quizImport,
    { method: 'POST', url: '/api/quizzes/import' },
    Buffer.alloc(MAX_IMPORT_BYTES + 1, 65)
  );
  assert.equal(huge.statusCode, 413);
  assert.equal(JSON.parse(huge.body).error, 'file_too_large');
  assert.equal(app.db.quizzes.length, 1, 'nothing stored on rejected imports');
});

test('a failed import rolls back images, quizzes and questions', async () => {
  const app = application(seedDb(), { failOnQuizInsert: true });
  const res = await importDoc(app, importableDoc());
  assert.equal(res.statusCode, 409);
  assert.equal(JSON.parse(res.body).error, 'duplicate_quiz');
  assert.deepEqual(app.txLog, ['BEGIN', 'ROLLBACK']);
  assert.equal(app.db.quizzes.length, 1);
  assert.equal(app.db.questions.length, 2);
  assert.equal(app.db.images.length, 2);
});

test('handle() routes export and import requests to the quiz handlers', async () => {
  const app = application();
  const get = makeRequest({ method: 'GET', url: '/api/quizzes/export' });
  await app.handle(get.req, get.res);
  assert.equal(get.res.statusCode, 200);
  assert.equal(JSON.parse(get.res.body).format, 'scanscore-quiz-export');
  const single = makeRequest({ method: 'GET', url: '/api/quizzes/q1/export' });
  await app.handle(single.req, single.res);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(single.res.statusCode, 404, 'non-uuid id falls through to the static handler');
  const post = makeRequest({ method: 'POST', url: '/api/quizzes/import' });
  const done = app.handle(post.req, post.res);
  await new Promise(resolve => setTimeout(resolve, 20));
  post.req.emit('data', Buffer.from(JSON.stringify(importableDoc())));
  post.req.emit('end');
  await done;
  assert.equal(post.res.statusCode, 201);
});

test('export then import through the HTTP layer round-trips quiz content', async () => {
  const source = application();
  const exported = await exportAll(source);
  const target = application({ quizzes: [], questions: [], images: [] });
  const res = await call(target.context.quizImport, { method: 'POST', url: '/api/quizzes/import' }, exported.body);
  assert.equal(res.statusCode, 201);
  assert.equal(target.db.quizzes.length, 1);
  assert.equal(target.db.quizzes[0].title, 'Filmavond');
  assert.equal(target.db.questions.length, 2);
  assert.deepEqual(
    target.db.questions.map(q => [q.ordinal, q.prompt, q.prompt_alt, q.answer, q.answer_alt, q.points, q.layout]),
    [
      [1, 'Eerste vraag?', 'First question?', 'Oppenheimer', 'Oppenheimer', 25, 'split'],
      [2, 'Tweede vraag?', null, null, null, 75, 'stacked']
    ]
  );
  assert.ok(target.db.images[0].data.equals(PNG));
  assert.equal(target.db.questions[0].image_id, target.db.images[0].id);
  assert.equal(target.db.questions[1].image_id, null);
  assert.equal(target.db.questions[0].round_image_id, target.db.images[1].id, 'the picture of the round comes along');
  assert.equal(target.db.questions[1].round_image_id, null);
});
