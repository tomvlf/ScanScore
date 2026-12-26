'use strict';

/* Full-state broadcast to a room's sockets. One instance per app. */

function createBroadcast(ctx, wss) {
  const { pool, sec, store } = ctx;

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

  return { broadcastState };
}

module.exports = { createBroadcast };
