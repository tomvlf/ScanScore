// @ts-check
'use strict';

/* Environment parsing. Pure with respect to the database and network: pass an
   env object (defaults to process.env) and the repository root directory. */

const fs = require('node:fs');
const path = require('node:path');

/**
 * @param {Record<string, string | undefined>} env
 * @param {string} fileEnv
 * @param {string} valueEnv
 * @returns {string | undefined}
 */
function secret(env, fileEnv, valueEnv) {
  const file = env[fileEnv];
  if (file) return fs.readFileSync(file, 'utf8').trim();
  return env[valueEnv];
}

/**
 * @param {Record<string, string | undefined>} env
 * @returns {number}
 */
function proxyHops(env) {
  const raw = env.TRUST_PROXY_HOPS ?? (env.TRUST_PROXY === '1' ? '1' : '0');
  const value = Number(raw);
  return Number.isInteger(value) && value >= 0 && value <= 8 ? value : 0;
}

/**
 * @param {Record<string, string>} env
 * @param {string} rootDir
 */
function loadConfig(env, rootDir) {
  const databaseUrl = secret(env, 'DATABASE_URL_FILE', 'DATABASE_URL');
  const pepper = secret(env, 'SECRET_PEPPER_FILE', 'SECRET_PEPPER');
  const qrSecret = secret(env, 'QR_ENCRYPTION_KEY_FILE', 'QR_ENCRYPTION_KEY');
  const qrKey = Buffer.from(qrSecret || '', 'base64');
  if (!databaseUrl || !pepper || qrKey.length !== 32) {
    throw new Error('Database URL, secret pepper and 32-byte QR encryption key are required');
  }
  const inviteCode = secret(env, 'ROOM_INVITE_CODE_FILE', 'ROOM_INVITE_CODE');
  const quotaMb = Number(env.ROOM_IMAGE_QUOTA_MB);
  return {
    env,
    rootDir,
    publicDir: path.join(rootDir, 'public'),
    vendorFiles: {
      '/vendor/html5-qrcode.min.js': path.join(rootDir, 'node_modules', 'html5-qrcode', 'html5-qrcode.min.js'),
      '/vendor/qrcode.js': path.join(rootDir, 'node_modules', 'qrcode-generator', 'dist', 'qrcode.js')
    },
    databaseUrl,
    pepper,
    qrKey,
    port: +(env.PORT || 8080),
    origins: (env.ALLOWED_ORIGINS || 'http://localhost:8080')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean),
    trustProxyHops: proxyHops(env),
    production: env.NODE_ENV === 'production',
    dbPoolMax: +env.DB_POOL_MAX || 10,
    dbSsl: env.DB_SSL === '1' ? { rejectUnauthorized: true, ca: env.DB_CA } : false,
    // Optional invite code for room creation; an empty value means open
    // registration. The image quota defaults to 250 MB per room.
    roomInviteCode: inviteCode ? inviteCode : null,
    roomImageQuotaMb: Number.isFinite(quotaMb) && quotaMb > 0 ? quotaMb : 250
  };
}

module.exports = { loadConfig };
