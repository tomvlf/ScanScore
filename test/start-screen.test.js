'use strict';

/* The start screen: players, quiz and big screen in three rows, and what the
   host sees when a big screen connects. */

const test = require('node:test'),
  assert = require('node:assert/strict');
const { host } = require('./helper-host.js');

const quiz = (id, title, points) => ({
  id,
  title,
  questions: points.map((value, index) => ({ id: `${id}${index}`, ordinal: index + 1, points: value }))
});
const idle = { activeGameId: null, game: null, quizzes: [quiz('a', 'Dieren', [10, 20]), quiz('b', 'Sport', [5])] };

test('the start screen tells which of the three things are ready', () => {
  const app = host({ ...idle, players: [] });
  const ready = row => app.$(row).classList.contains('ready');
  assert.match(app.$('#startPlayers').textContent, /^Nog geen spelers/);
  assert.equal(ready('#startPlayersRow'), false);
  app.show({ players: [{ id: 'a', name: 'Alice', score: 0 }] });
  assert.equal(app.$('#startPlayers').textContent, '1 speler klaar');
  assert.equal(ready('#startPlayersRow'), true);
  assert.equal(ready('#startScreenRow'), false);
  app.run('screensChanged(1)');
  assert.equal(ready('#startScreenRow'), true);
  assert.equal(app.$('#startScreen').textContent, 'Nog een');
});

test('the first quiz is chosen in advance, and a quick game stays chosen', async () => {
  const app = host(idle);
  assert.equal(app.$('#quizSelect').value, 'a');
  assert.equal(app.$('#startGameLabel').textContent, 'Quiz starten');
  assert.equal(app.$('#pointsField').classList.contains('hidden'), true);
  app.$('#quizSelect').value = 'b';
  app.$('#quizSelect').onchange();
  app.show({ revision: 2 });
  assert.equal(app.$('#quizSelect').value, 'b', 'a new state keeps the choice');
  app.$('#quizSelect').value = '';
  app.$('#quizSelect').onchange();
  app.show({ revision: 3 });
  assert.equal(app.$('#quizSelect').value, '');
  assert.equal(app.$('#startGameLabel').textContent, 'Spel starten');
  assert.equal(app.$('#pointsField').classList.contains('hidden'), false);
});

test('a quiz without questions is not chosen in advance', () => {
  const app = host({ ...idle, quizzes: [quiz('leeg', 'Leeg', []), quiz('b', 'Sport', [5])] });
  assert.equal(app.$('#quizSelect').value, 'b');
});

test('the console warns when no big screen is connected', () => {
  const app = host();
  assert.equal(app.$('#tvState').textContent, 'Groot scherm: vraag', 'unknown is not reported as disconnected');
  app.run('screensChanged(0)');
  assert.equal(app.$('#tvState').textContent, 'Groot scherm: niet verbonden');
  app.run('screensChanged(1)');
  assert.equal(app.$('#tvState').textContent, 'Groot scherm: vraag');
});

test('the big screen dialog closes when a screen arrives, not when one leaves', () => {
  const app = host(idle);
  const dialog = app.$('#screenDialog');
  let closed = 0;
  Object.assign(dialog, { open: true, close: () => closed++ });
  app.run('screensChanged(1)');
  assert.equal(closed, 0, 'the first count is no news');
  app.run('screensChanged(0)');
  assert.equal(closed, 0);
  app.run('screensChanged(1)');
  assert.equal(closed, 1);
});
