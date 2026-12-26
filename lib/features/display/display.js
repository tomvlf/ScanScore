'use strict';

/* Display feature (P4-2 lane D): the display.mode and display.language
   WebSocket action run-functions, moved out of lib/ws/actions.js. The action
   declarations stay as data in lib/ws/actions.js; the dispatcher in lib/ws/
   keeps the transaction, the room lock, the revision bump, the audit event
   and the broadcast. run(ctx) receives { c, room, ws, m, reqId, pool, sec,
   store, display, config } and throws Error('<reason>') to reject the action
   with a known error code. The display mode/language maps on ctx.display are
   the read-through cache the store uses for the state snapshot. */

async function setDisplayMode({ c, room, m, sec, display }) {
  const mode = ['scores', 'question'].includes(m.mode) ? m.mode : null;
  if (!mode) throw Error('mode');
  await c.query('SAVEPOINT display_mode');
  try {
    await c.query('UPDATE rooms SET display_mode=$1 WHERE id=$2', [mode, room.id]);
    await c.query('RELEASE SAVEPOINT display_mode');
  } catch (error) {
    await c.query('ROLLBACK TO SAVEPOINT display_mode');
    await c.query('RELEASE SAVEPOINT display_mode');
    if (error.code !== '42703') throw error;
    sec.log('warning', 'display_mode_column_missing', { roomId: room.id });
  }
  display.modes.set(room.id, mode);
}

async function setDisplayLanguage({ c, room, m, sec, display }) {
  const language = ['primary', 'secondary', 'both'].includes(m.language) ? m.language : null;
  if (!language) throw Error('language');
  await c.query('SAVEPOINT display_language');
  try {
    await c.query('UPDATE rooms SET display_language=$1 WHERE id=$2', [language, room.id]);
    await c.query('RELEASE SAVEPOINT display_language');
  } catch (error) {
    await c.query('ROLLBACK TO SAVEPOINT display_language');
    await c.query('RELEASE SAVEPOINT display_language');
    if (error.code !== '42703') throw error;
    sec.log('warning', 'display_language_column_missing', { roomId: room.id });
  }
  display.languages.set(room.id, language);
}

module.exports = { setDisplayMode, setDisplayLanguage };
