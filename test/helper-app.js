'use strict';

/* Test seam for the server: builds the real app from lib/app.js with fake
   pg/ws/http and a silent stdout. Returns { app, handle, context, wss } where
   handle is the captured http.createServer callback and context is
   app.internals (auth, act, hmac, ip, quizSave, loginThrottle, displayModes…).
   Not a test file itself — node --test only runs test/*.test.js. */

const { EventEmitter } = require('node:events');
const { createApp } = require('../lib/app.js');

function baseEnv(overrides = {}) {
  return {
    DATABASE_URL: 'postgresql://test.invalid/test',
    SECRET_PEPPER: 'test-only-pepper',
    QR_ENCRYPTION_KEY: Buffer.alloc(32).toString('base64'),
    ...overrides
  };
}

function application({ env = {}, Pool, WebSocketServer, rootDir = process.cwd() } = {}) {
  let handle;
  const FakeWebSocketServer =
    WebSocketServer ||
    class extends EventEmitter {
      constructor() {
        super();
        this.clients = new Set();
      }
    };
  const app = createApp({
    env: baseEnv(env),
    Pool,
    WebSocketServer: FakeWebSocketServer,
    createServer(listener) {
      handle = listener;
      const server = new EventEmitter();
      server.listen = () => {};
      return server;
    },
    rootDir,
    stdout: process.env.DEBUG_LOGS ? process.stdout : { write() {} },
    setInterval: () => ({ unref() {} })
  });
  return { app, handle, context: app.internals, wss: app.wss };
}

module.exports = { application, baseEnv };
