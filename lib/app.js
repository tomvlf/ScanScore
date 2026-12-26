'use strict';

/* Composition root. createApp(deps) builds one application instance and returns
   the pieces tests and the entrypoint need:

     { server, wss, handle, internals }

   Real wiring (server.js) passes no deps and just calls listen(). Unit tests
   pass fakes: { env, Pool, WebSocketServer, createServer, stdout, setInterval,
   rootDir }. Nothing here starts listening on its own. */

const http = require('node:http');
const path = require('node:path');
const { loadConfig } = require('./core/config.js');
const { createSecurity } = require('./core/security.js');
const { createStore } = require('./core/store.js');
const { createPremade } = require('./core/premade.js');
const { createWs } = require('./ws/index.js');
const { createHttpApi } = require('./http/index.js');

function createApp(deps = {}) {
  const env = deps.env || process.env;
  const rootDir = deps.rootDir || path.join(__dirname, '..');
  const config = loadConfig(env, rootDir);
  const sec = createSecurity(config, { stdout: deps.stdout });
  const Pool = deps.Pool || require('pg').Pool;
  const pool = new Pool({
    connectionString: config.databaseUrl,
    max: config.dbPoolMax,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
    ssl: config.dbSsl,
    application_name: 'scorescan-v1'
  });
  pool.on('error', e => sec.log('critical', 'db_pool_error', { message: e.message }));
  // The pool only listens for errors on idle connections. Without a listener of
  // its own, a connection that drops while a request uses it ends the process.
  // The running query still rejects and the pool discards the connection.
  pool.on('connect', client =>
    client.on('error', e => sec.log('warning', 'db_connection_lost', { reason: e.code || e.message }))
  );

  const display = { modes: new Map(), languages: new Map() };
  // deps carries the resolved rootDir so feature code can locate shipped
  // content (premade/) even when the caller passed no deps at all.
  const ctx = { config, sec, pool, display, deps: { ...deps, rootDir } };
  const store = createStore(ctx);
  ctx.store = store;
  ctx.premade = createPremade(ctx);
  const ws = createWs(ctx);
  ctx.ws = ws;
  const httpApi = createHttpApi(ctx);

  const createServer = deps.createServer || http.createServer;
  const server = createServer(httpApi.handle);
  server.headersTimeout = 10000;
  server.requestTimeout = 180000;
  server.maxConnections = 256;
  server.on('upgrade', ws.handleUpgrade);

  async function cleanup() {
    for (const x of ws.wss.clients)
      if (x.authed && Date.now() >= x.sessionExpiresAt) x.close(4401, 'authentication_expired');
    try {
      await pool.query(
        "DELETE FROM host_sessions WHERE expires_at<now() OR revoked_at IS NOT NULL AND revoked_at<now()-interval '7 days'"
      );
      await pool.query('DELETE FROM socket_tickets WHERE expires_at<now()');
      await pool.query('DELETE FROM login_attempts WHERE expires_at<now()');
      await pool.query('DELETE FROM display_pairings WHERE expires_at<now()');
      await pool.query('DELETE FROM display_requests WHERE expires_at<now()');
      await pool.query(
        "DELETE FROM quiz_images i WHERE i.created_at<now()-interval '24 hours' AND NOT EXISTS(SELECT 1 FROM quiz_questions q WHERE i.id IN (q.image_id,q.round_image_id)) AND NOT EXISTS(SELECT 1 FROM game_questions g WHERE i.id IN (g.image_id,g.round_image_id))"
      );
      const roomIds = new Set((await pool.query('SELECT id FROM rooms')).rows.map(r => r.id));
      for (const map of [display.modes, display.languages])
        for (const key of map.keys()) if (!roomIds.has(key)) map.delete(key);
    } catch {
      /* transient database errors are retried next hour */
    }
  }

  const setIntervalFn = deps.setInterval || setInterval;
  const timer = setIntervalFn(cleanup, 3600000);
  if (timer.unref) timer.unref();

  return {
    server,
    wss: ws.wss,
    handle: httpApi.handle,
    config,
    pool,
    internals: {
      ip: sec.ip,
      hmac: sec.hmac,
      auth: ws.auth,
      act: ws.act,
      heartbeat: ws.heartbeat,
      broadcastState: ws.broadcastState,
      quizSave: httpApi.quizSave,
      quizExport: httpApi.quizExport,
      quizImport: httpApi.quizImport,
      loginThrottle: store.loginThrottle,
      state: store.state,
      sessionCheck: store.sessionCheck,
      displayModes: display.modes,
      displayLanguages: display.languages,
      sec,
      store
    }
  };
}

module.exports = { createApp };
