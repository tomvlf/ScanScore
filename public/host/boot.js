'use strict';

/* Integrator: host page bootstrap, loaded LAST (after every host/*.js file)
   so all top-level names exist before the boot code runs. Shared page wiring
   that no feature lane owns: the navigation buttons, the scores-page view
   switch, the room menu and closing a menu. The per-lane wiring lives in the
   lane files (host/login.js, host/session.js, host/quizzes.js,
   host/transfer.js, host/game.js, host/players.js, host/camera.js,
   host/display.js); the session-restore boot lives at the bottom of
   host/session.js. Classic scripts share top-level names: do not redeclare
   names that another loaded script declares. */

/* Navigation: the rail and mobile nav buttons switch pages. */
$$('[data-page]').forEach(element => (element.onclick = () => page(element.dataset.page)));

/* Scores page: switch between totals and per-question views. */
$('#scoreView').onchange = renderScoreViews;

/* The room menu: scores, big screen, settings and signing out. */
$('#openRoomMenu').onclick = () => $('#roomMenu').showModal?.();

/* A menu closes with its X or with a tap next to it. */
$$('.game-menu').forEach(menu => {
  menu.onclick = event => {
    if (event.target === menu || event.target.closest?.('[data-close-dialog]')) menu.close();
  };
});

/* The QR code of a big screen, opened as a link. */
takeScreenLink();
globalThis.addEventListener?.('hashchange', takeScreenLink);
