'use strict';

/* Both ways to pair a big screen (a typed code in pairing.js, a scanned one in
   screenRequests.js) end here: a read-only display session with its own cookie
   and a first socket ticket. */

const { b64 } = require('../../core/util.js');

async function openDisplaySession({ sec, store }, c, req, res, room) {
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
}

module.exports = { openDisplaySession };
