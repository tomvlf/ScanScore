'use strict';

/* Premade quiz content shipped with the app (premade/quiz.json + premade/
   images/). Every room receives this quiz exactly once: new rooms at creation
   (rooms feature), rooms that predate it at their next host login (sessions
   feature). rooms.premade_seeded records the delivery, so a host who deletes
   the quiz does not get it back. The manifest is validated field by field and
   image paths are contained under premade/, so a damaged or tampered manifest
   can never read outside its directory. Results are cached per rootDir. */

const fs = require('node:fs');
const path = require('node:path');
const { txt, integer, imageMime, uniqueQuizTitle } = require('./util.js');
const { QUIZ_LAYOUTS } = require('./constants.js');

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const cache = new Map();

/* Returns null when no premade quiz is shipped (or it cannot be loaded);
   callers must treat a null result as "seed nothing". Throws only for
   programming errors, never for content problems: every content problem
   rejects the whole quiz by returning null. */
function loadPremadeQuiz(rootDir) {
  if (cache.has(rootDir)) return cache.get(rootDir);
  let result = null;
  try {
    result = readManifest(rootDir);
  } catch {
    result = null;
  }
  cache.set(rootDir, result);
  return result;
}

function readManifest(rootDir) {
  const dir = path.join(rootDir, 'premade');
  const raw = JSON.parse(fs.readFileSync(path.join(dir, 'quiz.json'), 'utf8'));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const title = txt(raw.title, 120);
  const languagePrimary = txt(raw.languagePrimary, 40) || 'Nederlands';
  const languageSecondary = txt(raw.languageSecondary, 40) || 'English';
  if (!title || !Array.isArray(raw.questions) || !raw.questions.length || raw.questions.length > 100) return null;
  const questions = [];
  for (const item of raw.questions) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const prompt = txt(item.prompt, 500);
    const points = integer(item.points, 1, 1000000) ?? 10;
    if (!prompt) return null;
    let answer = null;
    if (item.answer !== undefined && item.answer !== null && item.answer !== '') {
      if (typeof item.answer !== 'string' || !txt(item.answer, 500)) return null;
      answer = txt(item.answer, 500);
    }
    let promptAlt = null;
    if (item.promptAlt !== undefined && item.promptAlt !== null && item.promptAlt !== '') {
      if (typeof item.promptAlt !== 'string' || !txt(item.promptAlt, 500)) return null;
      promptAlt = txt(item.promptAlt, 500);
    }
    let answerAlt = null;
    if (item.answerAlt !== undefined && item.answerAlt !== null && item.answerAlt !== '') {
      if (typeof item.answerAlt !== 'string' || !txt(item.answerAlt, 500)) return null;
      answerAlt = txt(item.answerAlt, 500);
    }
    const layout = QUIZ_LAYOUTS.includes(item.layout) ? item.layout : 'stacked';
    let image = null;
    if (item.image !== undefined && item.image !== null && item.image !== '') {
      if (typeof item.image !== 'string') return null;
      const file = path.resolve(dir, item.image);
      if (!file.startsWith(dir + path.sep)) return null;
      const data = fs.readFileSync(file);
      const mime = imageMime(data);
      if (!IMAGE_TYPES.has(mime)) return null;
      image = { mime, data };
    }
    questions.push({ prompt, promptAlt, answer, answerAlt, points, layout, image });
  }
  return { title, languagePrimary, languageSecondary, questions };
}

function createPremade(ctx) {
  const { sec } = ctx;
  let reportedMissing = false;

  /* Insert the premade quiz into a room and mark the room as seeded. The
     caller holds an open transaction and either just created the room or
     locked its row. Runs in a savepoint: a failing seed never breaks the
     caller's transaction and leaves the room unmarked, so the next host login
     tries again. */
  async function seedRoom(c, roomId, sessionId, reqId, req) {
    const premade = loadPremadeQuiz(ctx.deps.rootDir);
    if (!premade) {
      if (!reportedMissing) sec.log('warning', 'premade_quiz_unavailable');
      reportedMissing = true;
      return;
    }
    await c.query('SAVEPOINT premade_quiz');
    try {
      const taken = new Set(
        (await c.query('SELECT lower(btrim(title)) AS t FROM quizzes WHERE room_id=$1', [roomId])).rows.map(r => r.t)
      );
      const quiz = (
        await c.query(
          'INSERT INTO quizzes(room_id,title,language_primary,language_secondary) VALUES($1,$2,$3,$4) RETURNING id',
          [roomId, uniqueQuizTitle(premade.title, taken), premade.languagePrimary, premade.languageSecondary]
        )
      ).rows[0];
      for (let i = 0; i < premade.questions.length; i++) {
        const q = premade.questions[i];
        let imageId = null;
        if (q.image) {
          // premade=true keeps shipped images out of the room's image quota.
          imageId = (
            await c.query(
              'INSERT INTO quiz_images(room_id,mime,bytes,data,premade) VALUES($1,$2,$3,$4,true) RETURNING id',
              [roomId, q.image.mime, q.image.data.length, q.image.data]
            )
          ).rows[0].id;
        }
        await c.query(
          'INSERT INTO quiz_questions(quiz_id,ordinal,prompt,prompt_alt,answer,answer_alt,points,layout,image_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
          [quiz.id, i + 1, q.prompt, q.promptAlt, q.answer, q.answerAlt, q.points, q.layout, imageId]
        );
      }
      await c.query('UPDATE rooms SET premade_seeded=true WHERE id=$1', [roomId]);
      await ctx.store.audit(c, roomId, sessionId, 'premade_quiz_seeded', 'ok', reqId, req, {
        questions: premade.questions.length
      });
      await c.query('RELEASE SAVEPOINT premade_quiz');
    } catch (error) {
      await c.query('ROLLBACK TO SAVEPOINT premade_quiz');
      await c.query('RELEASE SAVEPOINT premade_quiz');
      sec.log('warning', 'premade_seed_failed', { reason: error.code || error.message });
    }
  }

  /* Deliver the quiz to a room that never received it. `room` is the row the
     caller already read, so rooms that have it cost no extra query. The room
     lock plus the re-check keep parallel logins from seeding twice. Never
     throws: a login must succeed without the quiz. */
  async function ensureRoom(c, room, reqId, req) {
    if (room.premade_seeded !== false) return;
    try {
      await c.query('BEGIN');
      const current = (await c.query('SELECT premade_seeded FROM rooms WHERE id=$1 FOR UPDATE', [room.id])).rows[0];
      if (current && !current.premade_seeded) await seedRoom(c, room.id, room.session_id, reqId, req);
      await c.query('COMMIT');
    } catch (error) {
      await c.query('ROLLBACK').catch(() => {});
      sec.log('warning', 'premade_seed_failed', { reason: error.code || error.message });
    }
  }

  return { seedRoom, ensureRoom };
}

module.exports = { loadPremadeQuiz, createPremade };
