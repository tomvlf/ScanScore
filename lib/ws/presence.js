'use strict';

/* Tells the hosts of a room how many big screens are connected. Counted from
   the open sockets, so it needs no database work. Only hosts receive it: a big
   screen has no use for it. One instance per app. */

function createPresence(wss) {
  const live = (socket, roomId, role) =>
    socket.authed &&
    socket.role === role &&
    socket.room?.id === roomId &&
    socket.readyState === 1 &&
    Date.now() < socket.sessionExpiresAt;

  function message(roomId) {
    const connected = [...wss.clients].filter(socket => live(socket, roomId, 'display')).length;
    return JSON.stringify({ type: 'screens', connected });
  }

  /* A host that just signed in only needs its own copy; a big screen that
     comes or goes concerns every host of the room. */
  function joined(ws) {
    if (ws.role === 'host') ws.send(message(ws.room.id));
    else announce(ws.room.id);
  }

  function left(ws) {
    if (ws.authed && ws.role === 'display') announce(ws.room.id);
  }

  function announce(roomId) {
    const text = message(roomId);
    for (const socket of wss.clients) if (live(socket, roomId, 'host')) socket.send(text);
  }

  return { joined, left };
}

module.exports = { createPresence };
