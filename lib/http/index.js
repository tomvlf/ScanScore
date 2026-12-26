'use strict';

/* HTTP layer facade: feature handlers (api.js), the router (router.js) and
   static files (staticFiles.js). One instance per app (createApp). */

const { createApi } = require('./api.js');
const { createRouter } = require('./router.js');
const { createStaticFiles } = require('./staticFiles.js');

function createHttpApi(ctx) {
  const api = createApi(ctx);
  const staticFiles = createStaticFiles(ctx);
  const router = createRouter(ctx, api, staticFiles);
  return { handle: router.handle, ...api };
}

module.exports = { createHttpApi };
