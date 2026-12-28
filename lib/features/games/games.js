'use strict';

/* Game feature (P4-2 lane C): the game, question, scan, winner and answer
   reveal WebSocket action run-functions, moved out of lib/ws/actions.js. The action
   declarations stay as data in lib/ws/actions.js; the dispatcher in lib/ws/
   keeps the transaction, the room lock, the revision bump, the audit event
   and the broadcast. run(ctx) receives { c, room, ws, m, reqId, pool, sec,
   store, display, config }, plus game and question for scope 'question'
   actions, and may return { send } to send a message after commit, or
   { rollback: true, send } to roll back and answer immediately (a rejected
   scan sends scan.result). Throws Error('<reason>') to reject the action
   with a known error code. */

const { txt, integer, validUuid } = require('../../core/util.js');

async function startGame({ c, room, ws, m, store }) {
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
        'SELECT prompt,prompt_alt,answer,answer_alt,points,layout,image_id,round_title,round_title_alt,round_image_id,time_limit FROM quiz_questions WHERE quiz_id=$1 ORDER BY ordinal',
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
        'INSERT INTO game_questions(game_id,ordinal,points,label,prompt,prompt_alt,answer,answer_alt,layout,image_id,round_title,round_title_alt,round_image_id,time_limit) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)',
        [
          game.id,
          i + 1,
          quizQuestions[i].points,
          'Vraag ' + (i + 1),
          quizQuestions[i].prompt,
          quizQuestions[i].prompt_alt,
          quizQuestions[i].answer,
          quizQuestions[i].answer_alt,
          quizQuestions[i].layout,
          quizQuestions[i].image_id,
          quizQuestions[i].round_title ?? null,
          quizQuestions[i].round_title_alt ?? null,
          quizQuestions[i].round_image_id ?? null,
          quizQuestions[i].time_limit
        ]
      );
    // A round opens with its theme on the big screen.
    if (quizQuestions[0].round_title) await store.setDisplayMode(c, room.id, 'round');
    await store.resetQuestionTimer(c, room);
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

/* The first question of a round puts its theme on the big screen, in the same
   commit: a separate display.mode would show the question first. */
async function nextQuestion({ c, room, game, store }) {
  if (game.question_count && game.current_question >= game.question_count) throw Error('quiz_finished');
  const next = integer(game.current_question + 1, 1, 10000);
  if (next === null) throw Error('question_limit');
  await c.query(
    'INSERT INTO game_questions(game_id,ordinal,points) VALUES($1,$2,$3) ON CONFLICT(game_id,ordinal) DO NOTHING',
    [game.id, next, game.points_per_question]
  );
  await c.query('UPDATE games SET current_question=$1 WHERE id=$2', [next, game.id]);
  const opensRound = await c.query(
    'SELECT 1 FROM game_questions WHERE game_id=$1 AND ordinal=$2 AND round_title IS NOT NULL',
    [game.id, next]
  );
  if (opensRound.rowCount) await store.setDisplayMode(c, room.id, 'round');
  await store.resetQuestionTimer(c, room);
}

async function selectQuestion({ c, room, game, m, store }) {
  if (
    !(await c.query('SELECT 1 FROM game_questions WHERE game_id=$1 AND id=$2', [game.id, m.targetQuestionId])).rowCount
  )
    throw Error('question');
  await c.query('UPDATE games SET current_question=(SELECT ordinal FROM game_questions WHERE id=$1) WHERE id=$2', [
    m.targetQuestionId,
    game.id
  ]);
  await store.resetQuestionTimer(c, room);
}

const SCAN_MODES = new Set(['normal', 'reverse']);

function requestedScanMode(m) {
  const mode = m.scanMode === undefined ? 'normal' : m.scanMode;
  if (!SCAN_MODES.has(mode)) throw Error('input');
  return mode;
}

/* Historical scans permanently lock a question's mode, even when corrections
   remove every current winner/exclusion. Older databases can have winner rows
   without scan history; those are treated as locked Normal questions. */
async function lockedScanMode(c, questionId) {
  const scan = (
    await c.query(
      'SELECT scan_mode FROM game_scans WHERE question_id=$1 ORDER BY created_at ASC,idempotency_key ASC LIMIT 1',
      [questionId]
    )
  ).rows[0];
  if (scan) return scan.scan_mode;
  const winner = await c.query('SELECT 1 FROM question_winners WHERE question_id=$1 LIMIT 1', [questionId]);
  return winner.rowCount ? 'normal' : null;
}

async function activeExclusions(c, questionId) {
  return (
    await c.query(
      'SELECT id,player_id,idempotency_key,created_at FROM question_exclusions WHERE question_id=$1 ORDER BY created_at ASC,id ASC',
      [questionId]
    )
  ).rows;
}

async function activePlayers(c, roomId) {
  return (
    await c.query(
      'SELECT id,name FROM players WHERE room_id=$1 AND deleted_at IS NULL ORDER BY created_at ASC,id ASC',
      [roomId]
    )
  ).rows;
}

async function replaceRecipients(c, questionId, recipientIds) {
  await c.query('DELETE FROM question_winners WHERE question_id=$1', [questionId]);
  if (recipientIds.length)
    await c.query('INSERT INTO question_winners(question_id,player_id) SELECT $1,unnest($2::uuid[])', [
      questionId,
      recipientIds
    ]);
}

