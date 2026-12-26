'use strict';

/* Standard rejection responses for the router's declaration enforcement.
   Bodies are byte-identical to what the handlers used to send. */

function originDenied(res) {
  res.writeHead(403);
  res.end('{"error":"origin_denied"}');
}

function sessionExpired(res) {
  res.writeHead(401);
  res.end('{"error":"session_expired"}');
}

function rateLimited(res) {
  res.writeHead(429);
  res.end('{"error":"rate_limited"}');
}

function methodNotAllowed(res) {
  res.writeHead(405);
  res.end('{"error":"method_not_allowed"}');
}

module.exports = { originDenied, sessionExpired, rateLimited, methodNotAllowed };
