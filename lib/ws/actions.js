'use strict';

/* WebSocket action table: every action declares its protection as data —
   { type, roles, scope: 'room' | 'question', run } — plus an optional readOnly
   flag for actions that only read state (game.select). The dispatcher
   (dispatcher.js) enforces the roles and keeps the transaction, the room
   lock, the revision bump, the audit event and the broadcast in one place;
   each run() implements only its own action.

   run(ctx) receives { c, room, ws, m, reqId, pool, sec, store, display,
   config }, plus game and question for scope 'question' actions, and may
   return { send } to send a message after commit, or { rollback: true, send }
   to roll back and answer immediately (a rejected scan sends scan.result).
   Throwing Error('<reason>') rejects the action with a known error code.

   The run() implementations live in the feature lanes (P4-2): player.add and
   player.remove in features/players, the game/question/scan/winner actions in
   features/games. The display.mode/display.language run-functions move to
   features/display in lane D.

   The '*' entry is the fallback for unknown action types: it keeps the old
   error precedence (role check, then game/question validation, then
   'action'). */

const { addPlayer, removePlayer } = require('../features/players/players.js');
const {
  startGame,
  stopGame,
  nextQuestion,
  selectQuestion,
  awardScan,
  removeWinner,
  undoAward,
  selectGame
} = require('../features/games/games.js');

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

/* Fallback for unknown action types: keeps the old error precedence — the
   role check, then the game/question validation, then 'action'. */
async function unknownAction() {
  throw Error('action');
}

const actions = [
  { type: 'game.select', roles: ['host', 'display'], scope: 'room', readOnly: true, run: selectGame },
  { type: 'player.add', roles: ['host'], scope: 'room', run: addPlayer },
  { type: 'player.remove', roles: ['host'], scope: 'room', run: removePlayer },
  { type: 'display.mode', roles: ['host'], scope: 'room', run: setDisplayMode },
  { type: 'display.language', roles: ['host'], scope: 'room', run: setDisplayLanguage },
  { type: 'game.start', roles: ['host'], scope: 'room', run: startGame },
  { type: 'game.stop', roles: ['host'], scope: 'question', run: stopGame },
  { type: 'question.next', roles: ['host'], scope: 'question', run: nextQuestion },
  { type: 'question.select', roles: ['host'], scope: 'question', run: selectQuestion },
  { type: 'scan.award', roles: ['host'], scope: 'question', run: awardScan },
  { type: 'winner.remove', roles: ['host'], scope: 'question', run: removeWinner },
  { type: 'award.undo', roles: ['host'], scope: 'question', run: undoAward },
  { type: '*', roles: ['host'], scope: 'question', run: unknownAction }
];

module.exports = { actions };
