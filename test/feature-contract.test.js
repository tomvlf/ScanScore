'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  crypto = require('node:crypto'),
  fs = require('node:fs'),
  { Writable } = require('node:stream');
const { application } = require('./helper-app.js');
const { pageStyles } = require('./helper-scripts.js');

const html = fs.readFileSync('public/index.html', 'utf8'),
  board = fs.readFileSync('public/scoreboard.html', 'utf8'),
  // All stylesheets index.html loads, concatenated in document order.
  css = pageStyles('index.html'),
  compose = fs.readFileSync('compose.yml', 'utf8'),
  schema = fs.readFileSync('postgres-init/003-schema.sql', 'utf8');
const has = (s, x) => assert.ok(s.includes(x), `Expected ${x}`);

/* Drives app.handle() with a real writable response so static file streams
   can pipe into it. */
function requester(app) {
  return url =>
    new Promise((resolve, reject) => {
      const chunks = [],
        response = new Writable({
          write(chunk, _encoding, done) {
            chunks.push(Buffer.from(chunk));
            done();
          }
        });
      response.statusCode = 200;
      response.headers = {};
      response.setHeader = (name, value) => {
        response.headers[name.toLowerCase()] = value;
      };
      response.writeHead = status => {
        response.statusCode = status;
      };
      response.on('error', reject);
      response.on('finish', () =>
        resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) })
      );
      app.handle({ method: 'GET', url, headers: {}, socket: { remoteAddress: 'test-client' } }, response).catch(reject);
    });
}

/* Fake pool for the WebSocket action dispatcher: one room, one active game
   with one question and one player. */
