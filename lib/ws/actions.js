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
   player.remove in features/players, the game/question/scan/winner/answer-reveal
   actions in features/games and display.mode/display.language in features/display.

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
  removeExclusion,
  undoAward,
  revealAnswer,
  selectGame
} = require('../features/games/games.js');
const { setDisplayMode, setDisplayLanguage } = require('../features/display/display.js');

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
  { type: 'exclusion.remove', roles: ['host'], scope: 'question', run: removeExclusion },
  { type: 'award.undo', roles: ['host'], scope: 'question', run: undoAward },
  { type: 'answer.reveal', roles: ['host'], scope: 'question', run: revealAnswer },
  { type: '*', roles: ['host'], scope: 'question', run: unknownAction }
];

module.exports = { actions };
