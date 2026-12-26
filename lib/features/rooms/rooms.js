'use strict';

/* Room feature (P4-2 lane A): room creation and the public invite-code signal
   the host form uses to decide whether to show the invite field. One instance
   per app. Handlers keep their own checks so they also work when called
   directly (test seam). */

const crypto = require('node:crypto');
const { safeEq, strongPassword, txt } = require('../../core/util.js');
const { INVITE_CLIENT_LIMIT, INVITE_GLOBAL_LIMIT, INVITE_WINDOW_MS } = require('../../core/constants.js');

function createRooms(ctx) {
  const { pool, config, sec, store, premade } = ctx;

  /* Public, session-free signal so the host form can show the invite field
     only when the server actually requires a code. */
  async function inviteInfo(req, res) {
    sec.sec(res);
    if (req.headers.origin !== undefined && !config.origins.includes(req.headers.origin)) {
      res.writeHead(403);
      res.end('{"error":"origin_denied"}');
      return;
    }
    res.writeHead(200);
    res.end(JSON.stringify({ required: Boolean(config.roomInviteCode) }));
  }

  async function createRoom(req, res, reqId) {
    sec.sec(res);
    if (!config.origins.includes(req.headers.origin)) {
      res.writeHead(403);
      res.end('{"error":"origin_denied"}');
      return;
    }
    const body = await sec.read(req, req.maxBody ?? 4096),
      title = txt(body.roomName),
      secret = body.hostSecret;
    if (!title) {
      res.writeHead(400);
      res.end('{"error":"invalid_input"}');
      return;
    }
    if (!strongPassword(secret, title)) {
      res.writeHead(400);
      res.end('{"error":"weak_password"}');
      return;
    }
    if (config.roomInviteCode) {
      // Rate-limit invite guesses before comparing; only a hashed client
      // identifier is logged, never the code itself.
      if (
        sec.limited(sec.inviteBuckets, sec.ip(req), INVITE_CLIENT_LIMIT, INVITE_WINDOW_MS) ||
        sec.limited(sec.inviteBuckets, 'invite-global', INVITE_GLOBAL_LIMIT, INVITE_WINDOW_MS)
      ) {
        res.writeHead(429);
        res.end('{"error":"rate_limited"}');
        return;
      }
      const provided = typeof body.inviteCode === 'string' ? body.inviteCode : '';
      // Compare HMACs so the comparison is constant-time regardless of length.
      const matches = safeEq(sec.hmac('room-invite:' + provided), sec.hmac('room-invite:' + config.roomInviteCode));
      if (!matches) {
        sec.log('warning', 'room_invite_rejected', {
          client: sec
            .hmac('room-invite-log:' + sec.ip(req))
            .toString('hex')
            .slice(0, 16)
        });
        res.writeHead(403);
        res.end('{"error":"invite_required"}');
        return;
      }
    }
    const keys = [sec.hmac('room-create-client:' + sec.ip(req)), sec.hmac('room-create-global:all')];
    // Short connection 1: rate-limit, then release before scrypt runs.
    const pre = await pool.connect();
    let attempts;
    try {
      attempts = (
        await pre.query(
          `INSERT INTO login_attempts(key_hash,attempts,expires_at)
    SELECT candidate,1,now()+interval '15 seconds' FROM unnest($1::bytea[]) AS hashes(candidate)
   ON CONFLICT(key_hash) DO UPDATE SET attempts=CASE WHEN login_attempts.expires_at<=now() THEN 1 ELSE login_attempts.attempts+1 END,
     expires_at=CASE WHEN login_attempts.expires_at<=now() THEN now()+interval '15 seconds' ELSE login_attempts.expires_at END
   RETURNING key_hash,attempts`,
          [keys]
        )
      ).rows;
    } finally {
      pre.release();
    }
    if (attempts.some(row => (row.key_hash.equals(keys[0]) ? 5 : 30) < row.attempts)) {
      sec.log('warning', 'room_creation_rate_limited', {
        client: sec
          .hmac('room-create-log:' + sec.ip(req))
          .toString('hex')
          .slice(0, 16)
      });
      res.setHeader('Retry-After', '15');
      res.writeHead(429);
      res.end('{"error":"rate_limited"}');
      return;
    }
    const slug = crypto.randomUUID();
    // No database connection is held while the password is hashed.
    const hostSecretHash = await sec.passHash(secret, title);
    // Short connection 2: insert the room.
    const c = await pool.connect();
    let started = false;
    try {
      await c.query('BEGIN');
      started = true;
      const room = (
        await c.query(
          'INSERT INTO rooms(slug,title,login_name,host_secret_hash) VALUES($1,$2,lower($4),$3) RETURNING id',
          [slug, title, hostSecretHash, title]
        )
      ).rows[0];
      await store.audit(c, room.id, null, 'room_created', 'ok', reqId, req);
      await premade.seedRoom(c, room.id, null, reqId, req);
      await c.query('COMMIT');
      started = false;
      res.writeHead(201);
      res.end(JSON.stringify({ roomId: slug }));
    } catch (error) {
      if (started) await c.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      c.release();
    }
  }

  return { inviteInfo, createRoom };
}

module.exports = { createRooms };
