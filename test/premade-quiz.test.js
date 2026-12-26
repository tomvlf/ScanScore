'use strict';

/* Premade quiz: the content shipped in premade/ is validated when loaded and
   seeded into every new room at creation. A missing or damaged premade quiz
   never blocks room creation (the seed runs in a savepoint). */

const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path'),
  { EventEmitter } = require('node:events');
const { application: buildApp } = require('./helper-app.js');
const { loadPremadeQuiz } = require('../lib/core/premade.js');

const ROOT = path.join(__dirname, '..');
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);

function withPremade(files, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scanscore-premade-'));
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(dir, 'premade', name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const manifest = questions =>
  JSON.stringify({ title: 'Testquiz', languagePrimary: 'Nederlands', languageSecondary: 'English', questions });

test('the shipped premade quiz loads with validated questions and images', () => {
  const quiz = loadPremadeQuiz(ROOT);
  assert.ok(quiz, 'the premade quiz shipped in premade/ must load');
  assert.equal(quiz.title, 'Trivia Time');
  assert.ok(quiz.questions.length >= 60, 'a full trivia deck, not a stub');
  assert.match(quiz.questions[0].prompt, /Koala/);
  for (const q of quiz.questions) {
    assert.ok(q.prompt.length >= 1 && q.prompt.length <= 500, 'prompt within the column limit');
    assert.match(q.prompt, /\n\n1\. /, 'the answer options are listed in the prompt');
    assert.ok(Number.isInteger(q.points) && q.points > 0);
    assert.ok(q.answer && q.answer.length <= 500, 'every shipped question has its answer');
    assert.ok(q.image && q.image.mime === 'image/jpeg' && q.image.data.length > 100, 'every question has its picture');
  }
});

test('the premade loader accepts a minimal valid manifest', () => {
  withPremade(
    {
      'quiz.json': manifest([
        { prompt: 'Vraag?\n\n1. a\n2. b', answer: 'b', points: 25, layout: 'split', image: 'images/a.jpg' }
      ]),
      'images/a.jpg': JPEG
    },
    dir => {
      const quiz = loadPremadeQuiz(dir);
      assert.equal(quiz.title, 'Testquiz');
      assert.equal(quiz.questions.length, 1);
      assert.equal(quiz.questions[0].answer, 'b');
      assert.equal(quiz.questions[0].points, 25);
      assert.equal(quiz.questions[0].layout, 'split');
      assert.equal(quiz.questions[0].image.mime, 'image/jpeg');
      assert.ok(quiz.questions[0].image.data.equals(JPEG));
    }
  );
});

test('the premade loader rejects damaged manifests and contained paths', () => {
  const good = [{ prompt: 'Vraag?', points: 10, image: 'images/a.jpg' }];
  const rejected = [
    { 'quiz.json': '{nope' },
    { 'quiz.json': manifest([{ prompt: 'x'.repeat(501) }]) },
    { 'quiz.json': manifest([{ prompt: 'ok', image: '../outside.jpg' }]), 'outside.jpg': JPEG },
    { 'quiz.json': manifest([{ prompt: 'ok', image: 'images/a.jpg' }]), 'images/a.jpg': Buffer.alloc(64, 7) },
    { 'quiz.json': manifest([{ prompt: 'ok', answer: 42 }]) },
    { 'quiz.json': manifest([]) }
  ];
  for (const files of rejected) {
    withPremade(files, dir => assert.equal(loadPremadeQuiz(dir), null, JSON.stringify(Object.keys(files))));
  }
  withPremade({ 'quiz.json': manifest(good), 'images/a.jpg': JPEG }, dir =>
    assert.ok(loadPremadeQuiz(dir), 'the baseline manifest loads')
  );
});

/* Room creation with a fake pool that records the seeded rows. */
function seedingApp({ failOnQuizInsert = false } = {}) {
  const inserted = { quizzes: [], images: [], questions: [], audits: [] };
  let imageSeq = 0;
  const client = {
    async query(sql, values = []) {
      if (sql.startsWith('INSERT INTO login_attempts'))
        return { rows: values[0].map(value => ({ key_hash: value, attempts: 1 })), rowCount: values[0].length };
      if (sql.startsWith('INSERT INTO rooms'))
        return { rows: [{ id: 'room-1', slug: values[0], title: values[1] }], rowCount: 1 };
      if (sql.startsWith('INSERT INTO quizzes')) {
        if (failOnQuizInsert) throw Object.assign(Error('boom'), { code: '22023' });
        inserted.quizzes.push(values);
        return { rows: [{ id: 'quiz-1' }], rowCount: 1 };
      }
      if (sql.startsWith('INSERT INTO quiz_images')) {
        inserted.images.push(values);
        return { rows: [{ id: 'img-' + ++imageSeq }], rowCount: 1 };
      }
      if (sql.startsWith('INSERT INTO quiz_questions')) {
        inserted.questions.push(values);
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('INSERT INTO audit_events')) {
        inserted.audits.push(values);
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
  const built = buildApp({ Pool, WebSocketServer });
  return { ...built, inserted };
}

function createRoom(app) {
  const req = new EventEmitter();
  Object.assign(req, {
    method: 'POST',
    url: '/api/rooms',
    headers: { origin: 'http://localhost:8080' },
    socket: { remoteAddress: 'test-client' }
  });
  const res = {
    statusCode: 200,
    headers: {},
    setHeader() {},
    writeHead(status) {
      this.statusCode = status;
    },
    end(body = '') {
      this.body = body ? JSON.parse(body) : null;
    }
  };
  const done = app.handle(req, res);
  req.emit('data', Buffer.from(JSON.stringify({ roomName: 'Family Quiz', hostSecret: 'a long host password' })));
  req.emit('end');
  return done.then(() => res);
}

test('every new room is seeded with the premade quiz', async () => {
  const app = seedingApp();
  const res = await createRoom(app);
  assert.equal(res.statusCode, 201);
  assert.equal(app.inserted.quizzes.length, 1);
  assert.equal(app.inserted.quizzes[0][1], 'Trivia Time');
  const quiz = loadPremadeQuiz(ROOT);
  assert.equal(app.inserted.images.length, quiz.questions.length);
  assert.equal(app.inserted.questions.length, quiz.questions.length);
  assert.deepEqual(
    app.inserted.questions.map(q => q[1]),
    quiz.questions.map((_, i) => i + 1),
    ' ordinals follow the manifest order'
  );
  assert.equal(app.inserted.questions[0][2], quiz.questions[0].prompt);
  assert.equal(app.inserted.questions[0][3], quiz.questions[0].answer);
  assert.ok(
    app.inserted.questions.every(q => typeof q[6] === 'string' && q[6].startsWith('img-')),
    'images remapped'
  );
  assert.ok(
    app.inserted.audits.some(a => a[3] === 'premade_quiz_seeded'),
    'the seed is audited'
  );
});

test('a failing premade seed never blocks room creation', async () => {
  const app = seedingApp({ failOnQuizInsert: true });
  const res = await createRoom(app);
  assert.equal(res.statusCode, 201, 'the room is still created');
  assert.equal(app.inserted.quizzes.length, 0);
  assert.equal(app.inserted.questions.length, 0);
  assert.ok(app.inserted.audits.some(a => a[3] === 'room_created'));
});

test('room creation seeds the premade quiz when built without a rootDir dep (as server.js does)', async () => {
  // server.js calls createApp() with no deps; the resolved rootDir must still
  // reach the features so premade/ is found next to lib/.
  const { createApp } = require('../lib/app.js');
  const { baseEnv } = require('./helper-app.js');
  const inserted = { quizzes: [], questions: [] };
  let imageSeq = 0;
  const client = {
    async query(sql, values = []) {
      if (sql.startsWith('INSERT INTO login_attempts'))
        return { rows: values[0].map(value => ({ key_hash: value, attempts: 1 })), rowCount: values[0].length };
      if (sql.startsWith('INSERT INTO rooms')) return { rows: [{ id: 'room-1', slug: values[0] }], rowCount: 1 };
      if (sql.startsWith('INSERT INTO quizzes')) {
        inserted.quizzes.push(values);
        return { rows: [{ id: 'quiz-1' }], rowCount: 1 };
      }
      if (sql.startsWith('INSERT INTO quiz_images')) return { rows: [{ id: 'img-' + ++imageSeq }], rowCount: 1 };
      if (sql.startsWith('INSERT INTO quiz_questions')) {
        inserted.questions.push(values);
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
  let handle;
  const app = createApp({
    env: baseEnv(),
    Pool,
    WebSocketServer,
    createServer(listener) {
      handle = listener;
      const server = new EventEmitter();
      server.listen = () => {};
      return server;
    },
    stdout: { write() {} },
    setInterval: () => ({ unref() {} })
  });
  const req = new EventEmitter();
  Object.assign(req, {
    method: 'POST',
    url: '/api/rooms',
    headers: { origin: 'http://localhost:8080' },
    socket: { remoteAddress: 'test-client' }
  });
  const res = {
    statusCode: 200,
    headers: {},
    setHeader() {},
    writeHead(status) {
      this.statusCode = status;
    },
    end(body = '') {
      this.body = body ? JSON.parse(body) : null;
    }
  };
  const done = handle(req, res);
  req.emit('data', Buffer.from(JSON.stringify({ roomName: 'Family Quiz', hostSecret: 'a long host password' })));
  req.emit('end');
  await done;
  assert.equal(res.statusCode, 201);
  assert.equal(inserted.quizzes.length, 1, 'the premade quiz is seeded without an explicit rootDir');
  assert.ok(inserted.questions.length >= 60);
});