function actionApp() {
  const state = {
    room: {
      id: 'room-id',
      slug: 'room-slug',
      title: 'Testruimte',
      revision: 1,
      display_mode: 'scores',
      display_language: 'primary'
    },
    game: {
      id: 'game-id',
      room_id: 'room-id',
      points_per_question: 50,
      current_question: 1,
      question_count: 2,
      legacy: false,
      started_at: new Date(),
      ended_at: null,
      quiz_id: null,
      quiz_title: null,
      language_primary: null,
      language_secondary: null
    },
    question: {
      id: 'q1',
      game_id: 'game-id',
      ordinal: 1,
      points: 50,
      label: 'Vraag 1',
      prompt: 'Vraag?',
      prompt_alt: null,
      layout: 'stacked',
      image_id: null
    },
    player: { id: 'p1', name: 'Alice' }
  };
  const client = {
    async query(sql) {
      if (/^(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)/.test(sql)) return { rows: [], rowCount: 0 };
      if (sql.includes('FOR UPDATE')) return { rows: [state.room], rowCount: 1 };
      if (sql.startsWith('SELECT * FROM rooms WHERE slug')) return { rows: [state.room], rowCount: 1 };
      if (sql.includes('FROM games WHERE room_id=$1 ORDER BY')) return { rows: [state.game], rowCount: 1 };
      if (sql.startsWith('SELECT id,ordinal,points,label,prompt')) return { rows: [state.question], rowCount: 1 };
      if (sql.includes('FROM question_winners w JOIN game_questions')) return { rows: [], rowCount: 0 };
      if (sql.includes('FROM players p WHERE p.room_id')) return { rows: [], rowCount: 0 };
      if (sql.includes('FROM quizzes WHERE room_id=$1 ORDER BY')) return { rows: [], rowCount: 0 };
      if (sql.startsWith('SELECT 1 FROM games WHERE room_id=$1 AND ended_at IS NULL')) return { rows: [], rowCount: 0 };
      if (sql.startsWith('SELECT * FROM games WHERE room_id=$1 AND id=$2 AND ended_at IS NULL'))
        return { rows: [state.game], rowCount: 1 };
      if (sql.startsWith('SELECT 1 FROM games WHERE room_id=$1 AND id=$2')) return { rows: [{ one: 1 }], rowCount: 1 };
      if (sql.startsWith('SELECT * FROM game_questions WHERE game_id=$1 AND ordinal=$2'))
        return { rows: [state.question], rowCount: 1 };
      if (sql.startsWith('SELECT 1 FROM game_questions WHERE game_id=$1 AND id=$2'))
        return { rows: [{ one: 1 }], rowCount: 1 };
      if (sql.startsWith('INSERT INTO games')) return { rows: [{ id: 'game-id' }], rowCount: 1 };
      if (sql.startsWith('INSERT INTO game_questions')) return { rows: [], rowCount: 1 };
      if (sql.startsWith('INSERT INTO players')) return { rows: [], rowCount: 1 };
      if (sql.startsWith('UPDATE players SET deleted_at')) return { rows: [], rowCount: 1 };
      if (sql.startsWith('SELECT 1 FROM game_scans')) return { rows: [], rowCount: 0 };
      if (sql.startsWith('SELECT * FROM players WHERE room_id=$1 AND qr_hash'))
        return { rows: [state.player], rowCount: 1 };
      if (sql.startsWith('INSERT INTO question_winners')) return { rows: [{ player_id: 'p1' }], rowCount: 1 };
      if (sql.startsWith('INSERT INTO game_scans')) return { rows: [], rowCount: 1 };
      if (sql.startsWith('SELECT count(*) FROM question_winners')) return { rows: [{ count: 1 }], rowCount: 1 };
      if (sql.startsWith('DELETE FROM question_winners')) return { rows: [{ player_id: 'p1' }], rowCount: 1 };
      if (sql.startsWith('UPDATE rooms SET display_mode') || sql.startsWith('UPDATE rooms SET display_language'))
        return { rows: [], rowCount: 1 };
      if (sql.startsWith('UPDATE rooms SET revision') || sql.startsWith('UPDATE games SET'))
        return { rows: [], rowCount: 1 };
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
  const { context } = application({ Pool });
  return { context, state };
}

test('the server recognizes every game and display action type', async () => {
  const { context, state } = actionApp();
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
  const act = m => context.act(socket, m);
  await act({ type: 'game.select', gameId: null });
  const stateMessage = messages.find(x => x.type === 'state');
  assert.equal(stateMessage.state.displayMode, 'scores', 'the room display mode reaches the state snapshot');
  assert.equal(stateMessage.state.displayLanguage, 'primary', 'the room display language reaches the state snapshot');
  const known = [
    { type: 'player.add', name: 'Alice', code: 'qr-alice', playerType: 'person' },
    { type: 'player.remove', playerId: 'p1' },
    { type: 'game.start', pointsPerQuestion: 50 },
    { type: 'game.stop', gameId: 'game-id', questionId: 'q1' },
    { type: 'game.select', gameId: null },
    { type: 'question.select', gameId: 'game-id', questionId: 'q1', targetQuestionId: 'q2' },
    { type: 'question.next', gameId: 'game-id', questionId: 'q1' },
    { type: 'scan.award', gameId: 'game-id', questionId: 'q1', code: 'qr-alice', idempotencyKey: crypto.randomUUID() },
    { type: 'winner.remove', gameId: 'game-id', questionId: 'q1', playerId: 'p1' },
    { type: 'exclusion.remove', gameId: 'game-id', questionId: 'q1', playerId: 'p1' },
    { type: 'award.undo', gameId: 'game-id', questionId: 'q1' },
    { type: 'answer.reveal', gameId: 'game-id', questionId: 'q1' },
    { type: 'display.mode', mode: 'question' },
    { type: 'display.language', language: 'both' }
  ];
  for (const m of known) {
    messages.length = 0;
    await act(m);
    assert.ok(
      !messages.some(x => x.type === 'error' && x.reason === 'action'),
      `${m.type} must be a recognized action, got ${JSON.stringify(messages)}`
    );
  }
  messages.length = 0;
  await act({ type: 'nonsense', gameId: 'game-id', questionId: 'q1' });
  assert.equal(messages[0].reason, 'action', 'an unknown action type is rejected as such');
  messages.length = 0;
  await act({
    type: 'scan.award',
    gameId: 'game-id',
    questionId: 'q1',
    code: 'qr-alice',
    idempotencyKey: crypto.randomUUID()
  });
  assert.equal(messages[0].type, 'scan.result');
  assert.equal(messages[0].ok, true);
  assert.equal(messages[0].points, 50);
  state.game.current_question = 2;
  messages.length = 0;
  await act({ type: 'question.next', gameId: 'game-id', questionId: 'q1' });
  assert.equal(messages[0].reason, 'quiz_finished', 'advancing past the last question is rejected');
});

test('answers reach display clients only after the host reveals them', async () => {
  const { context, state } = actionApp();
  Object.assign(state.question, { answer: 'Oppenheimer', answer_alt: 'Oppenheimer', answer_revealed: false });
  const messages = [];
  const socket = role => ({
    room: { id: 'room-id', slug: 'room-slug' },
    role,
    session: 'session-id',
    req: { headers: {}, socket: { remoteAddress: 'test-client' } },
    readyState: 1,
    send(message) {
      messages.push(JSON.parse(message));
    }
  });
  const lastState = () => messages.filter(x => x.type === 'state').at(-1).state;
  await context.act(socket('host'), { type: 'game.select', gameId: 'game-id' });
  let q = lastState().game.questions[0];
  assert.equal(q.answer, 'Oppenheimer', 'the host always receives answers');
  assert.equal(q.answerAlt, 'Oppenheimer');
  assert.equal(q.answerRevealed, false);
  messages.length = 0;
  await context.act(socket('display'), { type: 'game.select', gameId: 'game-id' });
  q = lastState().game.questions[0];
  assert.equal(q.answer, undefined, 'the display snapshot withholds the answer');
  assert.equal(q.answerAlt, undefined);
  assert.equal(q.answerRevealed, false);
  assert.ok(!('answer' in q) && !('answer_alt' in q) && !('answer_revealed' in q), 'no raw answer columns leak');
  state.question.answer_revealed = true;
  messages.length = 0;
  await context.act(socket('display'), { type: 'game.select', gameId: 'game-id' });
  q = lastState().game.questions[0];
  assert.equal(q.answer, 'Oppenheimer', 'a revealed answer reaches the display');
  assert.equal(q.answerAlt, 'Oppenheimer');
  assert.equal(q.answerRevealed, true);
});

test('responses carry security headers', async () => {
  class Pool {
    on() {}
    async connect() {
      return {
        async query() {
          return { rows: [], rowCount: 0 };
        },
        release() {}
      };
    }
  }
  const { app } = application({ Pool });
  const request = requester(app);
  const page = await request('/');
  assert.equal(page.status, 200);
  assert.match(page.headers['content-security-policy'], /default-src 'self'/);
  assert.equal(page.headers['x-content-type-options'], 'nosniff');
  assert.equal(page.headers['strict-transport-security'], undefined, 'HSTS is only sent in production');
  const api = await request('/healthz');
  assert.match(api.headers['content-security-policy'], /default-src 'self'/);
  const { app: production } = application({ Pool, env: { NODE_ENV: 'production' } });
  const secure = await requester(production)('/');
  assert.equal(secure.headers['strict-transport-security'], 'max-age=63072000; includeSubDomains; preload');
});

test('health and readiness probes report database state', async () => {
  const failing = { schema: false };
  class Pool {
    on() {}
    async connect() {
      return {
        async query(sql) {
          if (failing.schema && sql.includes('CROSS JOIN'))
            throw Object.assign(Error('column socket_role does not exist'), { code: '42703' });
          return { rows: [], rowCount: 0 };
        },
        release() {}
      };
    }
  }
  const { app } = application({ Pool });
  const request = requester(app);
  const health = await request('/healthz');
  assert.equal(health.status, 200);
  assert.equal(health.body.toString(), '{"ok":true}');
  const ready = await request('/readyz');
  assert.equal(ready.status, 200);
  assert.equal(ready.body.toString(), '{"ok":true}');
  failing.schema = true;
  const notReady = await request('/readyz');
  assert.equal(notReady.status, 503);
  assert.equal(notReady.body.toString(), '{"error":"schema_unavailable"}');
  assert.equal((await request('/healthz')).status, 200, 'liveness does not depend on the schema');
});

/* UI contract, kept until the browser tests of P2-2 can drive a real DOM. */
test('the host page exposes the controls the game actions need', () => {
  for (const id of [
    'pair',
    'playerCards',
    'startGame',
    'stopGame',
    'gameHistory',
    'questionSelect',
    'previous',
    'next',
    'start',
    'winners',
    'undo'
  ])
    has(html, `id="${id}"`);
});

test('the public scoreboard page exposes the pairing code form and score list elements', () => {
  for (const x of ['id="pairCode"', 'id="connect"', 'id="scoreList"']) has(board, x);
  assert.ok(!board.includes('id="secret"'), 'the scoreboard no longer asks for the room password (P3-3)');
});

test('responsive and accessible UI affordances exist', () => {
  for (const x of ['aria-live', 'class="mobile', 'class="skip', 'id="feedback"']) has(html, x);
  for (const x of ['prefers-reduced-motion', 'prefers-color-scheme', 'focus-visible', '@media (max-width: 650px)'])
    has(css, x);
});

test('the quiz editor, question stage and display controls are wired in the UI', () => {
  for (const id of [
    'quizzes',
    'quizEditor',
    'quizSelect',
    'currentQuestion',
    'newQuiz',
    'saveQuiz',
    'addQuestion',
    'quizList',
    'quizTitleInput',
    'quizLanguagePrimary',
    'quizLanguageSecondary',
    'displaySwitch',
    'displaySwitchNote',
    'displayLanguageGroup',
    'exportQuizzes',
    'importQuizzes',
    'importFile',
    'questionPreview',
    'questionPreviewLayout',
    'previewStage',
    'questionAnswer',
    'answerText',
    'answerAlt',
    'revealAnswer',
    'console',
    'gameMenu',
    'openMenu',
    'skipStandings'
  ])
    has(html, `id="${id}"`);
  for (const x of [
    'data-display-mode="scores"',
    'data-display-mode="question"',
    'data-display-language="primary"',
    'data-display-language="secondary"',
    'data-display-language="both"'
  ])
    has(html, x);
  for (const x of ['id="questionStage"', 'id="stageImage"', 'id="stagePrompt"', 'id="stagePromptAlt"']) has(board, x);
  for (const x of ['id="stageAnswer"', 'id="stageAnswerText"', 'id="stageAnswerAlt"']) has(board, x);
  for (const x of [
    'quiz-card',
    'question-stage',
    'image-drop',
    'console',
    'game-menu',
    'stage-prompt-alt',
    'question-preview',
    'preview-stage',
    'preview-toggle',
    'stage-answer',
    'question-answer',
    'answer-reveal'
  ])
    has(css, x);
});

test('presentation surfaces expose podium, confirmation and display tools', () => {
  for (const x of [
    'id="podium"',
    'id="confirmDialog"',
    'id="copyDisplay"',
    'id="pairScreen"',
    'id="pairCodeBox"',
    'id="roomTitle"',
    'id="returnToGame"'
  ])
    has(html, x);
  for (const x of [
    'id="title"',
    'id="fullscreen"',
    'id="standings"',
    'id="stageNumber"',
    'id="stageOptions"',
    'id="stageBackdrop"'
  ])
    has(board, x);
  // The big screen shows the question or the points, and nothing to operate.
  for (const x of ['<header', '<select', '<footer', 'id="podium"', 'live-chip'])
    assert.ok(!board.includes(x), `the public screen has no ${x}`);
  for (const x of ['.score-meter', '.standings', '.stage-backdrop']) has(css, x);
});

/* Schema and operations contract, kept until the Docker-based suites can
   behaviour-test it against a real PostgreSQL. */
test('database model covers rooms rounds players immutable score events and audit', () => {
  for (const x of [
    'CREATE TABLE rooms',
    'CREATE TABLE rounds',
    'CREATE TABLE players',
    'CREATE TABLE score_events',
    'event_type',
    'reverses_event_id',
    'idempotency_key',
    'CREATE TABLE audit_events'
  ])
    has(schema, x);
});

test('game and quiz model preserves legacy events and enforces a single active game and unique winners', () => {
  for (const x of [
    'CREATE TABLE games',
    'CREATE TABLE game_questions',
    'CREATE TABLE question_winners',
    'CREATE TABLE game_scans',
    'scan_mode',
    'CREATE TABLE question_exclusions',
    'one_active_game_per_room',
    'WHERE ended_at IS NULL',
    'PRIMARY KEY(question_id,player_id)',
    'legacy_points',
    'CREATE TABLE quiz_images',
    'CREATE TABLE quiz_questions',
    'question_count',
    'display_mode',
    'display_language',
    'prompt_alt',
    'CREATE TABLE answer_reveals',
    'language_primary'
  ])
    has(schema, x);
});

test('runtime role is least privileged', () => {
  for (const x of ['GRANT SELECT,INSERT,UPDATE,DELETE', 'REVOKE ALL ON ALL TABLES', 'GRANT USAGE,SELECT ON SEQUENCE'])
    has(schema, x);
  assert.ok(!/GRANT ALL/i.test(schema));
});

test('compose wiring keeps secrets out of the app environment', () => {
  for (const x of [
    'RUNTIME_DATABASE_URL',
    'privilege-test',
    'internal: true',
    'pgdata_v2',
    'schema-upgrade',
    'schema-upgrades'
  ])
    has(compose, x);
  assert.ok(!compose.includes('migrate:'));
  assert.ok(!compose.includes('/run/secrets/'));
});

test('feature matrix is non-empty and categorized', () => {
  // One JSON file per feature in test/features/ (was feature-matrix.json).
  const dir = 'test/features',
    files = fs.readdirSync(dir).filter(f => f.endsWith('.json'));
  assert.ok(files.length >= 8);
  for (const f of files) {
    const behaviors = JSON.parse(fs.readFileSync(`${dir}/${f}`, 'utf8'));
    assert.ok(Array.isArray(behaviors) && behaviors.length > 0, `${f} empty`);
  }
});
