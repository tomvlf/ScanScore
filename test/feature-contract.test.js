'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs');
const { serverSource } = require('./helper-source.js');
const server = serverSource(),
  html = fs.readFileSync('public/index.html', 'utf8'),
  board = fs.readFileSync('public/scoreboard.html', 'utf8'),
  css = fs.readFileSync('public/app.css', 'utf8'),
  scores = fs.readFileSync('public/scores.js', 'utf8'),
  compose = fs.readFileSync('compose.yml', 'utf8'),
  schema = fs.readFileSync('postgres-init/003-schema.sql', 'utf8');
const has = (s, x) => assert.ok(s.includes(x), `Expected ${x}`);
test('all server actions have a UI trigger', () => {
  for (const x of [
    'player.add',
    'player.remove',
    'game.start',
    'game.stop',
    'game.select',
    'question.select',
    'question.next',
    'scan.award',
    'winner.remove',
    'award.undo'
  ])
    has(server, `m.type === '${x}'`);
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
test('authentication roles and public display exist', () => {
  for (const x of ["['host', 'display']", 'socket_tickets', 'host_sessions', 'auth.ok']) has(server, x);
  for (const x of ['id="roomName"', 'id="secret"', 'id="connect"', 'id="scoreList"']) has(board, x);
});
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
test('game model preserves legacy events and enforces a single active game and unique winners', () => {
  for (const x of [
    'CREATE TABLE games',
    'CREATE TABLE game_questions',
    'CREATE TABLE question_winners',
    'CREATE TABLE game_scans',
    'one_active_game_per_room',
    'WHERE ended_at IS NULL',
    'PRIMARY KEY(question_id,player_id)',
    'legacy_points'
  ])
    has(schema, x);
});
test('runtime role is least privileged', () => {
  for (const x of ['GRANT SELECT,INSERT,UPDATE,DELETE', 'REVOKE ALL ON ALL TABLES', 'GRANT USAGE,SELECT ON SEQUENCE'])
    has(schema, x);
  assert.ok(!/GRANT ALL/i.test(schema));
});
test('websocket and browser security controls are present', () => {
  for (const x of [
    'maxPayload: 16384',
    'perMessageDeflate: false',
    'Content-Security-Policy',
    'X-Content-Type-Options',
    'Strict-Transport-Security',
    'origins.includes',
    'timingSafeEqual'
  ])
    has(server, x);
});
test('operations and environment variable isolation are wired', () => {
  for (const x of ['DATABASE_URL', 'SECRET_PEPPER', 'QR_ENCRYPTION_KEY', '/healthz', '/readyz']) has(server, x);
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
test('responsive and accessible UI affordances exist', () => {
  for (const x of ['aria-live', 'class="mobile', 'class="skip', 'id="feedback"']) has(html, x);
  for (const x of ['prefers-reduced-motion', 'prefers-color-scheme', 'focus-visible', '@media (max-width: 650px)'])
    has(css, x);
});
test('quiz builder, image uploads and public question view are wired', () => {
  for (const x of [
    "'/api/images'",
    "'/api/quizzes'",
    "'/api/quizzes/import'",
    "'/api/quizzes/export'",
    'quiz_images',
    'quiz_questions',
    'question_count',
    'quiz_finished',
    'scanscore-quiz-export'
  ])
    has(server, x);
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
    'previewStage'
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
  for (const x of [
    'quiz-card',
    'question-stage',
    'image-drop',
    'display-switch',
    'stage-prompt-alt',
    'question-preview',
    'preview-stage',
    'preview-toggle'
  ])
    has(css, x);
  for (const x of [
    "m.type === 'display.mode'",
    "m.type === 'display.language'",
    'display_mode',
    'display_language',
    'displayMode',
    'displayLanguage',
    'prompt_alt',
    'language_primary'
  ])
    has(server, x);
});
test('feature matrix is non-empty and categorized', () => {
  const m = JSON.parse(fs.readFileSync('test/feature-matrix.json'));
  assert.ok(Object.keys(m).length >= 8);
  for (const [k, v] of Object.entries(m)) assert.ok(v.length > 0, `${k} empty`);
});
test('presentation surfaces expose podium, confirmation and display tools', () => {
  for (const x of ['id="podium"', 'id="confirmDialog"', 'id="copyDisplay"', 'id="roomTitle"', 'id="returnToGame"'])
    has(html, x);
  for (const x of [
    'id="podium"',
    'id="fullscreen"',
    'id="boardEmpty"',
    'id="footerInfo"',
    'id="boardHeadline"',
    'id="stageFooter"',
    'id="stageBackdrop"'
  ])
    has(board, x);
  for (const x of ['renderPodium', 'score-meter']) has(scores, x);
  for (const x of ['.score-meter', '.board.mode-question', '.stage-backdrop']) has(css, x);
});
