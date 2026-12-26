// @ts-check
'use strict';

/* Pure quiz export/import format. buildQuizExport() serializes quiz rows
   (including image bytes) into a versioned, self-contained JSON document;
   parseQuizExport() strictly validates and normalizes an imported document.
   No DB/env dependencies, so unit tests can load this module directly. */

const { txt, integer, timeLimit, imageMime } = require('../../core/util.js');
const {
  IMAGE_TYPES,
  MAX_IMAGE_BYTES,
  QUIZ_LAYOUTS,
  MAX_QUIZ_QUESTIONS,
  MAX_ROUND_TITLE,
  DEFAULT_TIME_LIMIT,
  MAX_IMPORT_QUIZZES,
  MAX_IMPORT_IMAGES
} = require('../../core/constants.js');

const EXPORT_FORMAT = 'scanscore-quiz-export';
const EXPORT_VERSION = 1;
const IMAGE_KEY_PATTERN = /^img-[A-Za-z0-9_-]{1,40}$/;

/**
 * @typedef {object} ExportImageInput
 * @property {string} id
 * @property {string} mime
 * @property {Buffer} data
 */

/**
 * @typedef {object} ExportQuestionInput
 * @property {number} ordinal
 * @property {string} prompt
 * @property {string} [promptAlt]
 * @property {string} [answer]
 * @property {string} [answerAlt]
 * @property {number} points
 * @property {string} layout
 * @property {string} [imageId]
 * @property {string | null} [roundTitle]
 * @property {string | null} [roundTitleAlt]
 * @property {string | null} [roundImageId]
 * @property {number} [timeLimit]
 */

/**
 * @typedef {object} ExportQuizInput
 * @property {string} title
 * @property {string} [languagePrimary]
 * @property {string} [languageSecondary]
 * @property {ExportQuestionInput[]} [questions]
 * @property {ExportImageInput[]} [images]
 */

/**
 * @param {string} code
 * @returns {never}
 */
function fail(code) {
  throw Object.assign(Error(code), { code });
}

/* The optional round titles of a question from a client or an import. A title
   makes it the first question of a round; a translation needs a title. Returns
   null when a title is not text or too long. */
/** @param {any} item */
function roundTitles(item) {
  const titles = [item?.roundTitle, item?.roundTitleAlt].map(value =>
    value === undefined || value === null || value === '' ? null : txt(value, MAX_ROUND_TITLE) || false
  );
  if (titles.includes(false)) return null;
  return { roundTitle: titles[0], roundTitleAlt: titles[0] ? titles[1] : null };
}

/* quizzes: [{ title, languagePrimary, languageSecondary,
   questions: [{ ordinal, prompt, promptAlt, answer, answerAlt, points, layout, imageId,
     roundTitle, roundTitleAlt, roundImageId, timeLimit }],
   images: [{ id, mime, data(Buffer) }] }] — ids are replaced by local keys. */
/**
 * @param {ExportQuizInput[]} quizzes
 * @param {string} [exportedAt]
 */
function buildQuizExport(quizzes, exportedAt = new Date().toISOString()) {
  return {
    app: 'scanscore',
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt,
    quizzes: quizzes.map(quiz => {
      const keys = new Map();
      let counter = 0;
      const images = (quiz.images || []).map(image => {
        const key = `img-${++counter}`;
        keys.set(image.id, key);
        return { key, mime: image.mime, data: image.data.toString('base64') };
      });
      return {
        title: quiz.title,
        languagePrimary: quiz.languagePrimary,
        languageSecondary: quiz.languageSecondary,
        questions: (quiz.questions || []).map(question => ({
          ordinal: question.ordinal,
          prompt: question.prompt,
          promptAlt: question.promptAlt ?? null,
          answer: question.answer ?? null,
          answerAlt: question.answerAlt ?? null,
          points: question.points,
          layout: question.layout,
          timeLimit: question.timeLimit ?? DEFAULT_TIME_LIMIT,
          roundTitle: question.roundTitle ?? null,
          roundTitleAlt: question.roundTitleAlt ?? null,
          roundImage: (question.roundImageId && keys.get(question.roundImageId)) || null,
          image: question.imageId && keys.has(question.imageId) ? keys.get(question.imageId) : null
        })),
        images
      };
    })
  };
}

