'use strict';

/* HTTP layer facade: the feature handlers (lib/features/), the router
   (router.js) and static files (staticFiles.js). One instance per app
   (createApp). The feature handlers are aggregated into one api object so the
   route table (routes.js) keeps referencing every handler by name. */

const { createSessions } = require('../features/sessions/sessions.js');
const { createRooms } = require('../features/rooms/rooms.js');
const { createQuizzes } = require('../features/quizzes/quizzes.js');
const { createPairing } = require('../features/display/pairing.js');
const { createScreenRequests } = require('../features/display/screenRequests.js');
const { createRouter } = require('./router.js');
const { createRoutes } = require('./routes.js');
const { createStaticFiles } = require('./staticFiles.js');

function createHttpApi(ctx) {
  const api = {
    ...createSessions(ctx),
    ...createRooms(ctx),
    ...createQuizzes(ctx),
    ...createPairing(ctx),
    ...createScreenRequests(ctx)
  };
  const staticFiles = createStaticFiles(ctx);
  const router = createRouter(ctx, createRoutes(api), staticFiles);
  return { handle: router.handle, ...api };
}

module.exports = { createHttpApi };
