'use strict';

/* Shared limits and timeouts. Pure values — safe to require anywhere. */

module.exports = {
  SESSION_TTL_SECONDS: 24 * 60 * 60,
  LOGIN_PAIR_LIMIT: 8,
  LOGIN_ROOM_DELAY_THRESHOLD: 30,
  HASH_CONCURRENCY: 2,
  MAX_IMAGE_READS: 6,
  IMAGE_TYPES: new Set(['image/jpeg', 'image/png', 'image/webp']),
  MAX_IMAGE_BYTES: 5 * 1024 * 1024
};
