'use strict';

/* The round on the host's play page: one button that reveals the answer, shows
   the standings and goes to the next question, while the public screen follows.
   The step comes from the server state only. */

const test = require('node:test'),
  assert = require('node:assert/strict');
const { host, question } = require('./helper-host.js');

test('one button leads a whole round and the public screen follows', async () => {
  const app = host();
  const { game } = app;
  assert.equal(app.button(), 'Toon antwoord');
  assert.equal(app.$('#tvState').textContent, 'Groot scherm: vraag');
  assert.deepEqual(await app.press(), ['answer.reveal true']);

  const revealed = [question(1, { answerRevealed: true }), question(2)];
  app.show({ game: { ...game, questions: revealed } });
  assert.equal(app.button(), 'Toon stand');
  assert.equal(app.$('#skipStandings').classList.contains('hidden'), false);
  assert.deepEqual(await app.press(), ['display.mode scores']);

  app.show({ displayMode: 'scores' });
  assert.equal(app.button(), 'Volgende vraag');
  assert.equal(app.$('#skipStandings').classList.contains('hidden'), true);
  assert.deepEqual(
    await app.press(),
    ['question.next', 'display.mode question'],
    'the next question appears by itself'
  );
});

test('the last question ends the quiz after the standings and cannot skip them', async () => {
  const app = host();
  const last = { ...app.game, question: 2, questions: [question(1), question(2, { answerRevealed: true })] };
  app.show({ game: last });
  assert.equal(app.button(), 'Toon stand');
  assert.equal(app.$('#skipStandings').classList.contains('hidden'), true);
  app.show({ displayMode: 'scores' });
  assert.equal(app.button(), 'Quiz afronden');
  assert.deepEqual(await app.press(), ['game.stop']);
  assert.equal(app.answers.length, 1, 'ending the quiz asks for confirmation');
});

test('an open question behind the standings is shown before its answer', async () => {
  const app = host({ displayMode: 'scores' });
  assert.equal(app.button(), 'Toon vraag');
  assert.deepEqual(await app.press(), ['display.mode question']);
});

test('a question without an answer goes straight to the standings', () => {
  const app = host();
  app.show({ game: { ...app.game, questions: [question(1, { answer: null }), question(2)] } });
  assert.equal(app.button(), 'Toon stand');
});

test('a quick game only has the next question', async () => {
  const app = host({ game: { id: 'g', question: 1, questions: [{ id: 'q1', ordinal: 1, points: 50, winners: [] }] } });
  assert.equal(app.button(), 'Volgende vraag');
  assert.equal(app.$('#tvState').textContent, 'Groot scherm: stand');
  assert.equal(app.$('#displaySwitch').classList.contains('hidden'), true);
  assert.deepEqual(await app.press(), ['question.next']);
});

test('a double tap does not skip a step', async () => {
  const app = host();
  assert.equal((await app.press()).length, 1);
  app.show({ game: { ...app.game, questions: [question(1, { answerRevealed: true }), question(2)] } });
  app.clock.now += 200;
  app.$('#next').onclick();
  assert.equal(app.messages.length, 1, 'the second tap sent nothing');
  app.clock.now += 400;
  app.$('#next').onclick();
  assert.equal(app.messages.length, 2);
});

test('the space bar presses the button unless something else has the focus', () => {
  const app = host();
  let pressed = 0;
  app.$('#next').onclick = () => pressed++;
  const event = (extra = {}) => ({ key: ' ', preventDefault() {}, target: { closest: () => null }, ...extra });
  app.key(event());
  assert.equal(pressed, 1);
  app.key(event({ repeat: true }));
  app.key(event({ target: { closest: () => ({}) } }));
  app.key(event({ key: 'a' }));
  app.show({ activeGameId: null });
  app.key(event());
  assert.equal(pressed, 1);
});

