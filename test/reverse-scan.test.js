'use strict';

const test = require('node:test'),
  assert = require('node:assert/strict'),
  crypto = require('node:crypto');
const { awardScan, removeWinner, removeExclusion, undoAward } = require('../lib/features/games/games.js');

function fixture(playerCount = 3) {
  const names = ['Alice', 'Bram', 'Charlie', 'Dana'];
  const players = names.slice(0, playerCount).map((name, index) => ({
    id: String.fromCharCode(97 + index),
    name,
    room_id: 'r',
    qr_hash: `qr-${String.fromCharCode(97 + index)}`,
    deleted_at: null,
    created_at: index + 1
  }));
  const state = { players, scans: [], exclusions: [], winners: [], clock: 0 };
  const next = () => ++state.clock;
  const client = {
    async query(sql, params = []) {
      if (sql.startsWith('SELECT 1 FROM game_scans WHERE room_id=$1 AND idempotency_key=$2')) {
        const found = state.scans.some(scan => scan.room_id === params[0] && scan.idempotency_key === params[1]);
        return { rows: found ? [{ one: 1 }] : [], rowCount: found ? 1 : 0 };
      }
      if (sql.startsWith('SELECT * FROM players WHERE room_id=$1 AND qr_hash=$2')) {
        const rows = state.players.filter(
          player => player.room_id === params[0] && player.qr_hash === params[1] && !player.deleted_at
        );
        return { rows, rowCount: rows.length };
      }
      if (sql.startsWith('SELECT scan_mode FROM game_scans WHERE question_id=$1')) {
        const rows = state.scans
          .filter(scan => scan.question_id === params[0])
          .sort((a, b) => a.created_at - b.created_at || a.idempotency_key.localeCompare(b.idempotency_key))
          .slice(0, 1)
          .map(scan => ({ scan_mode: scan.scan_mode }));
        return { rows, rowCount: rows.length };
      }
      if (sql.startsWith('SELECT 1 FROM question_winners WHERE question_id=$1 LIMIT 1')) {
        const found = state.winners.some(winner => winner.question_id === params[0]);
        return { rows: found ? [{ one: 1 }] : [], rowCount: found ? 1 : 0 };
      }
      if (sql.startsWith('SELECT id,player_id,idempotency_key,created_at FROM question_exclusions')) {
        const rows = state.exclusions
          .filter(exclusion => exclusion.question_id === params[0])
          .sort((a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id));
        return { rows, rowCount: rows.length };
      }
      if (sql.startsWith('SELECT id,name FROM players WHERE room_id=$1 AND deleted_at IS NULL')) {
        const rows = state.players
          .filter(player => player.room_id === params[0] && !player.deleted_at)
          .sort((a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id))
          .map(player => ({ id: player.id, name: player.name }));
        return { rows, rowCount: rows.length };
      }
      if (sql.startsWith('INSERT INTO game_scans')) {
        const row = {
          room_id: params[0],
          idempotency_key: params[1],
          question_id: params[2],
          player_id: params[3],
          scan_mode: params[4],
          created_at: next()
        };
        state.scans.push(row);
        return { rows: [row], rowCount: 1 };
      }
      if (sql.startsWith('INSERT INTO question_exclusions')) {
        const row = {
          id: `e${next()}`,
          room_id: params[0],
          question_id: params[1],
          player_id: params[2],
          idempotency_key: params[3],
          created_at: next()
        };
        state.exclusions.push(row);
        return { rows: [row], rowCount: 1 };
      }
      if (sql.startsWith('DELETE FROM question_winners WHERE question_id=$1 AND player_id=(SELECT')) {
        const candidates = state.winners
          .filter(winner => winner.question_id === params[0])
          .sort((a, b) => b.created_at - a.created_at || b.player_id.localeCompare(a.player_id));
        const row = candidates[0];
        if (row) state.winners = state.winners.filter(winner => winner !== row);
        return { rows: row ? [{ player_id: row.player_id }] : [], rowCount: row ? 1 : 0 };
      }
      if (sql.startsWith('DELETE FROM question_winners WHERE question_id=$1 AND player_id=$2')) {
        const before = state.winners.length;
        state.winners = state.winners.filter(
          winner => !(winner.question_id === params[0] && winner.player_id === params[1])
        );
        return {
          rows: before === state.winners.length ? [] : [{ player_id: params[1] }],
          rowCount: before === state.winners.length ? 0 : 1
        };
      }
      if (sql.startsWith('DELETE FROM question_winners WHERE question_id=$1')) {
        state.winners = state.winners.filter(winner => winner.question_id !== params[0]);
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('INSERT INTO question_winners(question_id,player_id) VALUES')) {
        if (state.winners.some(winner => winner.question_id === params[0] && winner.player_id === params[1]))
          return { rows: [], rowCount: 0 };
        const row = { question_id: params[0], player_id: params[1], created_at: next() };
        state.winners.push(row);
        return { rows: [{ player_id: row.player_id }], rowCount: 1 };
      }
      if (sql.startsWith('INSERT INTO question_winners(question_id,player_id) SELECT')) {
        for (const playerId of params[1])
          state.winners.push({ question_id: params[0], player_id: playerId, created_at: next() });
        return { rows: [], rowCount: params[1].length };
      }
      if (sql.startsWith('SELECT count(*) FROM question_winners')) {
        const count = state.winners.filter(winner => winner.question_id === params[0]).length;
        return { rows: [{ count }], rowCount: 1 };
      }
      if (sql.startsWith('DELETE FROM question_exclusions WHERE question_id=$1 AND player_id=$2')) {
        const before = state.exclusions.length;
        state.exclusions = state.exclusions.filter(
          exclusion => !(exclusion.question_id === params[0] && exclusion.player_id === params[1])
        );
        return {
          rows: before === state.exclusions.length ? [] : [{ id: params[1] }],
          rowCount: before === state.exclusions.length ? 0 : 1
        };
      }
      if (sql.startsWith('DELETE FROM question_exclusions WHERE id=(SELECT')) {
        const candidates = state.exclusions
          .filter(exclusion => exclusion.question_id === params[0])
          .sort((a, b) => b.created_at - a.created_at || b.id.localeCompare(a.id));
        const row = candidates[0];
        if (row) state.exclusions = state.exclusions.filter(exclusion => exclusion !== row);
        return { rows: row ? [{ id: row.id }] : [], rowCount: row ? 1 : 0 };
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    }
  };
  return {
    state,
    client,
    room: { id: 'r' },
    question: { id: 'q', points: 50 },
    sec: { hmac: value => value }
  };
}

function scan(f, code, scanMode = 'normal', idempotencyKey = crypto.randomUUID()) {
  return awardScan({
    c: f.client,
    room: f.room,
    question: f.question,
    m: { code, scanMode, idempotencyKey },
    sec: f.sec
  });
}

function scores(f) {
  const count = f.state.winners.length;
  return Object.fromEntries(
    f.state.players.map(player => [
      player.name,
      count && f.state.winners.some(winner => winner.player_id === player.id) ? 50 / count : 0
    ])
  );
}

function assertScores(f, expected) {
  const actual = scores(f);
  for (const [name, points] of Object.entries(expected))
    assert.ok(Math.abs(actual[name] - points) < 1e-9, `${name}: expected ${points}, got ${actual[name]}`);
}

function addPlayer(f, id, name) {
  f.state.players.push({
    id,
    name,
    room_id: 'r',
    qr_hash: `qr-${id}`,
    deleted_at: null,
    created_at: 100 + f.state.players.length
  });
}

test('normal scans retain their existing shared-pool behavior', async () => {
  const f = fixture();
  const first = await scan(f, 'qr-a');
  assert.equal(first.send.winnerCount, 1);
  assertScores(f, { Alice: 50, Bram: 0, Charlie: 0 });
  const second = await scan(f, 'qr-b');
  assert.equal(second.send.winnerCount, 2);
  assertScores(f, { Alice: 25, Bram: 25, Charlie: 0 });
});

test('reverse scans cumulatively exclude players, including current recipients', async () => {
  const f = fixture();
  const first = await scan(f, 'qr-a', 'reverse');
  assert.equal(first.send.mode, 'reverse');
  assert.equal(first.send.recipientCount, 2);
  assertScores(f, { Alice: 0, Bram: 25, Charlie: 25 });
  const second = await scan(f, 'qr-b', 'reverse');
  assert.equal(second.send.recipientCount, 1);
  assertScores(f, { Alice: 0, Bram: 0, Charlie: 50 });
  assert.deepEqual(
    f.state.exclusions.map(exclusion => exclusion.player_id),
    ['a', 'b']
  );
  assert.equal(f.state.scans.at(-1).scan_mode, 'reverse');
});

test('mode locks reject mixed and invalid modes without changing state', async () => {
  const normal = fixture();
  await scan(normal, 'qr-a');
  const before = JSON.stringify(normal.state);
  await assert.rejects(scan(normal, 'qr-b', 'reverse'), /scan_mode_locked/);
  await assert.rejects(scan(normal, 'qr-b', 'invalid'), /input/);
  assert.equal(JSON.stringify(normal.state), before);

  const reverse = fixture();
  await scan(reverse, 'qr-a', 'reverse');
  const reverseBefore = JSON.stringify(reverse.state);
  await assert.rejects(scan(reverse, 'qr-b', 'normal'), /scan_mode_locked/);
  assert.equal(JSON.stringify(reverse.state), reverseBefore);
});

test('zero-recipient reverse scans are atomic and their keys remain reusable', async () => {
  const f = fixture(1);
  const key = crypto.randomUUID();
  await assert.rejects(scan(f, 'qr-a', 'reverse', key), /no_recipients/);
  assert.equal(f.state.scans.length, 0);
  assert.equal(f.state.exclusions.length, 0);
  assert.equal(f.state.winners.length, 0);
  addPlayer(f, 'b', 'Bram');
  const result = await scan(f, 'qr-a', 'reverse', key);
  assert.equal(result.send.ok, true);
  assertScores(f, { Alice: 0, Bram: 50 });
});

test('undo and individual exclusion removal recalculate and clear correctly', async () => {
  const f = fixture();
  const firstKey = crypto.randomUUID();
  await scan(f, 'qr-a', 'reverse', firstKey);
  await scan(f, 'qr-b', 'reverse');
  assertScores(f, { Alice: 0, Bram: 0, Charlie: 50 });
  await undoAward({ c: f.client, room: f.room, question: f.question });
  assert.deepEqual(
    f.state.exclusions.map(exclusion => exclusion.player_id),
    ['a']
  );
  assertScores(f, { Alice: 0, Bram: 25, Charlie: 25 });
  await removeExclusion({ c: f.client, room: f.room, question: f.question, m: { playerId: 'a' } });
  assert.equal(f.state.exclusions.length, 0);
  assert.equal(f.state.winners.length, 0);
  assertScores(f, { Alice: 0, Bram: 0, Charlie: 0 });
  await assert.rejects(undoAward({ c: f.client, room: f.room, question: f.question }), /nothing/);
  await assert.rejects(scan(f, 'qr-a', 'reverse', firstKey), /duplicate_request/);
  await scan(f, 'qr-a', 'reverse');
  assertScores(f, { Alice: 0, Bram: 25, Charlie: 25 });

  const individual = fixture();
  await scan(individual, 'qr-a', 'reverse');
  await scan(individual, 'qr-b', 'reverse');
  await removeExclusion({
    c: individual.client,
    room: individual.room,
    question: individual.question,
    m: { playerId: 'a' }
  });
  assert.deepEqual(
    individual.state.exclusions.map(exclusion => exclusion.player_id),
    ['b']
  );
  assertScores(individual, { Alice: 25, Bram: 0, Charlie: 25 });
  await removeExclusion({
    c: individual.client,
    room: individual.room,
    question: individual.question,
    m: { playerId: 'b' }
  });
  assert.equal(individual.state.winners.length, 0);
  await assert.rejects(
    removeExclusion({
      c: individual.client,
      room: individual.room,
      question: individual.question,
      m: { playerId: 'b' }
    }),
    /nothing/
  );
});

test('normal corrections and legacy winner-only rows remain protected', async () => {
  const f = fixture();
  await scan(f, 'qr-a');
  await scan(f, 'qr-b');
  await removeWinner({ c: f.client, question: f.question, m: { playerId: 'a' } });
  assert.deepEqual(
    f.state.winners.map(winner => winner.player_id),
    ['b']
  );
  await undoAward({ c: f.client, room: f.room, question: f.question });
  assert.equal(f.state.winners.length, 0);
  await assert.rejects(scan(f, 'qr-c', 'reverse'), /scan_mode_locked/);

  const legacy = fixture();
  legacy.state.winners.push({ question_id: 'q', player_id: 'a', created_at: 1 });
  await assert.rejects(scan(legacy, 'qr-b', 'reverse'), /scan_mode_locked/);
  await scan(legacy, 'qr-b');
  assert.equal(legacy.state.winners.length, 2);
});

test('roster changes apply at the next reverse recalculation', async () => {
  const f = fixture();
  await scan(f, 'qr-a', 'reverse');
  addPlayer(f, 'd', 'Dana');
  assert.deepEqual(f.state.winners.map(winner => winner.player_id).sort(), ['b', 'c']);
  await scan(f, 'qr-b', 'reverse');
  assert.deepEqual(f.state.winners.map(winner => winner.player_id).sort(), ['c', 'd']);
  f.state.players.find(player => player.id === 'c').deleted_at = 200;
  await removeExclusion({ c: f.client, room: f.room, question: f.question, m: { playerId: 'a' } });
  assert.deepEqual(f.state.winners.map(winner => winner.player_id).sort(), ['a', 'd']);
});
