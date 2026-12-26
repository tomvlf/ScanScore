'use strict';

/* HTTP router: API route dispatch, the server-wide rate limit, the health and
   readiness probes, and the fallthrough to static files. One instance per
   app; handle is the http.createServer callback. */

const crypto = require('node:crypto');

function createRouter(ctx, api, staticFiles) {
  const { pool, sec, store } = ctx;

  async function handle(req, res) {
    const reqId = crypto.randomUUID();
    try {
      const route = new URL(req.url, 'http://localhost').pathname;
      if (req.method === 'GET' && route.startsWith('/api/images/')) return await api.imageGet(req, res);
      const thumbRoute = /^\/api\/images\/([0-9a-f-]{36})\/thumbnail$/.exec(route);
      if (req.method === 'POST' && thumbRoute) return await api.imageThumb(req, res, thumbRoute[1], reqId);
      if (sec.limited(sec.ipBuckets, sec.ip(req), 120, 60000)) {
        sec.sec(res);
        res.writeHead(429);
        return res.end('{"error":"rate_limited"}');
      }
      if (req.method === 'POST' && route === '/api/session/password') return await api.rotatePassword(req, res, reqId);
      if (req.method === 'DELETE' && route === '/api/session/all') return await api.revokeAllSessions(req, res, reqId);
      if (route === '/api/session') return await api.sessionRequest(req, res);
      if (req.method === 'POST' && route === '/api/images') return await api.imageUpload(req, res, reqId);
      if (req.method === 'POST' && route === '/api/quizzes') return await api.quizSave(req, res, reqId);
      if (req.method === 'POST' && route === '/api/quizzes/import') return await api.quizImport(req, res, reqId);
      if (req.method === 'GET' && route === '/api/quizzes/export') return await api.quizExport(req, res, reqId, null);
      const quizExportRoute = /^\/api\/quizzes\/([0-9a-f-]{36})\/export$/.exec(route);
      if (req.method === 'GET' && quizExportRoute) return await api.quizExport(req, res, reqId, quizExportRoute[1]);
      if (req.method === 'DELETE' && route.startsWith('/api/quizzes/')) return await api.quizDelete(req, res, reqId);
      if (req.method === 'GET' && route === '/api/rooms/invite') return await api.inviteInfo(req, res);
      if (req.method === 'POST' && route === '/api/rooms') return await api.createRoom(req, res, reqId);
      if (req.url === '/healthz' || req.url === '/readyz') {
        const c = await pool.connect();
        try {
          if (req.url === '/readyz') await store.schemaReady(c);
          else await c.query('SELECT 1');
          sec.sec(res);
          res.end('{"ok":true}');
        } catch (error) {
          sec.log('error', 'readiness_failed', { code: error.code || error.message });
          sec.sec(res);
          res.writeHead(503);
          res.end('{"error":"schema_unavailable"}');
        } finally {
          c.release();
        }
        return;
      }
      return staticFiles.handle(req, res);
    } catch (e) {
      sec.log('error', 'http_error', { reqId, message: e.code || e.message });
      if (!res.headersSent) sec.sec(res);
      const databaseUnavailable =
        /^(42|53|57)/.test(String(e.code || '')) || ['ECONNREFUSED', 'ETIMEDOUT', 'ENETUNREACH'].includes(e.code);
      const status = e.code === '23505' ? 409 : e.code === 'RESOURCE_BUSY' || databaseUnavailable ? 503 : 400;
      res.writeHead(status);
      res.end(status === 503 ? '{"error":"temporarily_unavailable"}' : '{"error":"request_failed"}');
    }
  }

  return { handle };
}

module.exports = { createRouter };
