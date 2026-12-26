'use strict';

/* WebSocket layer: upgrade handling, ticket authentication and the host/display
   action handler. After every committed action a full state snapshot is
   broadcast to the room's sockets. One instance per app. */

const crypto = require('node:crypto');
const { txt, integer, validUuid } = require('../core/util.js');

function createWs(ctx) {
  const { pool, config, sec, store, display } = ctx;
  const WebSocketServer = ctx.deps.WebSocketServer || require('ws').WebSocketServer;

  const wss = new WebSocketServer({ noServer: true, maxPayload: 16384, perMessageDeflate: false });

  async function broadcastState(slug) {
    const c = await pool.connect();
    try {
      for (const x of wss.clients)
        if (x.authed && x.roomSlug === slug && x.readyState === 1) {
          if (Date.now() >= x.sessionExpiresAt) {
            x.close(4401, 'authentication_expired');
            continue;
          }
          try {
            x.send(JSON.stringify({ type: 'state', state: await store.state(c, slug, x.gameId, x.role === 'host') }));
          } catch (error) {
            sec.log('warning', 'state_send_failed', { reason: error.message });
          }
        }
    } finally {
      c.release();
    }
  }

  async function auth(ws, m, req) {
    if (m.type !== 'auth' || !['host', 'display'].includes(m.role)) throw Error('auth');
    const c = await pool.connect();
    try {
      const room = await store.ticketSession(c, m.socketTicket, m.role),
        sid = room?.session_id;
      if (!room) throw Error('session_expired');
      ws.sessionExpiresAt = new Date(room.session_expires_at).getTime();
      ws.room = room;
      ws.role = m.role;
      ws.session = sid;
      ws.req = req;
      ws.roomSlug = room.slug;
      ws.authed = true;
      ws.send(
        JSON.stringify({
          type: 'auth.ok',
          roomId: room.slug,
          state: await store.state(c, room.slug, undefined, m.role === 'host')
        })
      );
    } finally {
      c.release();
    }
  }

  async function act(ws, m) {
    // game.select is read-only and intentionally available to both host and
    // display roles so the public scoreboard can browse game history.
    if (m.type === 'game.select') {
      const c = await pool.connect();
      try {
        if (
          m.gameId !== null &&
          !(await c.query('SELECT 1 FROM games WHERE room_id=$1 AND id=$2', [ws.room.id, m.gameId])).rowCount
        )
          throw Error('game');
        ws.gameId = m.gameId;
        ws.send(
          JSON.stringify({ type: 'state', state: await store.state(c, ws.roomSlug, ws.gameId, ws.role === 'host') })
        );
      } finally {
        c.release();
      }
      return;
    }
    if (ws.role !== 'host') throw Error('forbidden');
    const reqId = crypto.randomUUID(),
      c = await pool.connect();
    let result,
      committed = false,
      committedRoom = null;
    try {
      await c.query('BEGIN');
      const room = (await c.query('SELECT * FROM rooms WHERE id=$1 FOR UPDATE', [ws.room.id])).rows[0];
      if (!room) throw Error('room');
      if (m.type === 'player.add') {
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
      } else if (m.type === 'player.remove') {
        if (
          !(
            await c.query(
              'UPDATE players SET deleted_at=clock_timestamp() WHERE room_id=$1 AND id=$2 AND deleted_at IS NULL',
              [room.id, m.playerId]
            )
          ).rowCount
        )
          throw Error('player');
      } else if (m.type === 'display.mode') {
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
      } else if (m.type === 'display.language') {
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
      } else if (m.type === 'game.start') {
        const quizId = m.quizId === undefined || m.quizId === null || m.quizId === '' ? null : m.quizId;
        const points = integer(m.pointsPerQuestion, 1, 1000000);
        let quiz = null,
          quizQuestions = [];
        if (quizId !== null) {
          if (!validUuid(quizId)) throw Error('quiz');
          quiz = (
            await c.query(
              'SELECT id,title,language_primary,language_secondary FROM quizzes WHERE room_id=$1 AND id=$2',
              [room.id, quizId]
            )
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
            await c.query('INSERT INTO games(room_id,points_per_question) VALUES($1,$2) RETURNING id', [
              room.id,
              points
            ])
          ).rows[0];
          await c.query('INSERT INTO game_questions(game_id,ordinal,points) VALUES($1,$2,$3)', [game.id, 1, points]);
          ws.gameId = game.id;
        }
      } else {
        const game = (
          await c.query('SELECT * FROM games WHERE room_id=$1 AND id=$2 AND ended_at IS NULL', [room.id, m.gameId])
        ).rows[0];
        if (!game) throw Error('no_active_game');
        const question = (
          await c.query('SELECT * FROM game_questions WHERE game_id=$1 AND ordinal=$2', [
            game.id,
            game.current_question
          ])
        ).rows[0];
        if (!question || m.questionId !== question.id) throw Error('stale_question');
        if (m.type === 'game.stop') {
          await c.query('UPDATE games SET ended_at=clock_timestamp() WHERE id=$1', [game.id]);
        } else if (m.type === 'question.next') {
          if (game.question_count && game.current_question >= game.question_count) throw Error('quiz_finished');
          const next = integer(game.current_question + 1, 1, 10000);
          if (next === null) throw Error('question_limit');
          await c.query(
            'INSERT INTO game_questions(game_id,ordinal,points) VALUES($1,$2,$3) ON CONFLICT(game_id,ordinal) DO NOTHING',
            [game.id, next, game.points_per_question]
          );
          await c.query('UPDATE games SET current_question=$1 WHERE id=$2', [next, game.id]);
        } else if (m.type === 'question.select') {
          if (
            !(await c.query('SELECT 1 FROM game_questions WHERE game_id=$1 AND id=$2', [game.id, m.targetQuestionId]))
              .rowCount
          )
            throw Error('question');
          await c.query(
            'UPDATE games SET current_question=(SELECT ordinal FROM game_questions WHERE id=$1) WHERE id=$2',
            [m.targetQuestionId, game.id]
          );
        } else if (m.type === 'scan.award') {
          const code = txt(m.code, 256),
            key = m.idempotencyKey;
          if (!code || typeof key !== 'string' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(key))
            throw Error('input');
          if (
            (await c.query('SELECT 1 FROM game_scans WHERE room_id=$1 AND idempotency_key=$2', [room.id, key])).rowCount
          )
            throw Error('duplicate_request');
          const p = (
            await c.query('SELECT * FROM players WHERE room_id=$1 AND qr_hash=$2 AND deleted_at IS NULL', [
              room.id,
              sec.hmac(code)
            ])
          ).rows[0];
          if (!p) {
            await c.query('ROLLBACK');
            ws.send(JSON.stringify({ type: 'scan.result', ok: false, code: 'unknown' }));
            return;
          }
          if (
            !(
              await c.query(
                'INSERT INTO question_winners(question_id,player_id) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING player_id',
                [question.id, p.id]
              )
            ).rowCount
          ) {
            await c.query('ROLLBACK');
            ws.send(JSON.stringify({ type: 'scan.result', ok: false, code: 'duplicate' }));
            return;
          }
          await c.query('INSERT INTO game_scans(room_id,idempotency_key,question_id,player_id) VALUES($1,$2,$3,$4)', [
            room.id,
            key,
            question.id,
            p.id
          ]);
          const count = Number(
            (await c.query('SELECT count(*) FROM question_winners WHERE question_id=$1', [question.id])).rows[0].count
          );
          result = { type: 'scan.result', ok: true, name: p.name, points: question.points / count, winnerCount: count };
        } else if (m.type === 'winner.remove' || m.type === 'award.undo') {
          const removed = await c.query(
            m.type === 'winner.remove'
              ? 'DELETE FROM question_winners WHERE question_id=$1 AND player_id=$2 RETURNING player_id'
              : 'DELETE FROM question_winners WHERE question_id=$1 AND player_id=(SELECT player_id FROM question_winners WHERE question_id=$1 ORDER BY created_at DESC,player_id DESC LIMIT 1) RETURNING player_id',
            m.type === 'winner.remove' ? [question.id, m.playerId] : [question.id]
          );
          if (!removed.rowCount) throw Error('nothing');
        } else throw Error('action');
      }
      await c.query('UPDATE rooms SET revision=revision+1,updated_at=now() WHERE id=$1', [room.id]);
      await store.audit(c, room.id, ws.session, m.type, 'ok', reqId, ws.req, {
        gameId: m.gameId,
        quizId: m.quizId,
        mode: m.mode,
        language: m.language,
        questionId: m.questionId,
        playerId: m.playerId,
        idempotencyKey: m.idempotencyKey
      });
      await c.query('COMMIT');
      committed = true;
      committedRoom = room;
    } catch (e) {
      await c.query('ROLLBACK');
      sec.log('warning', 'action_rejected', { type: m.type, reason: e.code || e.message });
      const reasons = [
        'input',
        'player',
        'game_running',
        'no_active_game',
        'stale_question',
        'question_limit',
        'question',
        'duplicate_request',
        'nothing',
        'action',
        'quiz',
        'quiz_empty',
        'quiz_finished',
        'mode',
        'language'
      ];
      ws.send(
        JSON.stringify({
          type: 'error',
          code: 'action_rejected',
          reason: reasons.includes(e.message) ? e.message : e.code === '23505' ? 'duplicate_qr' : 'request_failed'
        })
      );
    } finally {
      c.release();
    }
    if (!committed) return;
    if (result) ws.send(JSON.stringify(result));
    const bc = await pool.connect();
    try {
      for (const x of wss.clients)
        if (x.authed && x.room?.id === committedRoom.id && x.readyState === 1) {
          if (Date.now() >= x.sessionExpiresAt) {
            x.close(4401, 'authentication_expired');
            continue;
          }
          try {
            x.send(
              JSON.stringify({
                type: 'state',
                state: await store.state(bc, committedRoom.slug, x.gameId, x.role === 'host')
              })
            );
          } catch (error) {
            sec.log('warning', 'state_send_failed', { reason: error.message });
          }
        }
    } finally {
      bc.release();
    }
  }

  function handleUpgrade(req, sock, head) {
    const client = sec.ip(req);
    let route = null;
    try {
      route = new URL(req.url, 'http://x').pathname;
    } catch {
      /* malformed request target: rejected below */
    }
    sock.on('error', () => {});
    if (
      !config.origins.includes(req.headers.origin) ||
      sec.limited(sec.connections, client, 8, 60000) ||
      route !== '/ws'
    ) {
      sock.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      return sock.destroy();
    }
    wss.handleUpgrade(req, sock, head, ws => {
      ws.clientIp = client;
      wss.emit('connection', ws, req);
    });
  }

  wss.on('connection', (ws, req) => {
    ws.authed = false;
    ws.messageTask = Promise.resolve();
    const timer = setTimeout(() => ws.close(4401, 'timeout'), 5000);
    ws.on('message', b => {
      if (sec.limited(sec.ipBuckets, 'ws:' + ws.clientIp, 60, 10000)) return ws.close(4429, 'rate');
      ws.messageTask = ws.messageTask
        .then(async () => {
          if (ws.readyState !== 1) return;
          let m;
          try {
            m = JSON.parse(b.toString());
          } catch {
            ws.send(JSON.stringify({ type: 'error', code: 'bad_message', reason: 'invalid_json' }));
            return;
          }
          if (!ws.authed) {
            await auth(ws, m, req);
            clearTimeout(timer);
          } else {
            if (Date.now() >= ws.sessionExpiresAt) throw Error('session_expired');
            await act(ws, m);
          }
        })
        .catch(e => {
          sec.log('warning', 'ws_rejected', { reason: e.message });
          if (e.message === 'session_expired' || e.message === 'denied') ws.close(4401, 'authentication_expired');
          else if (e.message === 'auth' || e.message === 'blocked') ws.close(4403, 'authentication_rejected');
          else ws.close(1011, 'server_error');
        });
    });
    ws.on('error', e => sec.log('warning', 'ws_error', { reason: e.message }));
    ws.on('close', () => clearTimeout(timer));
  });

  return { wss, handleUpgrade, auth, act, broadcastState };
}

module.exports = { createWs };
