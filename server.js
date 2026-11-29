'use strict';

/* Entrypoint: build the app with real dependencies and listen. All logic lives
   in lib/ — see AGENTS.md. Unit tests use createApp() from lib/app.js with
   fakes instead of loading this file. */

const { createApp } = require('./lib/app.js');

const app = createApp();
app.server.listen(app.config.port, () => app.internals.sec.log('info', 'started', { port: app.config.port }));
