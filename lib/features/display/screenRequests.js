'use strict';

/* Pairing a big screen by scanning it, the other way round from pairing.js:

   1. request: a screen without a session gets a code, which it shows as a QR
      code, and a claim secret, which it keeps to itself.
   2. approve: a signed-in host scans the code and confirms. That ties the
      request to the room of that host session, for one minute.
   3. claim: the screen polls with its secret and gets a read-only display
      session once the request is approved.

   Seeing or guessing the code is not enough to get a session: that takes the
   claim secret. A request that nobody approved gives nothing. Only HMACs are
   stored (display_requests); approve and claim are single statements, so each
   works exactly once. Wrong, used and expired values all answer the same 403
   pair_invalid. HTTP handlers only; they keep their own checks so they also work
   when called directly (test seam). */

const crypto = require('node:crypto');
const { b64 } = require('../../core/util.js');
const { openDisplaySession } = require('./displaySession.js');
const {
  PAIR_WINDOW_MS,
  PAIR_TTL_SECONDS,
  PAIR_CODE_LENGTH,
  PAIR_CODE_ALPHABET,
  SCREEN_REQUEST_GLOBAL_LIMIT,
  SCREEN_CLAIM_SECONDS
} = require('../../core/constants.js');

const CODE_PATTERN = new RegExp(`^[${PAIR_CODE_ALPHABET}]{${PAIR_CODE_LENGTH}}$`);
const SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function createScreenRequests(ctx) {
  const { pool, config, sec, store } = ctx;

  function fail(res, status, error) {
    res.writeHead(status);
    res.end(JSON.stringify({ error }));
  }

  /* Security headers and the origin check every route here starts with. */
  function allowed(req, res) {
    sec.sec(res);
    if (config.origins.includes(req.headers.origin)) return true;
    fail(res, 403, 'origin_denied');
    return false;
  }

  /* Public route: a screen asks to be paired. */
  async function screenRequest(req, res) {
    if (!allowed(req, res)) return;
    if (sec.limited(sec.buckets.screenRequest, 'screen-global', SCREEN_REQUEST_GLOBAL_LIMIT, PAIR_WINDOW_MS))
      return fail(res, 429, 'rate_limited');
    let code = '';
    for (let i = 0; i < PAIR_CODE_LENGTH; i++) code += PAIR_CODE_ALPHABET[crypto.randomInt(PAIR_CODE_ALPHABET.length)];
    const secret = b64(32);
    const c = await pool.connect();
    try {
      await c.query(
        "INSERT INTO display_requests(code_hash,claim_hash,expires_at) VALUES($1,$2,now()+($3 * interval '1 second'))",
        [sec.hmac('screen-code:' + code), sec.hmac('screen-claim:' + secret), PAIR_TTL_SECONDS]
      );
      res.end(JSON.stringify({ code, secret, expiresIn: PAIR_TTL_SECONDS }));
    } finally {
      c.release();
    }
  }

  /* Host route: connect the screen that shows this code to the host's room. */
  async function screenApprove(req, res) {
    if (!allowed(req, res)) return;
    const room = req.room || (await store.sessionCheck(req, 'host'));
    if (!room) return fail(res, 401, 'session_expired');
    const body = await sec.read(req, req.maxBody ?? 1024);
    const code = typeof body.code === 'string' ? body.code.trim().toUpperCase() : '';
    if (!CODE_PATTERN.test(code)) return fail(res, 403, 'pair_invalid');
    const c = await pool.connect();
    try {
      const approved = await c.query(
        `UPDATE display_requests SET room_id=$1,expires_at=now()+($3 * interval '1 second')
      WHERE code_hash=$2 AND room_id IS NULL AND expires_at>now()`,
        [room.id, sec.hmac('screen-code:' + code), SCREEN_CLAIM_SECONDS]
      );
      if (!approved.rowCount) return fail(res, 403, 'pair_invalid');
      await store.audit(c, room.id, room.session_id, 'display_approved', 'ok', crypto.randomUUID(), req);
      res.end('{"ok":true}');
    } finally {
      c.release();
    }
  }

  /* Public route: the screen asks whether it was approved. */
  async function screenClaim(req, res) {
    if (!allowed(req, res)) return;
    const body = await sec.read(req, req.maxBody ?? 1024);
    if (typeof body.secret !== 'string' || !SECRET_PATTERN.test(body.secret)) return fail(res, 403, 'pair_invalid');
    const hash = sec.hmac('screen-claim:' + body.secret);
    const c = await pool.connect();
    try {
      const room = (
        await c.query(
          `WITH claimed AS(
       DELETE FROM display_requests WHERE claim_hash=$1 AND room_id IS NOT NULL AND expires_at>now() RETURNING room_id)
      SELECT r.id,r.title FROM claimed JOIN rooms r ON r.id=claimed.room_id`,
          [hash]
        )
      ).rows[0];
      if (room) return await openDisplaySession(ctx, c, req, res, room);
      const open = await c.query('SELECT 1 FROM display_requests WHERE claim_hash=$1 AND expires_at>now()', [hash]);
      if (!open.rows.length) return fail(res, 403, 'pair_invalid');
      res.end('{"waiting":true}');
    } finally {
      c.release();
    }
  }

  return { screenRequest, screenApprove, screenClaim };
}

module.exports = { createScreenRequests };
