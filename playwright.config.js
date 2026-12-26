'use strict';

/* Playwright configuration for the browser suite (P2-2, test/browser/).
   The suite drives a real Chromium against a locally running stack. Start the
   stack with the browser override first (production cookies need HTTPS, so the
   override runs the app with NODE_ENV=test and an http://localhost origin):

     docker compose -f compose.yml -f compose.browser.yml up -d --build --wait
     npm run test:browser

   APP_URL overrides the default base URL (match APP_PORT when it is not 8088):

     APP_URL=http://localhost:8089 npm run test:browser

   The unit suite (npm test) never picks up this directory: its glob is
   test/*.test.js, one level up. */

module.exports = {
  testDir: './test/browser',
  timeout: 120000,
  expect: { timeout: 15000 },
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: process.env.APP_URL || 'http://localhost:8088',
    viewport: { width: 1280, height: 800 },
    trace: 'retain-on-failure'
  }
};
