'use strict';

/* WebSocket action table: every action declares its protection as data —
   { type, roles, scope: 'room' | 'question', run } — plus an optional readOnly
   flag for actions that only read state (game.select). The dispatcher
   (dispatcher.js) enforces the roles and keeps the transaction, the room
   lock, the revision bump, the audit event and the broadcast in one place;
   each run() implements only its own action.

   run(ctx) receives { c, room, ws, m, reqId, pool, sec, store, display,
   config }, plus game and question for scope 'question' actions, and may
   return { send } to send a message after commit, or { rollback: true, send }
   to roll back and answer immediately (a rejected scan sends scan.result).
   Throwing Error('<reason>') rejects the action with a known error code.

   The '*' entry is the fallback for unknown action types: it keeps the old
   error precedence (role check, then game/question validation, then
   'action'). P4-2 moves the run() implementations into the features/ lanes. */

const { txt, integer, validUuid } = require('../core/util.js');

/* --- room scope --------------------------------------------------------- */

async function addPlayer({ c, room, m, sec }) {
  const name = txt(m.name, 60),
    code = txt(m.code, 256),
    kind = ['person', 'team'].includes(m.playerType) ? m.playerType : null;
  if (!name || !code || !kind) throw Error('input');
  await c.query('INSERT INTO players(room_id,name,kind,qr_hash,qr_ciphertext) VALUES($1,$2,$3,$4,$5)', [
    room.id,
    name,
    kind,
    sec.hmac(code),
    sec.encQr(code)
  ]);
}

async function removePlayer({ c, room, m }) {
  if (
    !(
      await c.query(
        'UPDATE players SET deleted_at=clock_timestamp() WHERE room_id=$1 AND id=$2 AND deleted_at IS NULL',
        [room.id, m.playerId]
      )
    ).rowCount
  )
    throw Error('player');
}

async function setDisplayMode({ c, room, m, sec, display }) {
  const mode = ['scores', 'question'].includes(m.mode) ? m.mode : null;
  if (!mode) throw Error('mode');
  await c.query('SAVEPOINT display_mode');
  try {
    await c.query('UPDATE rooms SET display_mode=$1 WHERE id=$2', [mode, room.id]);
    await c.query('RELEASE SAVEPOINT display_mode');
  } catch (error) {
    await c.query('ROLLBACK TO SAVEPOINT display_mode');
    await c.query('RELEASE SAVEPOINT display_mode');
    if (error.code !== '42703') throw error;
    sec.log('warning', 'display_mode_column_missing', { roomId: room.id });
  }
  display.modes.set(room.id, mode);
}

async function setDisplayLanguage({ c, room, m, sec, display }) {
  const language = ['primary', 'secondary', 'both'].includes(m.language) ? m.language : null;
  if (!language) throw Error('language');
  await c.query('SAVEPOINT display_language');
  try {
    await c.query('UPDATE rooms SET display_language=$1 WHERE id=$2', [language, room.id]);
    await c.query('RELEASE SAVEPOINT display_language');
  } catch (error) {
    await c.query('ROLLBACK TO SAVEPOINT display_language');
    await c.query('RELEASE SAVEPOINT display_language');
    if (error.code !== '42703') throw error;
    sec.log('warning', 'display_language_column_missing', { roomId: room.id });
  }
  display.languages.set(room.id, language);
}

async function startGame({ c, room, ws, m }) {
  const quizId = m.quizId === undefined || m.quizId === null || m.quizId === '' ? null : m.quizId;
  const points = integer(m.pointsPerQuestion, 1, 1000000);
  let quiz = null,
    quizQuestions = [];
  if (quizId !== null) {
    if (!validUuid(quizId)) throw Error('quiz');
    quiz = (
      await c.query('SELECT id,title,language_primary,language_secondary FROM quizzes WHERE room_id=$1 AND id=$2', [
        room.id,
        quizId
      ])
    ).rows[0];
    if (!quiz) throw Error('quiz');
    quizQuestions = (
      await c.query(
        'SELECT prompt,prompt_alt,points,layout,image_id FROM quiz_questions WHERE quiz_id=$1 ORDER BY ordinal',
        [quizId]
      )
    ).rows;
    if (!quizQuestions.length) throw Error('quiz_empty');
  } else if (points === null) throw Error('input');
  if ((await c.query('SELECT 1 FROM games WHERE room_id=$1 AND ended_at IS NULL', [room.id])).rowCount)
    throw Error('game_running');
  if (quiz) {
    const game = (
      await c.query(
        'INSERT INTO games(room_id,points_per_question,quiz_id,quiz_title,language_primary,language_secondary,question_count) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id',
        [
          room.id,
          quizQuestions[0].points,
          quiz.id,
          quiz.title,
          quiz.language_primary,
          quiz.language_secondary,
          quizQuestions.length
        ]
      )
    ).rows[0];
    for (let i = 0; i < quizQuestions.length; i++)
      await c.query(
        'INSERT INTO game_questions(game_id,ordinal,points,label,prompt,prompt_alt,layout,image_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
        [
          game.id,
          i + 1,
          quizQuestions[i].points,
          'Vraag ' + (i + 1),
          quizQuestions[i].prompt,
          quizQuestions[i].prompt_alt,
          quizQuestions[i].layout,
          quizQuestions[i].image_id
        ]
      );
    ws.gameId = game.id;
  } else {
    const game = (
      await c.query('INSERT INTO games(room_id,points_per_question) VALUES($1,$2) RETURNING id', [room.id, points])
    ).rows[0];
    await c.query('INSERT INTO game_questions(game_id,ordinal,points) VALUES($1,$2,$3)', [game.id, 1, points]);
    ws.gameId = game.id;
  }
}