test('the host sees the right choice at once and the latest winner first', () => {
  const app = host();
  const winners = [
    { playerId: 'a', points: 5 },
    { playerId: 'b', points: 5 }
  ];
  app.show({ game: { ...app.game, questions: [question(1, { winners }), question(2)] } });
  assert.match(app.$('#questionOptions').innerHTML, /<li class="correct"><span>2<\/span> Blauw/);
  assert.equal(app.$('#questionAnswer').classList.contains('hidden'), true, 'the answer is not repeated');
  assert.equal(app.$('#poolInfo').textContent, '2 winnaars · 5 punten elk');
  assert.equal(app.$('#winnerNames').textContent, 'Bram, Alice');
  app.show({ game: { ...app.game, questions: [question(1, { answer: 'Groen' }), question(2)] } });
  assert.equal(app.$('#answerText').textContent, 'Groen');
  assert.equal(app.$('#questionAnswer').classList.contains('hidden'), false);
});

test('the play page opens the running game when this device still shows an older one', () => {
  const app = host();
  app.messages.length = 0;
  app.show({ activeGameId: 'new' });
  app.show({ revision: 2 });
  assert.deepEqual(app.messages, [{ type: 'game.select', gameId: null }], 'asked once');
  app.$('#play').classList.remove('active');
  app.show({ activeGameId: 'newer' });
  assert.equal(app.messages.length, 1, 'the scores page may keep showing an older game');
});

test('the console only takes over the screen while a game runs on the play page', () => {
  const app = host();
  const playing = () => app.document.body.classList.contains('playing');
  assert.equal(playing(), true);
  assert.match(app.$('#feedback').innerHTML, /Vraag 1/, 'no stale "start a game first"');
  app.show({ activeGameId: null });
  assert.equal(playing(), false);
  assert.equal(app.$('#gameForm').classList.contains('hidden'), false);
});

/* Two rounds of two questions. */
const rounds = (current, extra = {}) => ({
  id: 'g',
  question: current,
  questionCount: 4,
  questions: [1, 2, 3, 4].map(n =>
    question(n, { answerRevealed: true, roundTitle: { 1: 'Film', 3: 'Muziek' }[n] || null, ...extra })
  )
});

test('a round opens with its theme, then the question', async () => {
  const app = host({ displayMode: 'round', game: rounds(1, { answerRevealed: false }) });
  assert.equal(app.button(), 'Toon vraag');
  assert.equal(app.$('#tvState').textContent, 'Groot scherm: rondethema');
  assert.equal(app.$('#playTitle').textContent, 'Ronde 1 · Vraag 1 van 4');
  assert.deepEqual(await app.press(), ['display.mode question']);
});

const scored = [
  { id: 'a', name: 'Alice', score: 10 },
  { id: 'b', name: 'Bram', score: 0 }
];

test('the last question of a round leads to the standings, the podium and the next round', async () => {
  const app = host({ game: rounds(1), players: scored });
  app.show({ displayMode: 'scores' });
  assert.equal(app.button(), 'Volgende vraag', 'not yet the last question of the round');

  app.show({ displayMode: 'question', game: rounds(2) });
  assert.equal(app.button(), 'Toon stand');
  assert.deepEqual(await app.press(), ['display.mode scores']);
  app.show({ displayMode: 'scores' });
  assert.equal(app.button(), 'Toon podium');
  assert.equal(app.$('#skipStandings').textContent, 'Podium overslaan');
  assert.deepEqual(await app.press(), ['display.mode podium']);
  app.show({ displayMode: 'podium' });
  assert.equal(app.button(), 'Volgende ronde');
  assert.equal(app.$('#skipStandings').classList.contains('hidden'), true);
  assert.deepEqual(await app.press(), ['question.next'], 'the server shows the theme of the next round itself');
});

test('skipping goes one step further: from the question to the podium, from there to the next round', () => {
  const app = host({ game: rounds(2), players: scored });
  const skip = () => {
    app.messages.length = 0;
    app.$('#skipStandings').onclick();
    return app.messages.map(message => [message.type, message.mode].filter(Boolean).join(' '));
  };
  assert.equal(app.$('#skipStandings').textContent, 'Stand overslaan');
  assert.deepEqual(skip(), ['display.mode podium']);
  app.show({ displayMode: 'scores' });
  assert.deepEqual(skip(), ['question.next']);
});

