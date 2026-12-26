'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  { EventEmitter } = require('node:events');
const { application: buildApp } = require('./helper-app.js');

const IMAGE = '11111111-1111-4111-8111-111111111111',
  QUIZ = '33333333-3333-4333-8333-333333333333';

function application(missingDisplayMode = false) {
  const opensRound = new Set();
  const stored = [],
    quizzes = [],
    games = [],
    gameQuestions = [],
    roomUpdates = [],
    languageUpdates = [],
    revealUpdates = [],
    timers = [];
  const client = {
    async query(sql, values = []) {
      if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql)) return { rows: [], rowCount: 0 };
      if (sql.includes('FROM host_sessions s JOIN rooms'))
        return {
          rows: [{ id: 'room-id', slug: 'room-slug', title: 'Testruimte', session_id: 'session-id' }],
          rowCount: 1
        };
      if (sql.startsWith('SELECT id FROM quiz_images'))
        return { rows: (values[1] || []).filter(id => id === IMAGE).map(id => ({ id })), rowCount: 1 };
      if (sql.startsWith('SELECT * FROM rooms WHERE id=$1 FOR UPDATE'))
        return { rows: [{ id: 'room-id', slug: 'room-slug', title: 'Testruimte' }], rowCount: 1 };
      if (sql.startsWith('SELECT 1 FROM games WHERE room_id')) return { rows: [], rowCount: 0 };
      if (sql.startsWith('SELECT id,title,language_primary,language_secondary FROM quizzes'))
        return {
          rows: [{ id: QUIZ, title: 'Filmavond', language_primary: 'Nederlands', language_secondary: 'English' }],
          rowCount: 1
        };
      if (
        sql.startsWith(
          'SELECT prompt,prompt_alt,answer,answer_alt,points,layout,image_id,round_title,round_title_alt,round_image_id,time_limit FROM quiz_questions'
        )
      )
        return {
          rows: stored.map(row => ({
            prompt: row[2],
            prompt_alt: row[3],
            answer: row[4],
            answer_alt: row[5],
            points: row[6],
            layout: row[7],
            image_id: row[8],
            round_title: row[9],
            round_title_alt: row[10],
            round_image_id: row[11],
            time_limit: row[12]
          })),
          rowCount: stored.length
        };
      if (sql.startsWith('INSERT INTO games')) {
        games.push(values);
        return { rows: [{ id: 'game-id' }], rowCount: 1 };
      }
      if (sql.startsWith('INSERT INTO game_questions')) {
        gameQuestions.push(values);
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('INSERT INTO quizzes')) {
        const id = QUIZ;
        quizzes.push({ id, values });
        return { rows: [{ id }], rowCount: 1 };
      }
      if (sql.startsWith('UPDATE quizzes')) return { rows: [{ id: values[4] }], rowCount: 1 };
      if (sql.startsWith('DELETE FROM quiz_questions')) {
        stored.length = 0;
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('INSERT INTO quiz_questions')) {
        stored.push(values);
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('UPDATE rooms SET display_mode')) {
        if (missingDisplayMode) throw Object.assign(Error('column display_mode does not exist'), { code: '42703' });
        roomUpdates.push(values[0]);
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('UPDATE rooms SET display_language')) {
        languageUpdates.push(values[0]);
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('SELECT * FROM games WHERE room_id=$1 AND id=$2 AND ended_at IS NULL'))
        return { rows: [{ id: 'game-id', room_id: 'room-id', current_question: 1 }], rowCount: 1 };
      if (sql.startsWith('SELECT * FROM game_questions WHERE game_id=$1 AND ordinal=$2'))
        return { rows: [{ id: 'q1', game_id: 'game-id', ordinal: 1, answer: 'Oppenheimer' }], rowCount: 1 };
      if (sql.startsWith('SELECT 1 FROM game_questions WHERE game_id=$1 AND ordinal=$2 AND round_title'))
        return { rows: [], rowCount: opensRound.has(values[1]) ? 1 : 0 };
      if (sql.startsWith('UPDATE games SET question_started_at')) {
        timers.push(sql.includes('CASE') ? (values[1] ? 'restart' : 'clear') : 'start');
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('INSERT INTO answer_reveals')) {
        revealUpdates.push(['reveal', values[0]]);
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('DELETE FROM answer_reveals')) {
        revealUpdates.push(['hide', values[0]]);
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('UPDATE rooms')) return { rows: [], rowCount: 1 };
      if (sql.startsWith('INSERT INTO audit_events')) return { rows: [], rowCount: 1 };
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
  return {
    context: built.context,
    opensRound,
    stored,
    quizzes,
    games,
    gameQuestions,
    roomUpdates,
    languageUpdates,
    revealUpdates,
    timers
  };
}

