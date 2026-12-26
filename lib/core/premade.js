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
const { txt, integer, timeLimit, imageMime, uniqueQuizTitle } = require('./util.js');
const { QUIZ_LAYOUTS, MAX_ROUND_TITLE } = require('./constants.js');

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
    const limit = timeLimit(item.timeLimit);
    if (!prompt || limit === null) return null;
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
    // A round title makes this the first question of a round.
    const titles = [item.roundTitle, item.roundTitleAlt].map(value =>
      value === undefined || value === null || value === '' ? null : txt(value, MAX_ROUND_TITLE) || false
    );
    if (titles.includes(false)) return null;
    const [roundTitle, roundTitleAlt] = [titles[0], titles[0] ? titles[1] : null];
    const layout = QUIZ_LAYOUTS.includes(item.layout) ? item.layout : 'stacked';
    const image = readImage(dir, item.image);
    const roundImage = roundTitle ? readImage(dir, item.roundImage) : null;
    if (image === false || roundImage === false) return null;
    questions.push({
      prompt,
      promptAlt,
      answer,
      answerAlt,
      points,
      layout,
      image,
      roundTitle,
      roundTitleAlt,
      roundImage,
      timeLimit: limit
    });
  }
  return { title, languagePrimary, languageSecondary, questions };
}

/* An optional picture under premade/: null when there is none, false when the
   path or the file is not acceptable. */
function readImage(dir, name) {
  if (name === undefined || name === null || name === '') return null;
  if (typeof name !== 'string') return false;
  const file = path.resolve(dir, name);
  if (!file.startsWith(dir + path.sep)) return false;
  const data = fs.readFileSync(file);
  const mime = imageMime(data);
  return IMAGE_TYPES.has(mime) ? { mime, data } : false;
}

function createPremade(ctx) {
  const { sec } = ctx;
  let reportedMissing = false;

  // premade=true keeps shipped images out of the room's image quota.
  async function insertImage(c, roomId, image) {
    if (!image) return null;
    const inserted = await c.query(
      'INSERT INTO quiz_images(room_id,mime,bytes,data,premade) VALUES($1,$2,$3,$4,true) RETURNING id',
      [roomId, image.mime, image.data.length, image.data]
    );
    return inserted.rows[0].id;
  }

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
        const imageId = await insertImage(c, roomId, q.image);
        const roundImageId = await insertImage(c, roomId, q.roundImage);
        await c.query(
          'INSERT INTO quiz_questions(quiz_id,ordinal,prompt,prompt_alt,answer,answer_alt,points,layout,image_id,round_title,round_title_alt,round_image_id,time_limit) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',
          [
            quiz.id,
            i + 1,
            q.prompt,
            q.promptAlt,
            q.answer,
            q.answerAlt,
            q.points,
            q.layout,
            imageId,
            q.roundTitle,
            q.roundTitleAlt,
            roundImageId,
            q.timeLimit
          ]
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
