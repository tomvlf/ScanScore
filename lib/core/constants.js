// @ts-check
'use strict';

/* Shared limits and timeouts. Pure values — safe to require anywhere. */

module.exports = {
  SESSION_TTL_SECONDS: 24 * 60 * 60,
  LOGIN_PAIR_LIMIT: 8,
  LOGIN_ROOM_DELAY_THRESHOLD: 30,
  HASH_CONCURRENCY: 2,
  /* Below the 60 second idle timeout that reverse proxies commonly use. */
  WS_HEARTBEAT_MS: 25000,
  MAX_IMAGE_READS: 6,
  IMAGE_TYPES: new Set(['image/jpeg', 'image/png', 'image/webp']),
  MAX_IMAGE_BYTES: 5 * 1024 * 1024,
  /* What the big screen can show: see public/scoreboard.js. */
  DISPLAY_MODES: ['scores', 'question', 'round', 'podium'],
  MAX_ROUND_TITLE: 80,
  /* Seconds to answer a question; 0 means no timer. */
  DEFAULT_TIME_LIMIT: 60,
  MAX_TIME_LIMIT: 3600,
  QUIZ_LAYOUTS: ['stacked', 'split', 'overlay', 'text'],
  MAX_QUIZ_QUESTIONS: 100,
  MAX_IMPORT_BYTES: 32 * 1024 * 1024,
  MAX_IMPORT_QUIZZES: 50,
  MAX_IMPORT_IMAGES: 200,
  INVITE_CLIENT_LIMIT: 10,
  INVITE_GLOBAL_LIMIT: 100,
  INVITE_WINDOW_MS: 15 * 60e3,
  PAIR_CLIENT_LIMIT: 10,
  PAIR_GLOBAL_LIMIT: 100,
  PAIR_WINDOW_MS: 15 * 60e3,
  PAIR_TTL_SECONDS: 600,
  /* A waiting screen renews its request every 10 minutes and asks every 3
     seconds whether a host approved it. */
  SCREEN_REQUEST_CLIENT_LIMIT: 30,
  SCREEN_REQUEST_GLOBAL_LIMIT: 300,
  SCREEN_CLAIM_CLIENT_LIMIT: 1500,
  SCREEN_APPROVE_CLIENT_LIMIT: 30,
  /* How long an approved screen has to pick up its session. */
  SCREEN_CLAIM_SECONDS: 60,
  PAIR_CODE_LENGTH: 8,
  PAIR_CODE_ALPHABET: 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
};
