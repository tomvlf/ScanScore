// @ts-check
'use strict';

/* Shared limits and timeouts. Pure values — safe to require anywhere. */

module.exports = {
  SESSION_TTL_SECONDS: 24 * 60 * 60,
  LOGIN_PAIR_LIMIT: 8,
  LOGIN_ROOM_DELAY_THRESHOLD: 30,
  HASH_CONCURRENCY: 2,
  MAX_IMAGE_READS: 6,
  IMAGE_TYPES: new Set(['image/jpeg', 'image/png', 'image/webp']),
  MAX_IMAGE_BYTES: 5 * 1024 * 1024,
  QUIZ_LAYOUTS: ['stacked', 'split', 'overlay', 'text'],
  MAX_QUIZ_QUESTIONS: 100,
  MAX_IMPORT_BYTES: 32 * 1024 * 1024,
  MAX_IMPORT_QUIZZES: 50,
  MAX_IMPORT_IMAGES: 200,
  INVITE_CLIENT_LIMIT: 10,
  INVITE_GLOBAL_LIMIT: 100,
  INVITE_WINDOW_MS: 15 * 60e3
};
