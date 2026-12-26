'use strict';

/* Premade quiz: the content shipped in premade/ is validated when loaded and
   delivered to every room exactly once: new rooms at creation, older rooms at
   their next host login. A missing or damaged premade quiz never blocks room
   creation or login (the seed runs in a savepoint). */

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
  assert.equal(quiz.languageSecondary, 'Frans', 'the shipped deck is bilingual Dutch/French');
  assert.ok(quiz.questions.length >= 60, 'a full trivia deck, not a stub');
  assert.match(quiz.questions[0].prompt, /Koala/);
  for (const q of quiz.questions) {
    assert.ok(q.prompt.length >= 1 && q.prompt.length <= 500, 'prompt within the column limit');
    assert.match(q.prompt, /\n\n1\. /, 'the answer options are listed in the prompt');
    assert.ok(Number.isInteger(q.points) && q.points > 0);
    assert.ok(q.answer && q.answer.length <= 500, 'every shipped question has its answer');
    // The finale is a task to carry out: it has no picture of its own.
    if (q.roundTitle !== 'Finale')
      assert.ok(
        q.image && q.image.mime === 'image/jpeg' && q.image.data.length > 100,
        'every question has its picture'
      );
    assert.ok(q.promptAlt && q.promptAlt.length <= 500, 'every shipped question has a translation');
    assert.match(q.promptAlt, /\n\n1\. /, 'the translated options are listed as well');
    assert.ok(q.answerAlt && q.answerAlt.length <= 500, 'every shipped question has a translated answer');
  }
});

test('the shipped premade quiz has nine rounds with a theme and a picture', () => {
  // Sport and Biologie are the same word in French: a translation would show it twice.
  const { questions } = loadPremadeQuiz(ROOT);
  const rounds = questions.flatMap((q, i) => (q.roundTitle ? [[i + 1, q.roundTitle, q.roundTitleAlt]] : []));
  assert.deepEqual(rounds, [
    [1, 'Dieren', 'Animaux'],
    [12, 'Logo’s', 'Logos'],
    [18, 'Showbizz', 'Showbiz'],
    [26, 'Trivia', 'Culture générale'],
    [41, 'Sport', null],
    [49, 'Biologie', null],
    [57, 'Kunst', 'Art'],
    [64, 'Afkortingen', 'Abréviations'],
    [72, 'Finale', 'La finale']
  ]);
  for (const q of questions) assert.equal(q.roundImage?.mime, q.roundTitle ? 'image/jpeg' : undefined);
});

