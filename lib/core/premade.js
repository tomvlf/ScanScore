'use strict';

/* Premade quiz content shipped with the app (premade/quiz.json + premade/
   images/). Every new room is seeded with this quiz at creation; see the
   rooms feature. The manifest is validated field by field and image paths
   are contained under premade/, so a damaged or tampered manifest can never
   write outside its directory. Results are cached per rootDir. */

const fs = require('node:fs');
const path = require('node:path');
const { txt, integer, imageMime } = require('./util.js');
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
    questions.push({ prompt, answer, points, layout, image });
  }
  return { title, languagePrimary, languageSecondary, questions };
}

module.exports = { loadPremadeQuiz };
