'use strict';

/* WebSocket layer facade: upgrade handling (connection.js), ticket
   authentication (authentication.js), the action dispatcher (dispatcher.js),
   full-state broadcast (broadcast.js) and which big screens are connected
   (presence.js). One instance per app (createApp). */

const { createBroadcast } = require('./broadcast.js');
const { createAuthentication } = require('./authentication.js');
const { createDispatcher } = require('./dispatcher.js');
const { createPresence } = require('./presence.js');
const { createConnection } = require('./connection.js');

function createWs(ctx) {
  const WebSocketServer = ctx.deps.WebSocketServer || require('ws').WebSocketServer;
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16384, perMessageDeflate: false });
  const broadcast = createBroadcast(ctx, wss);
  const dispatcher = createDispatcher(ctx, wss);
  const authentication = createAuthentication(ctx);
  const connection = createConnection(ctx, wss, {
    auth: authentication.auth,
    act: dispatcher.act,
    presence: createPresence(wss)
  });
  return {
    wss,
    handleUpgrade: connection.handleUpgrade,
    heartbeat: connection.heartbeat,
    auth: authentication.auth,
    act: dispatcher.act,
    broadcastState: broadcast.broadcastState
  };
}

module.exports = { createWs };
