'use strict';

/* HTTP router: matches requests against the route table (routes.js), enforces
   each route's declared protection (origin, rate limit, session, maxBody)
   before the handler runs, and falls through to the health/readiness probes
   and static files. The app refuses to start when a declaration is
   incomplete — validateRoutes runs in createRouter. One instance per app;
   handle is the http.createServer callback. */

const crypto = require('node:crypto');
const { databaseUnavailable } = require('../core/util.js');
const responses = require('./responses.js');

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const ORIGIN_POLICIES = new Set(['required', 'if-present']);
const SESSION_POLICIES = new Set(['host', 'any', 'none']);

/* Parse a route path into segments: literals, ':name' params and
   ':name<regex>' constrained params. Throws on invalid syntax. */
function parsePath(pattern) {
  return pattern
    .split('/')
    .slice(1)
    .map(segment => {
      if (!segment.startsWith(':')) return { literal: segment };
      const match = /^:([A-Za-z][A-Za-z0-9]*)(?:<(.*)>)?$/.exec(segment);
      if (!match) throw new Error(`invalid path parameter "${segment}" in route "${pattern}"`);
      return { param: match[1], pattern: match[2] ? new RegExp(`^(?:${match[2]})$`) : null };
    });
}

/* Startup validation: every route needs method, path, origin, session and
   handler; mutating methods must use origin: 'required'; limits must name a
   registered bucket. Throws on the first problem, so createApp (and with it
   the process) refuses to start. */
function validateRoutes(routes, buckets) {
  const seen = new Set();
  for (const route of routes) {
    const label = `${route.method || '?'} ${route.path || '?'}`;
    for (const field of ['method', 'path', 'origin', 'session', 'handler'])
      if (route[field] === undefined) throw new Error(`route ${label} misses field "${field}"`);
    if (typeof route.method !== 'string' || !route.method) throw new Error(`route ${label} has an invalid method`);
    if (typeof route.path !== 'string' || !route.path.startsWith('/'))
      throw new Error(`route ${label} has an invalid path`);
    if (!ORIGIN_POLICIES.has(route.origin))
      throw new Error(`route ${label} has invalid origin policy "${route.origin}"`);
    if (!SESSION_POLICIES.has(route.session))
      throw new Error(`route ${label} has invalid session policy "${route.session}"`);
    if (typeof route.handler !== 'function') throw new Error(`route ${label} handler must be a function`);
    if (MUTATING_METHODS.has(route.method) && route.origin !== 'required')
      throw new Error(`mutating route ${label} must use origin: 'required'`);
    if (route.limit !== undefined) {
      const { bucket, max, ms } = route.limit;
      if (typeof bucket !== 'string' || !(bucket in buckets))
        throw new Error(`route ${label} limit bucket "${bucket}" is not registered`);
      if (!Number.isInteger(max) || max <= 0 || !Number.isInteger(ms) || ms <= 0)
        throw new Error(`route ${label} limit must have positive integer max and ms`);
    }
    if (route.maxBody !== undefined && (typeof route.maxBody !== 'number' || !(route.maxBody > 0)))
      throw new Error(`route ${label} maxBody must be a positive number`);
    if (route.globalLimit !== undefined && typeof route.globalLimit !== 'boolean')
      throw new Error(`route ${label} globalLimit must be a boolean`);
    const key = `${route.method} ${route.path}`;
    if (route.method !== '*' && seen.has(key)) throw new Error(`duplicate route declaration "${key}"`);
    seen.add(key);
    route.segments = parsePath(route.path);
  }
}

/* First declaration matching method and path wins; '*' matches any method. */
function matchRoute(routes, method, pathname) {
  const segments = pathname.split('/').slice(1);
  for (const route of routes) {
    if (route.method !== '*' && route.method !== method) continue;
    const pattern = route.segments;
    if (!pattern || pattern.length !== segments.length) continue;
    const params = [];
    let matched = true;
    for (let i = 0; i < pattern.length; i++) {
      const step = pattern[i],
        segment = segments[i];
      if (step.literal !== undefined) {
        if (step.literal !== segment) {
          matched = false;
          break;
        }
      } else {
        if (!segment || (step.pattern && !step.pattern.test(segment))) {
          matched = false;
          break;
        }
        params.push(segment);
      }
    }
    if (matched) return { route, params };
  }
  return null;
}

function createRouter(ctx, routes, staticFiles) {
  const { pool, config, sec, store } = ctx;
  validateRoutes(routes, sec.buckets);

  function originAllowed(policy, req) {
    const origin = req.headers.origin;
    if (policy === 'required') return config.origins.includes(origin);
    return origin === undefined || config.origins.includes(origin);
  }

  async function handle(req, res) {
    const reqId = crypto.randomUUID();
    try {
      sec.sec(res);
      const { pathname, searchParams } = new URL(req.url, 'http://localhost');
      const matched = matchRoute(routes, req.method, pathname);
      if (matched) {
        const route = matched.route;
        if (route.globalLimit !== false && sec.limited(sec.buckets.ip, sec.ip(req), 120, 60000))
          return responses.rateLimited(res);
        if (!originAllowed(route.origin, req)) return responses.originDenied(res);
        if (route.limit && sec.limited(sec.buckets[route.limit.bucket], sec.ip(req), route.limit.max, route.limit.ms))
          return responses.rateLimited(res);
        req.maxBody = route.maxBody;
        if (route.session !== 'none') {
          // One browser can hold a host and a display session. The public
          // screen asks for its own with ?role=display; that can only narrow
          // an 'any' route, never open a host route.
          const role =
            route.session === 'host' ? 'host' : searchParams.get('role') === 'display' ? 'display' : undefined;
          const room = await store.sessionCheck(req, role);
          if (!room) return responses.sessionExpired(res);
          req.room = room;
        }
        // The handler may skip its own origin/limit/session gate: they ran
        // here. Its body reader still enforces the declared maxBody.
        req.protected = true;
        return await route.handler(req, res, reqId, ...matched.params);
      }
      if (req.url === '/healthz' || req.url === '/readyz') {
        if (sec.limited(sec.buckets.ip, sec.ip(req), 120, 60000)) return responses.rateLimited(res);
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
      // Static files are many small requests per page load (split CSS and
      // per-lane scripts). They get their own higher bucket so a normal page
      // load cannot trip the API-wide per-IP limit; probes and API routes
      // keep the 120/minute limit.
      if (sec.limited(sec.buckets.static, sec.ip(req), 600, 60000)) return responses.rateLimited(res);
      return staticFiles.handle(req, res);
    } catch (e) {
      sec.log('error', 'http_error', { reqId, message: e.code || e.message });
      if (!res.headersSent) sec.sec(res);
      const status = e.code === '23505' ? 409 : e.code === 'RESOURCE_BUSY' || databaseUnavailable(e) ? 503 : 400;
      res.writeHead(status);
      res.end(status === 503 ? '{"error":"temporarily_unavailable"}' : '{"error":"request_failed"}');
    }
  }

  return { handle };
}

module.exports = { createRouter, validateRoutes };