function request(body) {
  const req = new EventEmitter();
  Object.assign(req, {
    method: 'POST',
    url: '/api/quizzes',
    headers: {
      origin: 'https://quiz.example.test',
      cookie: 'scorescan_session=' + 'a'.repeat(43),
      'content-type': 'application/json'
    },
    socket: { remoteAddress: 'test-client' }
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
  return { req, res, body };
}

async function save(app, body) {
  const { req, res } = request(body);
  const done = app.context.quizSave(req, res, 'request-id');
  await new Promise(resolve => setTimeout(resolve, 20));
  req.emit('data', Buffer.from(JSON.stringify(body)));
  req.emit('end');
  await done;
  return { status: res.statusCode, body: JSON.parse(res.body || '{}') };
}

test('quiz save stores ordered questions and validates image ownership', async () => {
  const app = application();
  const body = {
    title: 'Filmavond',
    languagePrimary: 'Nederlands',
    languageSecondary: 'English',
    questions: [
      {
        prompt: 'Eerste vraag?',
        promptAlt: 'First question?',
        answer: 'Oppenheimer',
        answerAlt: 'Oppenheimer',
        points: 25,
        imageId: IMAGE
      },
      { prompt: 'Tweede vraag?', points: 75, layout: 'split', imageId: IMAGE }
    ]
  };
  const created = await save(app, body);
  assert.equal(created.status, 201);
  assert.equal(created.body.quizId, QUIZ);
  assert.equal(
    JSON.stringify(app.stored.map(row => row.slice(1))),
    JSON.stringify([
      [1, 'Eerste vraag?', 'First question?', 'Oppenheimer', 'Oppenheimer', 25, 'stacked', IMAGE, null, null, null, 60],
      [2, 'Tweede vraag?', null, null, null, 75, 'split', IMAGE, null, null, null, 60]
    ])
  );
  const duplicate = await save(app, {
    title: 'Andere quiz',
    questions: [{ prompt: 'Vraag?', points: 10, imageId: '22222222-2222-4222-8222-222222222222' }]
  });
  assert.equal(duplicate.status, 400);
  assert.equal(duplicate.body.error, 'invalid_image');
  const messages = [];
  const socket = {
    room: { id: 'room-id', slug: 'room-slug' },
    role: 'host',
    session: 'session-id',
    req: { headers: {}, socket: { remoteAddress: 'test-client' } },
    readyState: 1,
    send(message) {
      messages.push(JSON.parse(message));
    }
  };
  await app.context.act(socket, { type: 'game.start', quizId: QUIZ });
  assert.equal(socket.gameId, 'game-id', JSON.stringify(messages));
  assert.equal(
    JSON.stringify(app.games),
    JSON.stringify([['room-id', 25, QUIZ, 'Filmavond', 'Nederlands', 'English', 2]])
  );
  assert.equal(
    JSON.stringify(app.gameQuestions),
    JSON.stringify([
      [
        'game-id',
        1,
        25,
        'Vraag 1',
        'Eerste vraag?',
        'First question?',
        'Oppenheimer',
        'Oppenheimer',
        'stacked',
        IMAGE,
        null,
        null,
        null,
        60
      ],
      ['game-id', 2, 75, 'Vraag 2', 'Tweede vraag?', null, null, null, 'split', IMAGE, null, null, null, 60]
    ])
  );
});

function hostSocket(messages = []) {
  return {
    room: { id: 'room-id', slug: 'room-slug' },
    role: 'host',
    session: 'session-id',
    req: { headers: {}, socket: { remoteAddress: 'test-client' } },
    readyState: 1,
    send: message => messages.push(JSON.parse(message))
  };
}

test('a round title and its picture are stored with the first question and copied into the game', async () => {
  const app = application();
  const question = { prompt: 'Vraag?', points: 10 };
  const saved = await save(app, {
    title: 'Met rondes',
    questions: [
      { ...question, roundTitle: ' Film ', roundTitleAlt: 'Movies', roundImageId: IMAGE },
      { ...question, roundTitleAlt: 'A translation without a title', roundImageId: IMAGE },
      { ...question, roundTitle: 'Muziek' }
    ]
  });
  assert.equal(saved.status, 201);
  const rounds = [
    ['Film', 'Movies', IMAGE],
    [null, null, null],
    ['Muziek', null, null]
  ];
  assert.deepEqual(
    app.stored.map(row => [...row.slice(9, 12)]),
    rounds
  );
  await app.context.act(hostSocket(), { type: 'game.start', quizId: QUIZ });
  assert.deepEqual(
    app.gameQuestions.map(row => [...row.slice(10, 13)]),
    rounds
  );
  assert.deepEqual(app.roomUpdates, ['round'], 'the game opens with the theme of the first round');

  for (const roundTitle of ['x'.repeat(81), 5, '   ', {}])
    assert.equal((await save(app, { title: 'Fout', questions: [{ ...question, roundTitle }] })).status, 400);
  // A picture of another room, or one that does not exist.
  const foreign = [{ ...question, roundTitle: 'Film', roundImageId: IMAGE.replace(/^1/, '2') }];
  const refused = await save(app, { title: 'Fout', questions: foreign });
  assert.deepEqual([refused.status, refused.body.error], [400, 'invalid_image']);
});

test('every question has a time limit: a minute unless the host chose another or none', async () => {
  const app = application();
  const question = { prompt: 'Vraag?', points: 10 };
  const questions = [question, { ...question, timeLimit: 90 }, { ...question, timeLimit: 0 }];
  assert.equal((await save(app, { title: 'Met tijd', questions })).status, 201);
  assert.deepEqual(
    app.stored.map(row => row[12]),
    [60, 90, 0]
  );
  await app.context.act(hostSocket(), { type: 'game.start', quizId: QUIZ });
  assert.deepEqual(
    app.gameQuestions.map(row => row[13]),
    [60, 90, 0]
  );
  for (const timeLimit of [-1, 3601, 1.5, '60', {}])
    assert.equal((await save(app, { title: 'Fout', questions: [{ ...question, timeLimit }] })).status, 400);
});

test('the timer starts when the question comes on the big screen', async () => {
  const app = application();
  const socket = hostSocket();
  const next = { type: 'question.next', gameId: 'game-id', questionId: 'q1' };
  await app.context.act(socket, next);
  assert.deepEqual(app.timers, ['clear'], 'the big screen shows the standings');
  await app.context.act(socket, { type: 'display.mode', mode: 'question' });
  assert.deepEqual(app.timers, ['clear', 'start']);
  await app.context.act(socket, next);
  assert.deepEqual(app.timers.slice(2), ['restart'], 'the next question is shown at once');
  app.opensRound.add(2);
  await app.context.act(socket, next);
  assert.deepEqual(app.timers.slice(3), ['clear'], 'the theme comes first');
});

test('the first question of a round puts its theme on the big screen', async () => {
  const app = application();
  const next = { type: 'question.next', gameId: 'game-id', questionId: 'q1' };
  const socket = hostSocket();
  await app.context.act(socket, next);
  assert.deepEqual(app.roomUpdates, [], 'an ordinary question leaves the big screen alone');
  app.opensRound.add(2);
  await app.context.act(socket, next);
  assert.deepEqual(app.roomUpdates, ['round']);
});

test('the host can show the podium and the round theme, and nothing unknown', async () => {
  const app = application(),
    messages = [];
  for (const mode of ['podium', 'round', 'banner'])
    await app.context.act(hostSocket(messages), { type: 'display.mode', mode });
  assert.deepEqual(app.roomUpdates, ['podium', 'round']);
  assert.equal(messages.at(-1).reason, 'mode');
});

test('the host reveals and hides the answer on the public scoreboard', async () => {
  const app = application(),
    messages = [];
  const socket = {
    room: { id: 'room-id', slug: 'room-slug' },
    role: 'host',
    session: 'session-id',
    req: { headers: {}, socket: { remoteAddress: 'test-client' } },
    readyState: 1,
    send(message) {
      messages.push(JSON.parse(message));
    }
  };
  await app.context.act(socket, { type: 'answer.reveal', gameId: 'game-id', questionId: 'q1' });
  assert.deepEqual(app.revealUpdates, [['reveal', 'q1']]);
  assert.ok(!messages.some(message => message.type === 'error'), JSON.stringify(messages));
  await app.context.act(socket, { type: 'answer.reveal', gameId: 'game-id', questionId: 'q1', revealed: false });
  assert.deepEqual(app.revealUpdates.at(-1), ['hide', 'q1']);
  messages.length = 0;
  await app.context.act(socket, { type: 'answer.reveal', gameId: 'game-id', questionId: 'q1', revealed: 'yes' });
  assert.equal(messages[0].type, 'error');
  assert.equal(messages[0].reason, 'input');
});

test('display mode is a room setting controlled by the quizmaster', async () => {
  const app = application(),
    messages = [];
  const socket = {
    room: { id: 'room-id', slug: 'room-slug' },
    role: 'host',
    session: 'session-id',
    req: { headers: {}, socket: { remoteAddress: 'test-client' } },
    readyState: 1,
    send(message) {
      messages.push(JSON.parse(message));
    }
  };
  await app.context.act(socket, { type: 'display.mode', mode: 'question' });
  assert.equal(app.roomUpdates.at(-1), 'question');
  messages.length = 0;
  await app.context.act(socket, { type: 'display.mode', mode: 'invalid' });
  assert.equal(messages[0].type, 'error');
  assert.equal(messages[0].reason, 'mode');
});

test('display mode still works when the database column is not installed yet', async () => {
  const app = application(true),
    messages = [];
  const socket = {
    room: { id: 'room-id', slug: 'room-slug' },
    role: 'host',
    session: 'session-id',
    req: { headers: {}, socket: { remoteAddress: 'test-client' } },
    readyState: 1,
    send(message) {
      messages.push(JSON.parse(message));
    }
  };
  await app.context.act(socket, { type: 'display.mode', mode: 'question' });
  assert.equal(messages.length, 0);
  assert.equal(app.roomUpdates.length, 0);
  assert.equal(app.context.displayModes.get('room-id'), 'question');
});

test('display language is a room setting controlled by the quizmaster', async () => {
  const app = application(),
    messages = [];
  const socket = {
    room: { id: 'room-id', slug: 'room-slug' },
    role: 'host',
    session: 'session-id',
    req: { headers: {}, socket: { remoteAddress: 'test-client' } },
    readyState: 1,
    send(message) {
      messages.push(JSON.parse(message));
    }
  };
  await app.context.act(socket, { type: 'display.language', language: 'secondary' });
  assert.equal(app.languageUpdates.at(-1), 'secondary');
  messages.length = 0;
  await app.context.act(socket, { type: 'display.language', language: 'invalid' });
  assert.equal(messages[0].type, 'error');
  assert.equal(messages[0].reason, 'language');
});

test('quiz save falls back to the stacked slide template for unknown layout values', async () => {
  const app = application();
  const created = await save(app, {
    title: 'Layouttest',
    languagePrimary: 'Nederlands',
    languageSecondary: 'English',
    questions: [
      { prompt: 'Met sjabloon?', points: 10, layout: 'overlay' },
      { prompt: 'Zonder sjabloon?', points: 20 },
      { prompt: 'Onbekend sjabloon?', points: 30, layout: 'banner' }
    ]
  });
  assert.equal(created.status, 201);
  assert.deepEqual(
    app.stored.map(row => row[7]),
    ['overlay', 'stacked', 'stacked']
  );
});
