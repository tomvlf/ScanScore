'use strict';

/* Security primitives shared by the HTTP and WebSocket layers: response
   headers, client IP resolution, body readers, rate-limit buckets, structured
   logging and the bounded scrypt hash queue. One instance per app (createApp). */

const crypto = require('node:crypto');
const { b64, safeEq, makeHmac, strongPassword, limited } = require('./util.js');
const { HASH_CONCURRENCY } = require('./constants.js');

function createSecurity(config, deps = {}) {
  const stdout = deps.stdout || process.stdout;
  const hmac = makeHmac(config.pepper);

  const ipBuckets = new Map();
  const authBuckets = new Map();
  const connections = new Map();
  const imageBuckets = new Map();
  const imageReadBuckets = new Map();
  const quizBuckets = new Map();
  const exportBuckets = new Map();
  const importBuckets = new Map();
  const inviteBuckets = new Map();
  const pairBuckets = new Map();
  const staticBuckets = new Map();
  const hashQueue = [];
  let hashActive = 0;
  const imageReads = { inFlight: 0 };

  function log(level, event, meta = {}) {
    stdout.write(JSON.stringify({ ts: new Date().toISOString(), level, event, ...meta }) + '\n');
  }

  function ip(req) {
    const forwarded = String(req.headers['x-forwarded-for'] || '')
      .split(',')
      .map(value => value.trim())
      .filter(Boolean);
    return config.trustProxyHops && forwarded.length >= config.trustProxyHops
      ? forwarded[forwarded.length - config.trustProxyHops]
      : req.socket.remoteAddress || 'unknown';
  }

  function sec(res, type = 'application/json; charset=utf-8') {
    const headers = {
      'Content-Type': type,
      'Content-Security-Policy':
        "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'X-Permitted-Cross-Domain-Policies': 'none',
      'Origin-Agent-Cluster': '?1',
      'Referrer-Policy': 'no-referrer',
      'Permissions-Policy': 'camera=(self), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Cache-Control': 'no-store'
    };
    for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
    if (config.production) res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload');
  }

  function read(req, max = 4096) {
    return new Promise((ok, no) => {
      let s = '',
        n = 0;
      req.on('data', c => {
        n += c.length;
        if (n > max) {
          req.removeAllListeners('data');
          req.resume();
          no(Error('large'));
        } else s += c;
      });
      req.on('end', () => {
        try {
          ok(JSON.parse(s || '{}'));
        } catch {
          no(Error('json'));
        }
      });
      req.on('error', no);
    });
  }

  function readBuffer(req, max) {
    return new Promise((ok, no) => {
      const chunks = [];
      let n = 0;
      req.on('data', c => {
        n += c.length;
        if (n > max) {
          req.removeAllListeners('data');
          req.resume();
          no(Error('large'));
        } else chunks.push(c);
      });
      req.on('end', () => ok(Buffer.concat(chunks)));
      req.on('error', no);
    });
  }

  function drainHashes() {
    while (hashActive < HASH_CONCURRENCY && hashQueue.length) {
      hashActive++;
      const job = hashQueue.shift();
      crypto.scrypt(
        job.secret + config.pepper,
        job.salt,
        64,
        { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 },
        (error, key) => {
          hashActive--;
          if (error) job.reject(error);
          else job.resolve(key.toString('base64'));
          drainHashes();
        }
      );
    }
  }

  function scrypt(secret, salt) {
    return new Promise((resolve, reject) => {
      if (hashQueue.length >= 8) {
        const error = Error('hash queue full');
        error.code = 'RESOURCE_BUSY';
        log('warning', 'hash_queue_full', { depth: hashQueue.length });
        reject(error);
        return;
      }
      hashQueue.push({ secret, salt, resolve, reject });
      if (hashQueue.length >= 4) log('warning', 'hash_queue_depth', { depth: hashQueue.length, active: hashActive });
      drainHashes();
    });
  }

  async function passHash(secret, roomName) {
    if (!strongPassword(secret, roomName)) throw Object.assign(Error('weak_password'), { status: 400 });
    const salt = b64(16);
    return `scrypt$${salt}$${await scrypt(secret, salt)}`;
  }

  async function passOk(secret, hash) {
    try {
      const [, salt, expected] = hash.split('$');
      return safeEq(Buffer.from(await scrypt(secret, salt)), Buffer.from(expected));
    } catch (error) {
      if (error.code === 'RESOURCE_BUSY') throw error;
      return false;
    }
  }

  const DUMMY_PASSWORD_HASH = `scrypt$${'A'.repeat(22)}$${Buffer.alloc(64).toString('base64')}`;

  /* Named rate-limit buckets, so route declarations can reference them by
     name (see lib/http/routes.js and the router's startup validation). */
  const buckets = {
    ip: ipBuckets,
    auth: authBuckets,
    connections,
    image: imageBuckets,
    imageRead: imageReadBuckets,
    quiz: quizBuckets,
    export: exportBuckets,
    import: importBuckets,
    invite: inviteBuckets,
    pair: pairBuckets,
    screenRequest: new Map(),
    screenClaim: new Map(),
    screenApprove: new Map(),
    static: staticBuckets
  };

  function encQr(s) {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', config.qrKey, iv);
    const ct = Buffer.concat([c.update(s, 'utf8'), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), ct]);
  }

  return {
    log,
    ip,
    sec,
    read,
    readBuffer,
    scrypt,
    passHash,
    passOk,
    encQr,
    hmac,
    limited: (map, key, max, ms) => limited(map, key, max, ms),
    ipBuckets,
    authBuckets,
    connections,
    imageBuckets,
    imageReadBuckets,
    quizBuckets,
    exportBuckets,
    importBuckets,
    inviteBuckets,
    pairBuckets,
    staticBuckets,
    imageReads,
    buckets,
    DUMMY_PASSWORD_HASH
  };
}

module.exports = { createSecurity };
