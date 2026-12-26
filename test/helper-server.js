'use strict';

/* Runs the real app on a random localhost port, with the real HTTP and
   WebSocket servers and a fake database pool. Use it for behaviour that only
   shows up on real requests, such as headers a browser leaves out.
   Not a test file itself — node --test only runs test/*.test.js. */

const { createApp } = require('../lib/app.js');
const { baseEnv } = require('./helper-app.js');

const ORIGIN = 'https://quiz.example.test';

async function startServer(t, query = async () => ({ rows: [], rowCount: 0 })) {
  class Pool {
    on() {}
    query(sql, values) {
      return query(sql, values);
    }
    async connect() {
      return { query, release() {} };
    }
  }
  const app = createApp({
    env: baseEnv({ ALLOWED_ORIGINS: ORIGIN }),
    Pool,
    stdout: { write() {} },
    setInterval: () => ({ unref() {} })
  });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    for (const client of app.wss.clients) client.terminate();
    app.server.closeAllConnections();
    return new Promise(resolve => app.server.close(resolve));
  });
  const { port } = app.server.address();
  return { app, port, url: `http://127.0.0.1:${port}` };
}

module.exports = { startServer, ORIGIN };