async function recalculateReverse(c, roomId, questionId) {
  const exclusions = await activeExclusions(c, questionId);
  if (!exclusions.length) {
    await c.query('DELETE FROM question_winners WHERE question_id=$1', [questionId]);
    return [];
  }
  const excluded = new Set(exclusions.map(exclusion => exclusion.player_id));
  const players = await activePlayers(c, roomId);
  const recipientIds = players.filter(player => !excluded.has(player.id)).map(player => player.id);
  await replaceRecipients(c, questionId, recipientIds);
  return recipientIds;
}

async function awardReverseScan({ c, room, question, p, key }) {
  const exclusions = await activeExclusions(c, question.id);
  if (exclusions.some(exclusion => exclusion.player_id === p.id))
    return { rollback: true, send: { type: 'scan.result', ok: false, code: 'duplicate_exclusion' } };

  const prospectiveExclusions = new Set([...exclusions.map(exclusion => exclusion.player_id), p.id]);
  const players = await activePlayers(c, room.id);
  const recipientIds = players.filter(player => !prospectiveExclusions.has(player.id)).map(player => player.id);
  if (!recipientIds.length) throw Error('no_recipients');

  await c.query(
    'INSERT INTO game_scans(room_id,idempotency_key,question_id,player_id,scan_mode) VALUES($1,$2,$3,$4,$5)',
    [room.id, key, question.id, p.id, 'reverse']
  );
  await c.query('INSERT INTO question_exclusions(room_id,question_id,player_id,idempotency_key) VALUES($1,$2,$3,$4)', [
    room.id,
    question.id,
    p.id,
    key
  ]);
  await replaceRecipients(c, question.id, recipientIds);
  const count = recipientIds.length;
  return {
    send: {
      type: 'scan.result',
      ok: true,
      mode: 'reverse',
      name: p.name,
      points: question.points / count,
      recipientCount: count,
      excludedCount: prospectiveExclusions.size,
      winnerCount: count
    }
  };
}

async function awardScan({ c, room, question, m, sec }) {
  const mode = requestedScanMode(m),
    code = txt(m.code, 256),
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

  const locked = await lockedScanMode(c, question.id);
  if (locked && locked !== mode) throw Error('scan_mode_locked');
  if (mode === 'reverse') return awardReverseScan({ c, room, question, p, key });

  if (
    !(
      await c.query(
        'INSERT INTO question_winners(question_id,player_id) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING player_id',
        [question.id, p.id]
      )
    ).rowCount
  )
    return { rollback: true, send: { type: 'scan.result', ok: false, code: 'duplicate' } };
  await c.query(
    'INSERT INTO game_scans(room_id,idempotency_key,question_id,player_id,scan_mode) VALUES($1,$2,$3,$4,$5)',
    [room.id, key, question.id, p.id, 'normal']
  );
  const count = Number(
    (await c.query('SELECT count(*) FROM question_winners WHERE question_id=$1', [question.id])).rows[0].count
  );
  return { send: { type: 'scan.result', ok: true, name: p.name, points: question.points / count, winnerCount: count } };
}

async function removeWinner({ c, question, m }) {
  if ((await lockedScanMode(c, question.id)) === 'reverse') throw Error('scan_mode_locked');
  const removed = await c.query(
    'DELETE FROM question_winners WHERE question_id=$1 AND player_id=$2 RETURNING player_id',
    [question.id, m.playerId]
  );
  if (!removed.rowCount) throw Error('nothing');
}

async function removeExclusion({ c, room, question, m }) {
  if ((await lockedScanMode(c, question.id)) !== 'reverse') throw Error('scan_mode_locked');
  const removed = await c.query('DELETE FROM question_exclusions WHERE question_id=$1 AND player_id=$2 RETURNING id', [
    question.id,
    m.playerId
  ]);
  if (!removed.rowCount) throw Error('nothing');
  await recalculateReverse(c, room.id, question.id);
}

async function undoAward({ c, room, question }) {
  if ((await lockedScanMode(c, question.id)) === 'reverse') {
    const removed = await c.query(
      'DELETE FROM question_exclusions WHERE id=(SELECT id FROM question_exclusions WHERE question_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1) RETURNING id',
      [question.id]
    );
    if (!removed.rowCount) throw Error('nothing');
    await recalculateReverse(c, room.id, question.id);
    return;
  }
  const removed = await c.query(
    'DELETE FROM question_winners WHERE question_id=$1 AND player_id=(SELECT player_id FROM question_winners WHERE question_id=$1 ORDER BY created_at DESC,player_id DESC LIMIT 1) RETURNING player_id',
    [question.id]
  );
  if (!removed.rowCount) throw Error('nothing');
}

/* answer.reveal: the host reveals (or hides again) the current question's
   answer on the public scoreboard. The flag lives in the answer_reveals table
   (a row means revealed) because game_questions is append-only for the
   runtime role; each question keeps its own revealed state. */
async function revealAnswer({ c, question, m }) {
  const revealed = m.revealed === undefined ? true : m.revealed;
  if (typeof revealed !== 'boolean') throw Error('input');
  if (revealed)
    await c.query('INSERT INTO answer_reveals(question_id) VALUES($1) ON CONFLICT(question_id) DO NOTHING', [
      question.id
    ]);
  else await c.query('DELETE FROM answer_reveals WHERE question_id=$1', [question.id]);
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

module.exports = {
  startGame,
  stopGame,
  nextQuestion,
  selectQuestion,
  awardScan,
  removeWinner,
  removeExclusion,
  undoAward,
  revealAnswer,
  selectGame
};
