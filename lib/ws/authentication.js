'use strict';

/* Ticket authentication for WebSocket connections. One instance per app. */

function createAuthentication(ctx) {
  const { pool, store } = ctx;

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

  return { auth };
}

module.exports = { createAuthentication };
