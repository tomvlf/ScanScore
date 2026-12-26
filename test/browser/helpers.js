'use strict';

/* Helpers for the browser suite (test/browser/): a WebSocket client that
drives the app the same way the host page does (HTTP login, then ticket auth
over WebSocket, then actions), and a tiny encoder for a valid PNG quiz image.
Real camera scanning stays a manual check; players and winners are added over
WebSocket from the suite instead. */

const zlib = require('node:zlib');
const WebSocket = require('ws');

class WsClient {
  constructor(baseUrl, roomName, secret, role) {
    this.baseUrl = baseUrl;
    this.roomName = roomName;
    this.secret = secret;
    this.role = role;
    this.queue = [];
    this.waiters = [];
    this.lastRevision = -1;
    this.closed = null;
  }

  async connect() {
    const login = await fetch(`${this.baseUrl}/api/session?role=${this.role}`, {
      method: 'POST',
      headers: { origin: this.baseUrl, 'content-type': 'application/json' },
      body: JSON.stringify({ roomName: this.roomName, secret: this.secret })
    });
    if (!login.ok) throw new Error(`login as ${this.role} failed with status ${login.status}`);
    const { socketTicket } = await login.json();
    // Its own client address, as a second device has: the server allows 8
    // sockets per minute per address and the browser pages already need most.
    this.ws = new WebSocket(this.baseUrl.replace(/^http/, 'ws') + '/ws', {
      headers: { Origin: this.baseUrl, 'X-Forwarded-For': this.role === 'host' ? '192.0.2.1' : '192.0.2.2' }
    });
    this.ws.on('message', data => this.push(JSON.parse(data.toString())));
    this.closed = new Promise(resolve => this.ws.once('close', code => resolve(code)));
    await new Promise((ok, no) => {
      this.ws.once('open', ok);
      this.ws.once('error', no);
    });
    this.send({ type: 'auth', role: this.role, socketTicket });
    return this.next(message => message.type === 'auth.ok');
  }

  push(message) {
    if (message.type === 'state' || message.type === 'auth.ok') this.lastRevision = message.state.revision;
    const index = this.waiters.findIndex(waiter => waiter.pred(message));
    if (index >= 0) {
      const [waiter] = this.waiters.splice(index, 1);
      clearTimeout(waiter.timer);
      waiter.ok(message);
    } else this.queue.push(message);
  }

  next(pred, timeout = 15000) {
    const index = this.queue.findIndex(pred);
    if (index >= 0) return Promise.resolve(this.queue.splice(index, 1)[0]);
    return new Promise((ok, no) => {
      const waiter = {
        pred,
        ok,
        no,
        timer: setTimeout(() => no(new Error('timed out waiting for a WebSocket message')), timeout)
      };
      this.waiters.push(waiter);
    });
  }

  send(message) {
    this.ws.send(JSON.stringify(message));
  }

  /* Read-only state snapshot of the room (game.select is allowed for both
     roles). Stale snapshots may still sit in the queue from earlier
     broadcasts, so they are dropped and the answer is guarded by revision. */
  async state() {
    this.queue = this.queue.filter(message => message.type !== 'state');
    const min = this.lastRevision;
    this.send({ type: 'game.select', gameId: null });
    const message = await this.next(message => message.type === 'state' && message.state.revision >= min);
    return message.state;
  }

  /* Send an action and wait for the broadcast state that reflects it. The
     revision guard skips stale states that may still sit in the queue. */
  async action(type, payload = {}, pred = () => true) {
    const min = this.lastRevision;
    this.send({ type, ...payload });
    return this.next(message => message.type === 'state' && message.state.revision > min && pred(message.state));
  }

  close() {
    this.ws?.close();
  }
}

/* CRC32 (IEEE) for PNG chunks. */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const name = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([length, name, data, crc]);
}

/* A valid solid-color PNG (8-bit RGB) that Chromium can decode, so
   naturalWidth > 0 proves the image really loaded. */
function pngBuffer(width, height, [r, g, b]) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type RGB
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    for (let x = 0; x < width; x++) {
      raw[row + 1 + x * 3] = r;
      raw[row + 2 + x * 3] = g;
      raw[row + 3 + x * 3] = b;
    }
  }
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

module.exports = { WsClient, pngBuffer };
