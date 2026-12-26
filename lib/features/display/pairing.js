'use strict';

/* Display pairing feature (P3-3): the host screen issues an 8-character
   one-time code; the public scoreboard exchanges it for a normal display
   session without the room password. Only the HMAC of a code is stored
   (display_pairings); codes expire after 10 minutes and are claimed with a
   single DELETE ... RETURNING, so two parallel exchanges yield one success.
   Wrong, used, expired and malformed codes all answer the same 403
   pair_invalid. Guesses are rate-limited per client (route declaration) and
   globally (below). HTTP handlers only; the display mode/language WebSocket
   actions live in display.js. One instance per app. Handlers keep their own
   checks so they also work when called directly (test seam). */

const crypto = require('node:crypto');
const { b64 } = require('../../core/util.js');
const {
  PAIR_GLOBAL_LIMIT,
  PAIR_WINDOW_MS,
  PAIR_TTL_SECONDS,
  PAIR_CODE_LENGTH,
  PAIR_CODE_ALPHABET
} = require('../../core/constants.js');

function createPairing(ctx) {
  const { pool, config, sec, store } = ctx;

  /* 8 characters without look-alike letters or digits (no I, L, O, 0, 1). */
  function newCode() {
    let code = '';
    for (let i = 0; i < PAIR_CODE_LENGTH; i++) code += PAIR_CODE_ALPHABET[crypto.randomInt(PAIR_CODE_ALPHABET.length)];
    return code;
  }

  const codePattern = new RegExp(`^[${PAIR_CODE_ALPHABET}]{${PAIR_CODE_LENGTH}}$`);

  /* Host route: issue a fresh code for the room of the host session. */
  async function pairingCreate(req, res) {
    sec.sec(res);
    if (!config.origins.includes(req.headers.origin)) {
      res.writeHead(403);
      res.end('{"error":"origin_denied"}');
      return;
    }
    const room = req.room || (await store.sessionCheck(req, 'host'));
    if (!room) {
      res.writeHead(401);
      res.end('{"error":"session_expired"}');
      return;
    }
    const code = newCode();
    const c = await pool.connect();
    try {
      await c.query(
        "INSERT INTO display_pairings(hash,room_id,expires_at) VALUES($1,$2,now()+($3 * interval '1 second'))",
        [sec.hmac('display-pair:' + code), room.id, PAIR_TTL_SECONDS]
      );
      res.end(JSON.stringify({ code, expiresIn: PAIR_TTL_SECONDS }));
    } finally {
      c.release();
    }
  }

  /* Public route: exchange a code for a display session. The claim is one
     DELETE ... RETURNING, so a code works exactly once even when two
     exchanges race; the session and socket ticket are created in the same
     short connection. */
  async function pairingExchange(req, res) {
    sec.sec(res);
    if (!config.origins.includes(req.headers.origin)) {
      res.writeHead(403);
      res.end('{"error":"origin_denied"}');
      return;
    }
    if (sec.limited(sec.pairBuckets, 'pair-global', PAIR_GLOBAL_LIMIT, PAIR_WINDOW_MS)) {
      res.writeHead(429);
      res.end('{"error":"rate_limited"}');
      return;
    }
    const body = await sec.read(req, req.maxBody ?? 4096);
    const code = typeof body.code === 'string' ? body.code.trim().toUpperCase() : '';
    function invalid() {
      res.writeHead(403);
      res.end('{"error":"pair_invalid"}');
    }
    if (!codePattern.test(code)) return invalid();
    const c = await pool.connect();
    try {
      const room = (
        await c.query(
          `WITH claimed AS(
       DELETE FROM display_pairings WHERE hash=$1 AND expires_at>now() RETURNING room_id)
      SELECT r.id,r.title FROM claimed JOIN rooms r ON r.id=claimed.room_id`,
          [sec.hmac('display-pair:' + code)]
        )
      ).rows[0];
      if (!room) return invalid();
      const token = b64(32),
        socketToken = b64(32);
      const session = (
        await c.query(
          `INSERT INTO host_sessions(room_id,token_hash,socket_role,expires_at)
     VALUES($1,$2,'display',now()+($3 * interval '1 second')) RETURNING id`,
          [room.id, sec.hmac('browser-session:' + token), store.SESSION_TTL_SECONDS]
        )
      ).rows[0];
      await c.query(
        "INSERT INTO socket_tickets(session_id,token_hash,socket_role,expires_at) VALUES($1,$2,'display',now()+interval '30 seconds')",
        [session.id, sec.hmac('socket-ticket:' + socketToken)]
      );
      res.setHeader('Set-Cookie', store.sessionCookie(req, token, store.SESSION_TTL_SECONDS, 'display'));
      res.end(JSON.stringify({ roomName: room.title, socketTicket: socketToken }));
    } finally {
      c.release();
    }
  }

  return { pairingCreate, pairingExchange };
}

module.exports = { createPairing };
