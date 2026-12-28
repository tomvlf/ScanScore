'use strict';

/* Host/display action dispatcher: looks up the action declaration
   (actions.js), enforces its roles, and keeps the transaction, the room
   lock, the revision bump, the audit event and the post-commit broadcast in
   one place. Unknown action types fall through to the '*' declaration, which
   keeps the old error precedence. One instance per app. */

const crypto = require('node:crypto');
const { actions } = require('./actions.js');

const ROLES = new Set(['host', 'display']);
const SCOPES = new Set(['room', 'question']);

/* Known rejection reasons; anything else maps to a generic code so clients
   only ever see known error codes. */
const KNOWN_REASONS = [
  'input',
  'player',
  'game_running',
  'no_active_game',
  'stale_question',
  'question_limit',
  'question',
  'duplicate_request',
  'scan_mode_locked',
  'no_recipients',
  'nothing',
  'action',
  'quiz',
  'quiz_empty',
  'quiz_finished',
  'mode',
  'language'
];

/* Startup validation: every action needs type, roles, scope and run, with at
   most one '*' fallback. Throws on the first problem, so createApp refuses
   to start. */
function validateActions(declarations) {
  const seen = new Set();
  let fallback = 0;
  for (const action of declarations) {
    const label = action.type || '?';
    for (const field of ['type', 'roles', 'scope', 'run'])
      if (action[field] === undefined) throw new Error(`action ${label} misses field "${field}"`);
    if (typeof action.type !== 'string' || !action.type) throw new Error(`action ${label} has an invalid type`);
    if (!Array.isArray(action.roles) || !action.roles.length || action.roles.some(role => !ROLES.has(role)))
      throw new Error(`action ${label} roles must be a non-empty subset of host/display`);
    if (!SCOPES.has(action.scope)) throw new Error(`action ${label} has invalid scope "${action.scope}"`);
    if (typeof action.run !== 'function') throw new Error(`action ${label} run must be a function`);
    if (action.readOnly !== undefined && typeof action.readOnly !== 'boolean')
      throw new Error(`action ${label} readOnly must be a boolean`);
    if (action.type === '*') fallback++;
    else {
      if (seen.has(action.type)) throw new Error(`duplicate action declaration "${action.type}"`);
      seen.add(action.type);
    }
  }
  if (fallback > 1) throw new Error('only one fallback action ("*") is allowed');
}

function createDispatcher(ctx, wss) {
  const { pool, config, sec, store, display } = ctx;
  validateActions(actions);
  const byType = new Map(actions.filter(action => action.type !== '*').map(action => [action.type, action]));
  const fallback = actions.find(action => action.type === '*');

  async function act(ws, m) {
    const action = byType.get(m.type) || fallback;
    // A role outside the declaration is refused before any transaction, exactly
    // as before: the connection layer closes the socket (1011).
    if (!action.roles.includes(ws.role)) throw Error('forbidden');
    if (action.readOnly) {
      // Read-only actions (game.select) run outside the action transaction and
      // send their own state snapshot; errors propagate to the connection layer.
      return action.run({ ws, m, pool, store, sec, display, config });
    }
    const reqId = crypto.randomUUID();
    let c;
    try {
      c = await pool.connect();
    } catch (e) {
      // Nothing ran yet: report it and keep the socket, so the host can retry.
      sec.log('warning', 'action_rejected', { type: m.type, reason: e.code || e.message });
      ws.send(JSON.stringify({ type: 'error', code: 'action_rejected', reason: 'request_failed' }));
      return;
    }
    let result,
      committed = false,
      committedRoom = null;
    try {
      await c.query('BEGIN');
      const room = (await c.query('SELECT * FROM rooms WHERE id=$1 FOR UPDATE', [ws.room.id])).rows[0];
      if (!room) throw Error('room');
      const ctx = { c, room, ws, m, reqId, pool, sec, store, display, config };
      if (action.scope === 'question') {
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
        ctx.game = game;
        ctx.question = question;
      }
      result = await action.run(ctx);
      if (result && result.rollback) {
        // A rejected scan rolls back and answers scan.result — no audit, no
        // revision bump, no broadcast.
        await c.query('ROLLBACK');
        ws.send(JSON.stringify(result.send));
        return;
      }
      await c.query('UPDATE rooms SET revision=revision+1,updated_at=now() WHERE id=$1', [room.id]);
      await store.audit(c, room.id, ws.session, m.type, 'ok', reqId, ws.req, {
        gameId: m.gameId,
        quizId: m.quizId,
        mode: m.mode,
        scanMode: m.scanMode,
        language: m.language,
        questionId: m.questionId,
        playerId: m.playerId,
        idempotencyKey: m.idempotencyKey
      });
      await c.query('COMMIT');
      committed = true;
      committedRoom = room;
    } catch (e) {
      // The rollback fails too when the connection itself was lost.
      await c.query('ROLLBACK').catch(() => {});
      sec.log('warning', 'action_rejected', { type: m.type, reason: e.code || e.message });
      ws.send(
        JSON.stringify({
          type: 'error',
          code: 'action_rejected',
          reason: KNOWN_REASONS.includes(e.message) ? e.message : e.code === '23505' ? 'duplicate_qr' : 'request_failed'
        })
      );
    } finally {
      c.release();
    }
    if (!committed) return;
    if (result && result.send) ws.send(JSON.stringify(result.send));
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

  return { act };
}

module.exports = { createDispatcher, validateActions };