test('the premade loader accepts a minimal valid manifest', () => {
  withPremade(
    {
      'quiz.json': manifest([
        {
          prompt: 'Vraag?\n\n1. a\n2. b',
          promptAlt: 'Question?\n\n1. a\n2. b',
          answer: 'b',
          answerAlt: 'b',
          points: 25,
          layout: 'split',
          image: 'images/a.jpg',
          roundTitle: 'Ronde een',
          roundTitleAlt: 'Round one'
        }
      ]),
      'images/a.jpg': JPEG
    },
    dir => {
      const quiz = loadPremadeQuiz(dir);
      assert.equal(quiz.title, 'Testquiz');
      assert.equal(quiz.questions.length, 1);
      assert.equal(quiz.questions[0].answer, 'b');
      assert.equal(quiz.questions[0].promptAlt, 'Question?\n\n1. a\n2. b');
      assert.equal(quiz.questions[0].answerAlt, 'b');
      assert.equal(quiz.questions[0].points, 25);
      assert.equal(quiz.questions[0].layout, 'split');
      assert.equal(quiz.questions[0].roundTitle, 'Ronde een');
      assert.equal(quiz.questions[0].roundTitleAlt, 'Round one');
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
    { 'quiz.json': manifest([{ prompt: 'ok', promptAlt: 42 }]) },
    { 'quiz.json': manifest([{ prompt: 'ok', answerAlt: 42 }]) },
    {
      'quiz.json': manifest([{ prompt: 'ok', roundTitle: 'ok', roundImage: '../outside.jpg' }]),
      '../outside.jpg': JPEG
    },
    { 'quiz.json': manifest([{ prompt: 'ok', roundTitle: 42 }]) },
    { 'quiz.json': manifest([{ prompt: 'ok', roundTitle: 'x'.repeat(81) }]) },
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
  const pictures = quiz.questions.flatMap(q => [q.image, q.roundImage]).filter(Boolean);
  assert.equal(app.inserted.images.length, pictures.length);
  assert.equal(app.inserted.questions.length, quiz.questions.length);
  assert.deepEqual(
    app.inserted.questions.map(q => q[1]),
    quiz.questions.map((_, i) => i + 1),
    ' ordinals follow the manifest order'
  );
  assert.equal(app.inserted.questions[0][2], quiz.questions[0].prompt);
  assert.equal(app.inserted.questions[0][3], quiz.questions[0].promptAlt);
  assert.equal(app.inserted.questions[0][4], quiz.questions[0].answer);
  assert.equal(app.inserted.questions[0][5], quiz.questions[0].answerAlt);
  assert.ok(
    app.inserted.questions.every((q, i) => (quiz.questions[i].image ? /^img-/.test(q[8]) : q[8] === null)),
    'images remapped'
  );
  assert.deepEqual(
    app.inserted.questions.map(q => [q[9], q[10], !!q[11]]),
    quiz.questions.map(q => [q.roundTitle, q.roundTitleAlt, !!q.roundTitle]),
    'the rounds are delivered too'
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

/* An existing room with a saved browser session. The fake models the room
   marker, the row lock (FOR UPDATE until COMMIT/ROLLBACK) and savepoints. */
function existingRoomApp({ seeded = false, titles = [], failOnQuizInsert = false } = {}) {
  const db = { seeded, titles: [...titles], images: [], questions: [], audits: [], tickets: 0, queries: [] };
  const lock = { held: false, waiters: [] };
  const controls = { failOnQuizInsert };
  class Pool {
    on() {}
    async connect() {
      let holding = false,
        snapshot = null;
      return {
        async query(sql, values = []) {
          db.queries.push(sql);
          if (sql.includes('FROM host_sessions s JOIN rooms'))
            return {
              rows: [{ id: 'room-1', slug: 'room-1', title: 'Oud', session_id: 's-1', premade_seeded: db.seeded }],
              rowCount: 1
            };
          if (sql.startsWith('SELECT premade_seeded FROM rooms') && sql.includes('FOR UPDATE')) {
            while (lock.held) await new Promise(resolve => lock.waiters.push(resolve));
            lock.held = holding = true;
            return { rows: [{ premade_seeded: db.seeded }], rowCount: 1 };
          }
          if (sql === 'COMMIT' || sql === 'ROLLBACK') {
            if (holding) {
              lock.held = holding = false;
              lock.waiters.splice(0).forEach(wake => wake());
            }
            return { rows: [], rowCount: 0 };
          }
          if (sql.startsWith('SAVEPOINT'))
            snapshot = [db.titles.length, db.images.length, db.questions.length, db.audits.length];
          if (sql.startsWith('ROLLBACK TO'))
            ['titles', 'images', 'questions', 'audits'].forEach((key, i) => (db[key].length = snapshot[i]));
          if (sql.startsWith('SELECT lower(btrim(title))'))
            return { rows: db.titles.map(t => ({ t: t.toLowerCase() })), rowCount: db.titles.length };
          if (sql.startsWith('INSERT INTO quizzes')) {
            if (controls.failOnQuizInsert) throw Object.assign(Error('boom'), { code: '22023' });
            db.titles.push(values[1]);
            return { rows: [{ id: 'quiz-1' }], rowCount: 1 };
          }
          if (sql.startsWith('INSERT INTO quiz_images')) {
            db.images.push(sql);
            return { rows: [{ id: 'img-' + db.images.length }], rowCount: 1 };
          }
          if (sql.startsWith('INSERT INTO quiz_questions')) db.questions.push(values);
          if (sql.startsWith('INSERT INTO audit_events')) db.audits.push(values[3]);
          if (sql.startsWith('INSERT INTO socket_tickets')) db.tickets++;
          if (sql.startsWith('UPDATE rooms SET premade_seeded=true')) db.seeded = true;
          return { rows: [], rowCount: 1 };
        },
        release() {}
      };
    }
  }
  return { ...buildApp({ Pool }), db, controls };
}

async function resumeSession(app, role = 'host') {
  const req = new EventEmitter();
  Object.assign(req, {
    method: 'GET',
    url: '/api/session?role=' + role,
    headers: { origin: 'http://localhost:8080', cookie: 'scorescan_session=' + 'a'.repeat(43) },
    socket: { remoteAddress: 'test-client' }
  });
  const res = {
    statusCode: 200,
    setHeader() {},
    writeHead(status) {
      this.statusCode = status;
    },
    end(body = '') {
      this.body = JSON.parse(body);
    }
  };
  await app.handle(req, res);
  return res;
}

test('an existing room receives the premade quiz once, before the host gets a ticket', async () => {
  const app = existingRoomApp({ titles: ['Eigen quiz'] });
  const res = await resumeSession(app);
  assert.equal(res.statusCode, 200);
  assert.ok(res.body.socketTicket);
  const quiz = loadPremadeQuiz(ROOT);
  assert.deepEqual(app.db.titles, ['Eigen quiz', 'Trivia Time']);
  assert.equal(app.db.questions.length, quiz.questions.length);
  assert.equal(app.db.questions[0][3], quiz.questions[0].promptAlt, 'translations are delivered too');
  assert.equal(app.db.questions[0][4], quiz.questions[0].answer, 'answers are delivered too');
  assert.equal(app.db.questions[0][5], quiz.questions[0].answerAlt, 'translated answers are delivered too');
  assert.ok(
    app.db.images.every(sql => sql.includes('premade') && sql.includes('true')),
    'shipped images are marked so they stay out of the quota'
  );
  assert.equal(app.db.seeded, true);
  assert.ok(
    app.db.queries.lastIndexOf('COMMIT') < app.db.queries.findIndex(q => q.startsWith('INSERT INTO socket_tickets')),
    'the quiz is committed before the first state snapshot can be requested'
  );

  app.db.titles = ['Eigen quiz'];
  await resumeSession(app);
  assert.deepEqual(app.db.titles, ['Eigen quiz'], 'a deleted premade quiz does not come back');
});

test('parallel logins seed an existing room only once', async () => {
  const app = existingRoomApp();
  const results = await Promise.all([resumeSession(app), resumeSession(app), resumeSession(app)]);
  assert.ok(results.every(res => res.statusCode === 200));
  assert.deepEqual(app.db.titles, ['Trivia Time']);
  assert.equal(app.db.tickets, 3);
});

test('an own quiz with the same title is kept next to the premade quiz', async () => {
  const app = existingRoomApp({ titles: ['trivia time'] });
  await resumeSession(app);
  assert.deepEqual(app.db.titles, ['trivia time', 'Trivia Time (kopie 2)']);
});

test('a failing seed never blocks the login and is retried at the next one', async () => {
  const app = existingRoomApp({ failOnQuizInsert: true });
  assert.equal((await resumeSession(app)).statusCode, 200);
  assert.deepEqual([app.db.titles.length, app.db.seeded, app.db.tickets], [0, false, 1]);
  app.controls.failOnQuizInsert = false;
  await resumeSession(app);
  assert.deepEqual([app.db.titles, app.db.seeded], [['Trivia Time'], true]);
});

test('display sessions and already seeded rooms do not trigger a seed', async () => {
  const display = existingRoomApp();
  await resumeSession(display, 'display');
  assert.deepEqual([display.db.titles.length, display.db.seeded], [0, false]);
  const seeded = existingRoomApp({ seeded: true });
  await resumeSession(seeded);
  assert.deepEqual(seeded.db.titles, []);
  assert.ok(!seeded.db.queries.includes('BEGIN'), 'no extra transaction for seeded rooms');
});

test('the schema and the upgrade carry the delivery marker and the quota exemption', () => {
  const dir = path.join(ROOT, 'scripts/schema-upgrades');
  const upgrade = fs.readFileSync(
    path.join(
      dir,
      fs.readdirSync(dir).find(f => f.endsWith('-premade-quiz-delivery.sql'))
    ),
    'utf8'
  );
  const schema = fs.readFileSync(path.join(ROOT, 'postgres-init/003-schema.sql'), 'utf8');
  for (const column of ['premade_seeded', 'premade'])
    assert.match(upgrade, new RegExp(`ADD COLUMN IF NOT EXISTS ${column} boolean NOT NULL DEFAULT false`));
  assert.match(schema, /premade_seeded boolean NOT NULL DEFAULT false/);
  assert.match(schema, /premade boolean NOT NULL DEFAULT false/);
  assert.match(upgrade, /premade_quiz_seeded/, 'rooms seeded before the marker existed are not seeded twice');
  const store = fs.readFileSync(path.join(ROOT, 'lib/core/store.js'), 'utf8');
  assert.match(store, /SUM\(bytes\) FILTER \(WHERE NOT premade\)/);
});