test('a round without any points has no podium', () => {
  const app = host({ game: rounds(2), players: scored.map(player => ({ ...player, score: 0 })) });
  assert.equal(app.button(), 'Toon stand');
  app.show({ displayMode: 'scores' });
  assert.equal(app.button(), 'Volgende ronde');
});

test('a quiz with rounds ends on the podium', () => {
  const app = host({ game: rounds(4), players: scored });
  assert.equal(app.button(), 'Toon stand');
  app.show({ displayMode: 'scores' });
  assert.equal(app.button(), 'Toon podium');
  assert.equal(app.$('#skipStandings').classList.contains('hidden'), true, 'the final podium is not skipped');
  app.show({ displayMode: 'podium' });
  assert.equal(app.button(), 'Quiz afronden');
});

test('the console shows the theme, the standings and the podium while the big screen does', () => {
  const winners = [{ playerId: 'a', points: 10 }];
  const players = [
    { id: 'a', name: 'Alice', score: 10 },
    { id: 'b', name: 'Bram', score: 0 }
  ];
  const app = host({ displayMode: 'round', game: rounds(2, { winners, roundImageId: 'img' }), players });
  const visible = () =>
    ['#currentQuestion', '#consoleBoard', '#boardRound', '#boardStandings', '#boardPodium'].filter(
      id => !app.$(id).classList.contains('hidden')
    );
  assert.deepEqual(visible().slice(0, 2), ['#consoleBoard', '#boardRound']);
  assert.equal(app.$('#boardRoundNumber').textContent, 'Ronde 1 van 2');
  assert.equal(app.$('#boardRoundTitle').textContent, 'Film');
  assert.equal(app.$('#boardRoundImage').src, '/api/images/img');

  app.show({ displayMode: 'scores' });
  assert.deepEqual(visible(), ['#consoleBoard', '#boardStandings']);
  assert.match(app.$('#boardStandings').innerHTML, /class="leader"[\s\S]*Alice[\s\S]*\+10[\s\S]*Bram/);

  app.show({ displayMode: 'podium' });
  assert.deepEqual(visible(), ['#consoleBoard', '#boardPodium']);
  assert.equal(app.$('#boardTitle').textContent, 'Top 3 na ronde 1');
  assert.match(app.$('#boardPodium').innerHTML, /step-1[\s\S]*Alice/);

  app.show({ displayMode: 'question' });
  assert.equal(app.$('#consoleBoard').classList.contains('hidden'), true);
  assert.equal(app.$('#currentQuestion').classList.contains('hidden'), false);
});

test('the console follows the big screen when there is no podium or no player to show', () => {
  const app = host({ displayMode: 'podium' });
  assert.equal(app.$('#boardStandings').classList.contains('hidden'), false, 'no points yet: the standings');
  app.show({ players: [] });
  assert.equal(app.$('#consoleBoard').classList.contains('hidden'), true);
  assert.equal(app.$('#currentQuestion').classList.contains('hidden'), false);
});

test('the console counts down while the question is on the big screen', () => {
  const app = host();
  const timer = app.$('#consoleTimer');
  const timed = (extra = {}, elapsed = 15) => ({
    ...app.game,
    questionElapsed: elapsed,
    questions: [question(1, { timeLimit: 60, ...extra }), question(2)]
  });
  const hidden = () => timer.classList.contains('hidden');
  assert.equal(hidden(), true, 'no limit, no timer');
  app.show({ game: timed() });
  assert.deepEqual([hidden(), timer.textContent, timer.classList.contains('ending')], [false, '0:45', false]);
  app.clock.now += 37000;
  app.run('render()');
  assert.deepEqual([timer.textContent, timer.classList.contains('ending')], ['0:08', true]);
  app.clock.now += 60000;
  app.run('render()');
  assert.equal(timer.textContent, '0:00', 'it stops at zero');
  assert.equal(app.messages.length, 0, 'and nothing happens by itself');
  app.show({ game: timed({ answerRevealed: true }) });
  assert.equal(hidden(), true, 'the answer ends the timer');
  app.show({ game: timed({}, null) });
  assert.equal(hidden(), true, 'the question was not on the big screen yet');
  app.show({ game: timed(), displayMode: 'scores' });
  assert.equal(hidden(), true);
});
