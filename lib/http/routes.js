'use strict';

/* Route table: every API route declares its protection as data. The router
   (router.js) enforces origin, rate limit, session and maxBody from these
   declarations before the handler runs, and the app refuses to start when a
   declaration is incomplete (validateRoutes in router.js).

   Handlers keep their own checks so they also work when called directly (test
   seam); the router marks enforced requests (req.protected) so a handler-side
   rate limit is not counted twice, and stashes the session room (req.room).

   Path parameters: ':name' matches one segment, ':name<regex>' additionally
   constrains the segment format. */

const {
  MAX_IMAGE_BYTES,
  MAX_IMPORT_BYTES,
  PAIR_CLIENT_LIMIT,
  PAIR_WINDOW_MS,
  SCREEN_REQUEST_CLIENT_LIMIT,
  SCREEN_CLAIM_CLIENT_LIMIT,
  SCREEN_APPROVE_CLIENT_LIMIT
} = require('../core/constants.js');
const responses = require('./responses.js');

/* The id shape the old routing regexes accepted: 36 hex/dash characters. */
const ID_PATTERN = '[0-9a-f-]{36}';

/* Unsupported methods on /api/session: the endpoint used to answer 405 before
   any other check, so this fallback declares no session requirement. */
function methodNotAllowed(req, res) {
  responses.methodNotAllowed(res);
}

function createRoutes(api) {
  return [
    // Images. The read and thumbnail routes used to bypass the server-wide
    // client limit and count against their own buckets instead.
    {
      method: 'GET',
      path: '/api/images/:id',
      origin: 'if-present',
      session: 'any',
      limit: { bucket: 'imageRead', max: 300, ms: 60000 },
      globalLimit: false,
      handler: api.imageGet
    },
    {
      method: 'POST',
      path: `/api/images/:id<${ID_PATTERN}>/thumbnail`,
      origin: 'required',
      session: 'host',
      limit: { bucket: 'image', max: 60, ms: 900000 },
      maxBody: 512 * 1024,
      globalLimit: false,
      handler: api.imageThumb
    },
    {
      method: 'POST',
      path: '/api/images',
      origin: 'required',
      session: 'host',
      limit: { bucket: 'image', max: 30, ms: 900000 },
      maxBody: MAX_IMAGE_BYTES,
      handler: api.imageUpload
    },
    // Session: status (GET, role from the query string), login (POST) and
    // logout (DELETE). Other methods fall through to the 405 declaration.
    {
      method: 'GET',
      path: '/api/session',
      origin: 'if-present',
      session: 'any',
      handler: api.sessionRequest
    },
    {
      method: 'POST',
      path: '/api/session',
      origin: 'required',
      session: 'none',
      maxBody: 4096,
      handler: api.sessionRequest
    },
    {
      method: 'DELETE',
      path: '/api/session',
      origin: 'required',
      session: 'none',
      handler: api.sessionRequest
    },
    {
      method: '*',
      path: '/api/session',
      origin: 'if-present',
      session: 'none',
      handler: methodNotAllowed
    },
    {
      method: 'POST',
      path: '/api/session/password',
      origin: 'required',
      session: 'host',
      maxBody: 4096,
      handler: api.rotatePassword
    },
    {
      method: 'DELETE',
      path: '/api/session/all',
      origin: 'required',
      session: 'host',
      handler: api.revokeAllSessions
    },
    {
      method: 'POST',
      path: '/api/quizzes',
      origin: 'required',
      session: 'host',
      limit: { bucket: 'quiz', max: 30, ms: 900000 },
      maxBody: 262144,
      handler: api.quizSave
    },
    {
      method: 'POST',
      path: '/api/quizzes/import',
      origin: 'required',
      session: 'host',
      limit: { bucket: 'import', max: 10, ms: 900000 },
      maxBody: MAX_IMPORT_BYTES,
      handler: api.quizImport
    },
    {
      method: 'GET',
      path: '/api/quizzes/export',
      origin: 'if-present',
      session: 'host',
      limit: { bucket: 'export', max: 30, ms: 900000 },
      handler: api.quizExport
    },
    {
      method: 'GET',
      path: `/api/quizzes/:id<${ID_PATTERN}>/export`,
      origin: 'if-present',
      session: 'host',
      limit: { bucket: 'export', max: 30, ms: 900000 },
      handler: api.quizExport
    },
    {
      method: 'DELETE',
      path: '/api/quizzes/:id',
      origin: 'required',
      session: 'host',
      handler: api.quizDelete
    },
    {
      method: 'GET',
      path: '/api/rooms/invite',
      origin: 'if-present',
      session: 'none',
      handler: api.inviteInfo
    },
    {
      method: 'POST',
      path: '/api/rooms',
      origin: 'required',
      session: 'none',
      maxBody: 4096,
      handler: api.createRoom
    },
    // Display pairing (P3-3): the host issues a one-time code for the public
    // scoreboard; the scoreboard exchanges it for a display session. The
    // exchange is session-free and rate-limited per client here and globally
    // in the handler (pair-global), like the invite-code guesses.
    {
      method: 'POST',
      path: '/api/display/pairing',
      origin: 'required',
      session: 'host',
      maxBody: 1024,
      handler: api.pairingCreate
    },
    {
      method: 'POST',
      path: '/api/display/pair',
      origin: 'required',
      session: 'none',
      limit: { bucket: 'pair', max: PAIR_CLIENT_LIMIT, ms: PAIR_WINDOW_MS },
      maxBody: 4096,
      handler: api.pairingExchange
    },
    // Pairing by scanning the screen: the screen asks for a request (code for
    // its QR code plus a private claim secret), a host approves the code, and
    // the screen claims its display session with the secret.
    {
      method: 'POST',
      path: '/api/display/requests',
      origin: 'required',
      session: 'none',
      limit: { bucket: 'screenRequest', max: SCREEN_REQUEST_CLIENT_LIMIT, ms: PAIR_WINDOW_MS },
      maxBody: 1024,
      handler: api.screenRequest
    },
    {
      method: 'POST',
      path: '/api/display/requests/approve',
      origin: 'required',
      session: 'host',
      limit: { bucket: 'screenApprove', max: SCREEN_APPROVE_CLIENT_LIMIT, ms: PAIR_WINDOW_MS },
      maxBody: 1024,
      handler: api.screenApprove
    },
    {
      method: 'POST',
      path: '/api/display/requests/claim',
      origin: 'required',
      session: 'none',
      limit: { bucket: 'screenClaim', max: SCREEN_CLAIM_CLIENT_LIMIT, ms: PAIR_WINDOW_MS },
      maxBody: 1024,
      handler: api.screenClaim
    }
  ];
}

module.exports = { createRoutes };
