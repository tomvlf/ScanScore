'use strict';

/* Session feature (P4-2 lane A): login, session status, logout, password
   rotation and revoking every session of a room. HTTP handlers only; the
   WebSocket ticket authentication of sessions lives in lib/ws/authentication.js.
   One instance per app. Handlers keep their own checks so they also work when
   called directly (test seam). */

const crypto = require('node:crypto');
const { b64, safeEq, strongPassword, txt, sleep } = require('../../core/util.js');
const { LOGIN_PAIR_LIMIT } = require('../../core/constants.js');

function createSessions(ctx) {
  const { pool, config, sec, store, premade } = ctx;

  async function sessionRequest(req, res) {
    sec.sec(res);
    if (!['GET', 'POST', 'DELETE'].includes(req.method)) {
      res.writeHead(405);
      res.end('{"error":"method_not_allowed"}');
      return;
    }
    if ((req.method !== 'GET' || req.headers.origin !== undefined) && !config.origins.includes(req.headers.origin)) {
      res.writeHead(403);
      res.end('{"error":"origin_denied"}');
      return;
    }
    const role = new URL(req.url, 'http://localhost').searchParams.get('role');
    // Logging out without a role ends every session of this browser.
    if (!(req.method === 'DELETE' && role === null) && !['host', 'display'].includes(role)) {
      res.writeHead(400);
      res.end('{"error":"invalid_role"}');
      return;
    }
    /* Insert the one-time socket ticket and answer on a connection the caller
       still holds; no connection is ever held across a password hash. */
    async function answerWithTicket(c, room) {
      // Rooms from before the premade quiz get it here, ahead of the host's
      // first state snapshot. Displays never receive the quiz list.
      if (role === 'host') await premade.ensureRoom(c, room, crypto.randomUUID(), req);
      const socketToken = b64(32);
      await c.query(
        "INSERT INTO socket_tickets(session_id,token_hash,socket_role,expires_at) VALUES($1,$2,$3,now()+interval '30 seconds')",
        [room.session_id, sec.hmac('socket-ticket:' + socketToken), role]
      );
      res.end(JSON.stringify({ roomName: room.title, socketTicket: socketToken }));
    }
    let body, name, loginKeys;
    if (req.method === 'POST') {
      body = await sec.read(req, req.maxBody ?? 4096);
      name = txt(body.roomName);
      if (!name) {
        res.writeHead(400);
        res.end('{"error":"invalid_input"}');
        return;
      }
      if (!strongPassword(body.secret, name)) {
        res.writeHead(400);
        res.end('{"error":"weak_password"}');
        return;
      }
      if (sec.limited(sec.authBuckets, sec.ip(req) + ':' + name.toLowerCase(), LOGIN_PAIR_LIMIT, 15 * 60e3)) {
        res.writeHead(429);
        res.end('{"error":"rate_limited"}');
        return;
      }
      loginKeys = [
        sec.hmac('login-pair:' + sec.ip(req) + ':' + name.toLowerCase()),
        sec.hmac('login-room:' + name.toLowerCase())
      ];
      const pre = await pool.connect();
      let throttle;
      try {
        throttle = await store.loginThrottle(pre, loginKeys);
      } finally {
        pre.release();
      }
      if (throttle.blocked) {
        res.writeHead(429);
        res.end('{"error":"rate_limited"}');
        return;
      }
      if (throttle.delayMs) await sleep(throttle.delayMs);
      // Short connection 1: read the room, then release it before scrypt runs.
      const reader = await pool.connect();
      let room;
      try {
        room = (await reader.query('SELECT * FROM rooms WHERE login_name=lower($1)', [name])).rows[0];
      } finally {
        reader.release();
      }
      const verifiedHash = room?.host_secret_hash || null;
      // No database connection is held while the password is hashed; unknown
      // rooms still get the dummy hash so the timing stays uniform.
      const passwordMatches = await sec.passOk(body.secret, verifiedHash || sec.DUMMY_PASSWORD_HASH);
      if (!room || !passwordMatches) {
        const c = await pool.connect();
        try {
          await store.audit(c, room?.id || null, null, 'session_login', 'denied', crypto.randomUUID(), req);
        } finally {
          c.release();
        }
        sec.log('warning', 'session_login_rejected');
        res.writeHead(401);
        res.end('{"error":"denied"}');
        return;
      }
      // Short connection 2: create the session only while the stored hash is
      // still the value that was verified. A password rotation during the
      // hash run invalidates this login.
      const c = await pool.connect();
      try {
        const stored = (await c.query('SELECT host_secret_hash FROM rooms WHERE id=$1', [room.id])).rows[0];
        if (!stored || !safeEq(Buffer.from(stored.host_secret_hash), Buffer.from(verifiedHash))) {
          await store.audit(c, room.id, null, 'session_login', 'denied', crypto.randomUUID(), req);
          sec.log('warning', 'session_login_rejected');
          res.writeHead(401);
          res.end('{"error":"denied"}');
          return;
        }
        await c.query('DELETE FROM login_attempts WHERE key_hash=ANY($1::bytea[])', [loginKeys]);
        const token = b64(32);
        const session = (
          await c.query(
            `INSERT INTO host_sessions(room_id,token_hash,socket_role,expires_at)
    VALUES($1,$2,$3,now()+($4 * interval '1 second')) RETURNING id,expires_at`,
            [room.id, sec.hmac('browser-session:' + token), role, store.SESSION_TTL_SECONDS]
          )
        ).rows[0];
        await c.query(
          `UPDATE host_sessions SET revoked_at=now() WHERE id IN(
    SELECT id FROM host_sessions WHERE room_id=$1 AND revoked_at IS NULL AND expires_at>now()
    ORDER BY created_at DESC OFFSET 12)`,
          [room.id]
        );
        room = { ...room, session_id: session.id, session_expires_at: session.expires_at };
        res.setHeader('Set-Cookie', store.sessionCookie(req, token, store.SESSION_TTL_SECONDS, role));
        await answerWithTicket(c, room);
      } finally {
        c.release();
      }
      return;
    }
    // GET and DELETE share one short connection; no hashing is involved.
    const c = await pool.connect();
    try {
      if (req.method === 'DELETE') {
        const ended = await store.savedSessions(c, req, role || undefined);
        for (const room of ended) {
          await c.query('UPDATE host_sessions SET revoked_at=now() WHERE id=$1', [room.session_id]);
          await c.query('DELETE FROM socket_tickets WHERE session_id=$1', [room.session_id]);
          for (const socket of ctx.ws.wss.clients) if (socket.session === room.session_id) socket.close(4401, 'logout');
        }
        const cookies = ended.length ? ended.map(room => room.session_cookie) : [role || 'host'];
        const cleared = cookies.map(cookie => store.sessionCookie(req, '', 0, cookie));
        res.setHeader('Set-Cookie', cleared.length > 1 ? cleared : cleared[0]);
        res.end('{"ok":true}');
        return;
      }
      const room = await store.savedSession(c, req, role);
      if (!room) {
        res.writeHead(401);
        res.end('{"error":"session_expired"}');
        return;
      }
      await answerWithTicket(c, room);
    } finally {
      c.release();
    }
  }

  async function rotatePassword(req, res, reqId) {
    sec.sec(res);
    if (!config.origins.includes(req.headers.origin)) {
      res.writeHead(403);
      res.end('{"error":"origin_denied"}');
      return;
    }
    const body = await sec.read(req, req.maxBody ?? 4096),
      name = txt(body.roomName),
      oldPassword = body.currentPassword,
      newPassword = body.newPassword;
    if (
      !name ||
      typeof oldPassword !== 'string' ||
      oldPassword.length < 16 ||
      oldPassword.length > 128 ||
      !strongPassword(newPassword, name)
    ) {
      res.writeHead(400);
      res.end('{"error":"invalid_input"}');
      return;
    }
    const keys = [
      sec.hmac('login-pair:' + sec.ip(req) + ':' + name.toLowerCase()),
      sec.hmac('login-room:' + name.toLowerCase())
    ];
    const pre = await pool.connect();
    let current, throttle;
    try {
      current = req.room || (await store.savedSession(pre, req, 'host'));
      if (current && current.login_name === name.toLowerCase()) throttle = await store.loginThrottle(pre, keys);
    } finally {
      pre.release();
    }
    if (!current || current.login_name !== name.toLowerCase()) {
      res.writeHead(401);
      res.end('{"error":"session_expired"}');
      return;
    }
    if (throttle.blocked) {
      res.writeHead(429);
      res.end('{"error":"rate_limited"}');
      return;
    }
    if (throttle.delayMs) await sleep(throttle.delayMs);
    // No database connection is held while the passwords are hashed: verify
    // the current password and hash the new one between two short connections.
    const verifiedHash = current.host_secret_hash;
    if (!(await sec.passOk(oldPassword, verifiedHash))) {
      sec.log('warning', 'password_rotation_rejected', { reqId });
      res.writeHead(401);
      res.end('{"error":"denied"}');
      return;
    }
    const hash = await sec.passHash(newPassword, name),
      token = b64(32);
    const c = await pool.connect();
    let started = false;
    try {
      await c.query('BEGIN');
      started = true;
      const room = (await c.query('SELECT * FROM rooms WHERE id=$1 FOR UPDATE', [current.id])).rows[0];
      // The password may have been rotated while the hashes ran: only update
      // while the stored hash is still the value that was verified.
      if (!room || !safeEq(Buffer.from(room.host_secret_hash), Buffer.from(verifiedHash))) throw Error('credentials');
      await c.query('UPDATE rooms SET host_secret_hash=$1,updated_at=now() WHERE id=$2', [hash, room.id]);
      await c.query('UPDATE host_sessions SET revoked_at=now() WHERE room_id=$1 AND revoked_at IS NULL', [room.id]);
      await c.query('DELETE FROM socket_tickets WHERE session_id IN (SELECT id FROM host_sessions WHERE room_id=$1)', [
        room.id
      ]);
      // A password rotation also invalidates every open display pairing code.
      await c.query('DELETE FROM display_pairings WHERE room_id=$1', [room.id]);
      await c.query('DELETE FROM display_requests WHERE room_id=$1', [room.id]);
      const session = (
        await c.query(
          `INSERT INTO host_sessions(room_id,token_hash,socket_role,expires_at)
   VALUES($1,$2,'host',now()+($3 * interval '1 second')) RETURNING id`,
          [room.id, sec.hmac('browser-session:' + token), store.SESSION_TTL_SECONDS]
        )
      ).rows[0];
      await store.audit(c, room.id, session.id, 'password_rotated', 'ok', reqId, req);
      await c.query('COMMIT');
      started = false;
      res.setHeader('Set-Cookie', store.sessionCookie(req, token, store.SESSION_TTL_SECONDS));
      for (const socket of ctx.ws.wss.clients) if (socket.room?.id === room.id) socket.close(4401, 'password_rotated');
      res.end('{"ok":true}');
    } catch (error) {
      if (started) await c.query('ROLLBACK').catch(() => {});
      if (error.message === 'credentials') {
        sec.log('warning', 'password_rotation_rejected', { reqId });
        res.writeHead(401);
        res.end('{"error":"denied"}');
        return;
      }
      throw error;
    } finally {
      c.release();
    }
  }

  async function revokeAllSessions(req, res, reqId) {
    sec.sec(res);
    if (!config.origins.includes(req.headers.origin)) {
      res.writeHead(403);
      res.end('{"error":"origin_denied"}');
      return;
    }
    const c = await pool.connect();
    try {
      const room = req.room || (await store.savedSession(c, req, 'host'));
      if (!room) {
        res.writeHead(401);
        res.end('{"error":"session_expired"}');
        return;
      }
      await c.query('BEGIN');
      await c.query('UPDATE host_sessions SET revoked_at=now() WHERE room_id=$1 AND revoked_at IS NULL', [room.id]);
      await c.query('DELETE FROM socket_tickets WHERE session_id IN (SELECT id FROM host_sessions WHERE room_id=$1)', [
        room.id
      ]);
      // "Log out everywhere" also invalidates every open display pairing code.
      await c.query('DELETE FROM display_pairings WHERE room_id=$1', [room.id]);
      await c.query('DELETE FROM display_requests WHERE room_id=$1', [room.id]);
      await store.audit(c, room.id, room.session_id, 'sessions_revoked', 'ok', reqId, req);
      await c.query('COMMIT');
      res.setHeader('Set-Cookie', store.sessionCookie(req, '', 0));
      for (const socket of ctx.ws.wss.clients) if (socket.room?.id === room.id) socket.close(4401, 'logout_all');
      res.end('{"ok":true}');
    } catch (error) {
      await c.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      c.release();
    }
  }

  return { sessionRequest, rotatePassword, revokeAllSessions };
}

module.exports = { createSessions };
