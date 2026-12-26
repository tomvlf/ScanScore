// @ts-check
'use strict';
/* Pure helpers shared by server.js. No process/env/DB dependencies so this
   module can also be loaded directly by unit tests. */
const crypto = require('crypto');
const { DEFAULT_TIME_LIMIT, MAX_TIME_LIMIT } = require('./constants.js');
/** @param {number} n */
const b64 = n => crypto.randomBytes(n).toString('base64url');
/**
 * @param {Buffer} a
 * @param {Buffer} b
 */
const safeEq = (a, b) => a.length === b.length && crypto.timingSafeEqual(a, b);
/**
 * @param {string | Buffer} pepper
 * @returns {(x: string | Buffer) => Buffer}
 */
const makeHmac = pepper => x => crypto.createHmac('sha256', pepper).update(x).digest();
/**
 * @param {unknown} value
 * @param {string} [roomName]
 */
function strongPassword(value, roomName = '') {
  if (typeof value !== 'string' || value.length < 16 || value.length > 128) return false;
  const normalized = value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '');
  const common = [
    'password',
    'passwordpassword',
    '1234567890',
    '1234567890123456',
    'qwertyqwerty',
    'qwertyuiopqwerty',
    'letmeinletmein',
    'welcomewelcome',
    'changemechangeme',
    'scorescanscorescan',
    'adminadminadmin',
    'iloveyouiloveyou',
    'footballfootball',
    'monkeymonkeymonkey'
  ];
  if (
    common.some(value => normalized === value) ||
    /(.)\1{5,}/u.test(value) ||
    /(0123456789|9876543210|abcdefghijklmnopqrstuvwxyz|qwertyuiopasdfghjkl)/.test(normalized)
  )
    return false;
  if (
    roomName &&
    normalized.includes(
      roomName
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[^a-z0-9]+/g, '')
    )
  )
    return false;
  const groups = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter(pattern => pattern.test(value)).length;
  return new Set(value).size >= 8 && groups >= 2;
}
/**
 * @param {unknown} x
 * @param {number} [n]
 * @returns {string | null}
 */
function txt(x, n = 80) {
  return typeof x === 'string' && x.trim().length && x.trim().length <= n ? x.trim() : null;
}
/**
 * @param {number} x
 * @param {number} a
 * @param {number} b
 * @returns {number | null}
 */
function integer(x, a, b) {
  return Number.isSafeInteger(x) && x >= a && x <= b ? x : null;
}
/* The timer of a question from a client, an import or the premade quiz. Without
   one it gets the default; null when it is not a valid number of seconds. */
/**
 * @param {any} x
 * @returns {number | null}
 */
function timeLimit(x) {
  return x === undefined || x === null || x === '' ? DEFAULT_TIME_LIMIT : integer(x, 0, MAX_TIME_LIMIT);
}
/**
 * @param {unknown} x
 * @returns {boolean}
 */
function validUuid(x) {
  return typeof x === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(x);
}
/**
 * @param {unknown} data
 * @returns {string | null}
 */
function imageMime(data) {
  if (!Buffer.isBuffer(data) || data.length < 12) return null;
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP')
    return 'image/webp';
  return null;
}
/**
 * @param {Map<string, number[]>} map
 * @param {string} key
 * @param {number} max
 * @param {number} ms
 * @returns {boolean}
 */
function limited(map, key, max, ms) {
  const now = Date.now(),
    a = (map.get(key) || []).filter(t => now - t < ms);
  a.push(now);
  map.set(key, a);
  if (map.size > 1000) for (const [name, times] of map) if (!times.some(t => now - t < ms)) map.delete(name);
  return a.length > max;
}
/**
 * First free quiz title: the base itself, else "<base> (kopie N)".
 * @param {string} base
 * @param {Set<string>} taken lowercased titles already used in the room
 * @returns {string}
 */
function uniqueQuizTitle(base, taken) {
  if (!taken.has(base.toLowerCase())) return base;
  const stem = base.length > 105 ? base.slice(0, 105) : base;
  for (let n = 2; ; n++) {
    const candidate = `${stem} (kopie ${n})`;
    if (candidate.length <= 120 && !taken.has(candidate.toLowerCase())) return candidate;
  }
}
/**
 * True when an error means the database cannot be reached or used right now,
 * so the client may retry. The pg pool reports its connection timeouts and
 * dropped connections without an error code, hence the message check.
 * @param {any} error
 * @returns {boolean}
 */
function databaseUnavailable(error) {
  const code = String(error?.code || '');
  return (
    /^(08|42|53|57)/.test(code) ||
    [
      'ECONNREFUSED',
      'ECONNRESET',
      'EPIPE',
      'ETIMEDOUT',
      'ENETUNREACH',
      'EHOSTUNREACH',
      'ENOTFOUND',
      'EAI_AGAIN'
    ].includes(code) ||
    /^(Connection terminated|timeout exceeded when trying to connect|Client has encountered a connection error)/.test(
      String(error?.message || '')
    )
  );
}
/** @param {number} ms */
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
module.exports = {
  b64,
  safeEq,
  makeHmac,
  strongPassword,
  txt,
  integer,
  timeLimit,
  validUuid,
  imageMime,
  limited,
  uniqueQuizTitle,
  databaseUnavailable,
  sleep
};
