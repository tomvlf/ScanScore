'use strict';

/* Player feature (P4-2 lane C): the player.add and player.remove WebSocket
   action run-functions, moved out of lib/ws/actions.js. The action
   declarations stay as data in lib/ws/actions.js; the dispatcher in lib/ws/
   keeps the transaction, the room lock, the revision bump, the audit event
   and the broadcast. run(ctx) receives { c, room, ws, m, reqId, pool, sec,
   store, display, config } and throws Error('<reason>') to reject the action
   with a known error code. */

const { txt } = require('../../core/util.js');

async function addPlayer({ c, room, m, sec }) {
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
}

async function removePlayer({ c, room, m }) {
  if (
    !(
      await c.query(
        'UPDATE players SET deleted_at=clock_timestamp() WHERE room_id=$1 AND id=$2 AND deleted_at IS NULL',
        [room.id, m.playerId]
      )
    ).rowCount
  )
    throw Error('player');
}

module.exports = { addPlayer, removePlayer };
