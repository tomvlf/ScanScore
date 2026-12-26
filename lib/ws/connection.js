'use strict';

/* WebSocket upgrade handling and the connection/message loop. One instance
   per app; shares the WebSocketServer with the dispatcher and broadcast. */

function createConnection(ctx, wss, { auth, act }) {
  const { config, sec } = ctx;

  function handleUpgrade(req, sock, head) {
    const client = sec.ip(req);
    let route = null;
    try {
      route = new URL(req.url, 'http://x').pathname;
    } catch {
      /* malformed request target: rejected below */
    }
    sock.on('error', () => {});
    if (
      !config.origins.includes(req.headers.origin) ||
      sec.limited(sec.connections, client, 8, 60000) ||
      route !== '/ws'
    ) {
      sock.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      return sock.destroy();
    }
    wss.handleUpgrade(req, sock, head, ws => {
      ws.clientIp = client;
      wss.emit('connection', ws, req);
    });
  }

  wss.on('connection', (ws, req) => {
    ws.authed = false;
    ws.messageTask = Promise.resolve();
    const timer = setTimeout(() => ws.close(4401, 'timeout'), 5000);
    ws.on('message', b => {
      if (sec.limited(sec.ipBuckets, 'ws:' + ws.clientIp, 60, 10000)) return ws.close(4429, 'rate');
      ws.messageTask = ws.messageTask
        .then(async () => {
          if (ws.readyState !== 1) return;
          let m;
          try {
            m = JSON.parse(b.toString());
          } catch {
            ws.send(JSON.stringify({ type: 'error', code: 'bad_message', reason: 'invalid_json' }));
            return;
          }
          if (!ws.authed) {
            await auth(ws, m, req);
            clearTimeout(timer);
          } else {
            if (Date.now() >= ws.sessionExpiresAt) throw Error('session_expired');
            await act(ws, m);
          }
        })
        .catch(e => {
          sec.log('warning', 'ws_rejected', { reason: e.message });
          if (e.message === 'session_expired' || e.message === 'denied') ws.close(4401, 'authentication_expired');
          else if (e.message === 'auth' || e.message === 'blocked') ws.close(4403, 'authentication_rejected');
          else ws.close(1011, 'server_error');
        });
    });
    ws.on('error', e => sec.log('warning', 'ws_error', { reason: e.message }));
    ws.on('close', () => clearTimeout(timer));
  });

  return { handleUpgrade };
}

module.exports = { createConnection };