/* Returns normalized quizzes:
   [{ title, languagePrimary, languageSecondary,
      questions: [{ ordinal, prompt, promptAlt, answer, answerAlt, points, layout, image(key|null),
        roundTitle, roundTitleAlt, roundImage(key|null), timeLimit }],
      images: [{ key, mime, bytes(Buffer) }] }]
   Throws Error with .code for every rejection ('format', 'version', …). */
/**
 * @param {any} doc The parsed, untrusted import document.
 */
function parseQuizExport(doc) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) fail('format');
  if (doc.app !== 'scanscore' || doc.format !== EXPORT_FORMAT) fail('format');
  if (doc.version !== EXPORT_VERSION) fail('version');
  const list = doc.quizzes;
  if (!Array.isArray(list) || !list.length || list.length > MAX_IMPORT_QUIZZES) fail('quizzes');
  return list.map(raw => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('quiz');
    const title = txt(raw.title, 120),
      languagePrimary = raw.languagePrimary === undefined ? 'Nederlands' : txt(raw.languagePrimary, 40),
      languageSecondary = raw.languageSecondary === undefined ? 'English' : txt(raw.languageSecondary, 40);
    if (!title || !languagePrimary || !languageSecondary) fail('quiz');
    /** @type {any[]} Raw question objects, validated field by field below. */
    const rawQuestions = Array.isArray(raw.questions) ? raw.questions : [];
    if (!rawQuestions.length || rawQuestions.length > MAX_QUIZ_QUESTIONS) fail('questions');
    const rawImages = Array.isArray(raw.images) ? raw.images : [];
    if (rawImages.length > MAX_IMPORT_IMAGES) fail('images');
    const images = new Map();
    for (const raw of rawImages) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('image');
      if (typeof raw.key !== 'string' || !IMAGE_KEY_PATTERN.test(raw.key)) fail('image');
      if (images.has(raw.key)) fail('image');
      if (!IMAGE_TYPES.has(raw.mime)) fail('image');
      if (typeof raw.data !== 'string' || !raw.data.length || raw.data.length % 4 !== 0) fail('image');
      const bytes = Buffer.from(raw.data, 'base64');
      if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) fail('image');
      if (bytes.toString('base64') !== raw.data) fail('image'); // strict base64, no ignored characters
      if (imageMime(bytes) !== raw.mime) fail('image');
      images.set(raw.key, { key: raw.key, mime: raw.mime, bytes });
    }
    const questions = rawQuestions.map((item, index) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) fail('question');
      const prompt = txt(item.prompt, 500),
        points = integer(item.points, 1, 1000000);
      const limit = timeLimit(item.timeLimit);
      if (!prompt || points === null || limit === null) fail('question');
      /* Optional bilingual text (promptAlt, answer, answerAlt): absent or
         empty means null; a non-string or overlong value rejects the question. */
      /** @param {string} field */
      const optionalText = field => {
        const value = item[field];
        if (value === undefined || value === null || value === '') return null;
        if (typeof value !== 'string' || !txt(value, 500)) fail('question');
        return txt(value, 500);
      };
      const promptAlt = optionalText('promptAlt'),
        answer = optionalText('answer'),
        answerAlt = optionalText('answerAlt');
      const layout = QUIZ_LAYOUTS.includes(item.layout) ? item.layout : 'stacked';
      /** @param {string} field */
      const imageRef = field => {
        const key = item[field] === undefined || item[field] === null || item[field] === '' ? null : item[field];
        if (key !== null && !images.has(key)) fail('image_ref');
        return key;
      };
      const image = imageRef('image');
      const round = roundTitles(item);
      if (!round) fail('question');
      const key = imageRef('roundImage'),
        roundImage = round.roundTitle ? key : null;
      return {
        ordinal: index + 1,
        prompt,
        promptAlt,
        answer,
        answerAlt,
        points,
        layout,
        image,
        ...round,
        roundImage,
        timeLimit: limit
      };
    });
    return { title, languagePrimary, languageSecondary, questions, images: [...images.values()] };
  });
}

module.exports = { EXPORT_FORMAT, EXPORT_VERSION, buildQuizExport, parseQuizExport, roundTitles };
