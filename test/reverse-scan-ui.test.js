'use strict';

const test = require('node:test'),
  assert = require('node:assert/strict');
const { host, question } = require('./helper-host.js');

test('reverse mode renders exclusions and read-only recipient points', () => {
  const app = host();
  const winners = [{ playerId: 'b', points: 10 }];
  const exclusions = [{ playerId: 'a', name: 'Alice', deleted: false }];
  app.show({
    game: {
      ...app.game,
      questions: [question(1, { winners, scanMode: 'reverse', scanLocked: true, exclusions }), question(2)]
    }
  });
  assert.equal(app.$('#winnerHeading').textContent, 'Uitgesloten');
  assert.equal(String(app.$('#winnerCount').textContent), '1');
  assert.match(app.$('#poolInfo').textContent, /1 ontvanger/);
  assert.match(app.$('#winners').innerHTML, /data-remove-exclusion="a"/);
  assert.match(app.$('#recipientPlayers').innerHTML, /Bram/);
  assert.match(app.$('#recipientPlayers').innerHTML, /10/);
  assert.equal(app.$('#undo').disabled, false);
  assert.equal(app.$('#reversePlayers').classList.contains('hidden'), false);
});

test('scan mode is sticky, resets on question change, and follows a locked server mode', () => {
  const app = host();
  app.run('scoringScanMode = "reverse"');
  app.show({});
  assert.equal(app.run('scoringScanMode'), 'reverse');

  app.show({ game: { ...app.game, question: 2, questions: [question(1), question(2)] } });
  assert.equal(app.run('scoringScanMode'), 'normal');

  app.show({
    game: {
      ...app.game,
      question: 1,
      questions: [question(1, { scanMode: 'reverse', scanLocked: true }), question(2)]
    }
  });
  assert.equal(app.run('scoringScanMode'), 'reverse');
});