/* --- question scope ----------------------------------------------------- */

async function stopGame({ c, game }) {
  await c.query('UPDATE games SET ended_at=clock_timestamp() WHERE id=$1', [game.id]);
}

async function nextQuestion({ c, game }) {
  if (game.question_count && game.current_question >= game.question_count) throw Error('quiz_finished');
  const next = integer(game.current_question + 1, 1, 10000);
  if (next === null) throw Error('question_limit');
  await c.query(
    'INSERT INTO game_questions(game_id,ordinal,points) VALUES($1,$2,$3) ON CONFLICT(game_id,ordinal) DO NOTHING',
    [game.id, next, game.points_per_question]
  );
  await c.query('UPDATE games SET current_question=$1 WHERE id=$2', [next, game.id]);
}

async function selectQuestion({ c, game, m }) {
  if (
    !(await c.query('SELECT 1 FROM game_questions WHERE game_id=$1 AND id=$2', [game.id, m.targetQuestionId])).rowCount
  )
    throw Error('question');
  await c.query('UPDATE games SET current_question=(SELECT ordinal FROM game_questions WHERE id=$1) WHERE id=$2', [
    m.targetQuestionId,
    game.id
  ]);
}

async function awardScan({ c, room, question, m, sec }) {
  const code = txt(m.code, 256),
    key = m.idempotencyKey;
  if (!code || typeof key !== 'string' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(key))
    throw Error('input');
  if ((await c.query('SELECT 1 FROM game_scans WHERE room_id=$1 AND idempotency_key=$2', [room.id, key])).rowCount)
    throw Error('duplicate_request');
  const p = (
    await c.query('SELECT * FROM players WHERE room_id=$1 AND qr_hash=$2 AND deleted_at IS NULL', [
      room.id,
      sec.hmac(code)
    ])
  ).rows[0];
  if (!p) return { rollback: true, send: { type: 'scan.result', ok: false, code: 'unknown' } };
  if (
    !(
      await c.query(
        'INSERT INTO question_winners(question_id,player_id) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING player_id',
        [question.id, p.id]
      )
    ).rowCount
  )
    return { rollback: true, send: { type: 'scan.result', ok: false, code: 'duplicate' } };
  await c.query('INSERT INTO game_scans(room_id,idempotency_key,question_id,player_id) VALUES($1,$2,$3,$4)', [
    room.id,
    key,
    question.id,
    p.id
  ]);
  const count = Number(
    (await c.query('SELECT count(*) FROM question_winners WHERE question_id=$1', [question.id])).rows[0].count
  );
  return { send: { type: 'scan.result', ok: true, name: p.name, points: question.points / count, winnerCount: count } };
}

async function removeWinner({ c, question, m }) {
  const removed = await c.query(
    'DELETE FROM question_winners WHERE question_id=$1 AND player_id=$2 RETURNING player_id',
    [question.id, m.playerId]
  );
  if (!removed.rowCount) throw Error('nothing');
}

async function undoAward({ c, question }) {
  const removed = await c.query(
    'DELETE FROM question_winners WHERE question_id=$1 AND player_id=(SELECT player_id FROM question_winners WHERE question_id=$1 ORDER BY created_at DESC,player_id DESC LIMIT 1) RETURNING player_id',
    [question.id]
  );
  if (!removed.rowCount) throw Error('nothing');
}

/* --- read-only ---------------------------------------------------------- */

/* game.select is read-only and intentionally available to both host and
   display roles so the public scoreboard can browse game history. It runs
   outside the action transaction and sends its own state snapshot. */
async function selectGame({ ws, m, pool, store }) {
  const c = await pool.connect();
  try {
    if (
      m.gameId !== null &&
      !(await c.query('SELECT 1 FROM games WHERE room_id=$1 AND id=$2', [ws.room.id, m.gameId])).rowCount
    )
      throw Error('game');
    ws.gameId = m.gameId;
    ws.send(JSON.stringify({ type: 'state', state: await store.state(c, ws.roomSlug, ws.gameId, ws.role === 'host') }));
  } finally {
    c.release();
  }
}

/* Fallback for unknown action types: keeps the old error precedence — the
   role check, then the game/question validation, then 'action'. */
async function unknownAction() {
  throw Error('action');
}

const actions = [
  { type: 'game.select', roles: ['host', 'display'], scope: 'room', readOnly: true, run: selectGame },
  { type: 'player.add', roles: ['host'], scope: 'room', run: addPlayer },
  { type: 'player.remove', roles: ['host'], scope: 'room', run: removePlayer },
  { type: 'display.mode', roles: ['host'], scope: 'room', run: setDisplayMode },
  { type: 'display.language', roles: ['host'], scope: 'room', run: setDisplayLanguage },
  { type: 'game.start', roles: ['host'], scope: 'room', run: startGame },
  { type: 'game.stop', roles: ['host'], scope: 'question', run: stopGame },
  { type: 'question.next', roles: ['host'], scope: 'question', run: nextQuestion },
  { type: 'question.select', roles: ['host'], scope: 'question', run: selectQuestion },
  { type: 'scan.award', roles: ['host'], scope: 'question', run: awardScan },
  { type: 'winner.remove', roles: ['host'], scope: 'question', run: removeWinner },
  { type: 'award.undo', roles: ['host'], scope: 'question', run: undoAward },
  { type: '*', roles: ['host'], scope: 'question', run: unknownAction }
];

module.exports = { actions };
