'use strict';

/* HTTP layer: REST routes (/api/session, /api/rooms, /api/quizzes incl.
   export/import, /api/images), health/readiness probes, the vendor script and
   static files from public/. One instance per app; `handle` is the
   http.createServer callback. */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { b64, safeEq, strongPassword, txt, integer, validUuid, imageMime, sleep } = require('../core/util.js');
const {
  MAX_IMAGE_READS,
  IMAGE_TYPES,
  MAX_IMAGE_BYTES,
  LOGIN_PAIR_LIMIT,
  MAX_IMPORT_BYTES,
  QUIZ_LAYOUTS,
  INVITE_CLIENT_LIMIT,
  INVITE_GLOBAL_LIMIT,
  INVITE_WINDOW_MS
} = require('../core/constants.js');
const { buildQuizExport, parseQuizExport } = require('../features/quizzes/quizTransfer.js');

function createHttpApi(ctx) {
  const { pool, config, sec, store } = ctx;
  const imageQuotaBytes = Math.floor(config.roomImageQuotaMb * 1024 * 1024);

  async function imageUpload(req, res, reqId) {
    sec.sec(res);
    if (!config.origins.includes(req.headers.origin)) {
      res.writeHead(403);
      res.end('{"error":"origin_denied"}');
      return;
    }
    const type = String(req.headers['content-type'] || '')
      .split(';')[0]
      .trim()
      .toLowerCase();
    if (!IMAGE_TYPES.has(type)) {
      res.writeHead(415);
      res.end('{"error":"unsupported_image"}');
      return;
    }
    if (sec.limited(sec.imageBuckets, sec.ip(req), 30, 15 * 60e3)) {
      res.writeHead(429);
      res.end('{"error":"rate_limited"}');
      return;
    }
    let room = await store.sessionCheck(req, 'host');
    if (!room) {
      res.writeHead(401);
      res.end('{"error":"session_expired"}');
      return;
    }
    if (sec.imageReads.inFlight >= MAX_IMAGE_READS) {
      res.writeHead(503);
      res.end('{"error":"temporarily_unavailable"}');
      return;
    }
    sec.imageReads.inFlight++;
    let data;
    try {
      data = await sec.readBuffer(req, MAX_IMAGE_BYTES);
    } catch (e) {
      sec.log('warning', 'image_rejected', { reason: e.code || e.message });
      res.writeHead(e.message === 'large' ? 413 : 400);
      res.end('{"error":"image_upload_failed"}');
      return;
    } finally {
      sec.imageReads.inFlight--;
    }
    if (!data.length || imageMime(data) !== type) {
      res.writeHead(415);
      res.end('{"error":"unsupported_image"}');
      return;
    }
    const c = await pool.connect();
    let started = false;
    try {
      await c.query('BEGIN');
      started = true;
      room = await store.savedSession(c, req, 'host');
      if (!room) {
        await c.query('ROLLBACK');
        started = false;
        res.writeHead(401);
        res.end('{"error":"session_expired"}');
        return;
      }
      // Lock the room row so parallel uploads cannot pass the quota together.
      await store.lockRoom(c, room.id);
      if ((await store.imageUsage(c, room.id)) + data.length > imageQuotaBytes) {
        await c.query('ROLLBACK');
        started = false;
        res.writeHead(413);
        res.end('{"error":"quota_exceeded"}');
        return;
      }
      const image = (
        await c.query('INSERT INTO quiz_images(room_id,mime,bytes,data) VALUES($1,$2,$3,$4) RETURNING id', [
          room.id,
          type,
          data.length,
          data
        ])
      ).rows[0];
      await store.audit(c, room.id, room.session_id, 'image_uploaded', 'ok', reqId, req, {
        imageId: image.id,
        bytes: data.length,
        mime: type
      });
      await c.query('COMMIT');
      started = false;
      res.writeHead(201);
      res.end(JSON.stringify({ id: image.id, mime: type, bytes: data.length }));
    } catch (e) {
      if (started) await c.query('ROLLBACK').catch(() => {});
      sec.log('warning', 'image_rejected', { reason: e.code || e.message });
      if (!res.headersSent) res.writeHead(400);
      res.end('{"error":"image_upload_failed"}');
    } finally {
      c.release();
    }
  }

  async function imageThumb(req, res, id, reqId) {
    sec.sec(res);
    if (!config.origins.includes(req.headers.origin)) {
      res.writeHead(403);
      res.end('{"error":"origin_denied"}');
      return;
    }
    const type = String(req.headers['content-type'] || '')
      .split(';')[0]
      .trim()
      .toLowerCase();
    if (!IMAGE_TYPES.has(type)) {
      res.writeHead(415);
      res.end('{"error":"unsupported_image"}');
      return;
    }
    if (sec.limited(sec.imageBuckets, sec.ip(req), 60, 15 * 60e3)) {
      res.writeHead(429);
      res.end('{"error":"rate_limited"}');
      return;
    }
    let room = await store.sessionCheck(req, 'host');
    if (!room) {
      res.writeHead(401);
      res.end('{"error":"session_expired"}');
      return;
    }
    if (sec.imageReads.inFlight >= MAX_IMAGE_READS) {
      res.writeHead(503);
      res.end('{"error":"temporarily_unavailable"}');
      return;
    }
    sec.imageReads.inFlight++;
    let data;
    try {
      data = await sec.readBuffer(req, 512 * 1024);
    } catch (e) {
      sec.log('warning', 'thumbnail_rejected', { reason: e.code || e.message });
      res.writeHead(e.message === 'large' ? 413 : 400);
      res.end('{"error":"thumbnail_failed"}');
      return;
    } finally {
      sec.imageReads.inFlight--;
    }
    if (!data.length || imageMime(data) !== type) {
      res.writeHead(415);
      res.end('{"error":"unsupported_image"}');
      return;
    }
    const c = await pool.connect();
    let started = false;
    try {
      await c.query('BEGIN');
      started = true;
      room = await store.savedSession(c, req, 'host');
      if (!room) {
        await c.query('ROLLBACK');
        started = false;
        res.writeHead(401);
        res.end('{"error":"session_expired"}');
        return;
      }
      // Lock the room row so parallel thumbnails cannot pass the quota together.
      await store.lockRoom(c, room.id);
      const existing = (await c.query('SELECT thumb_bytes FROM quiz_images WHERE id=$1 AND room_id=$2', [id, room.id]))
        .rows[0];
      if (!existing) {
        await c.query('ROLLBACK');
        started = false;
        res.writeHead(404);
        res.end('{"error":"not_found"}');
        return;
      }
      // A new thumbnail replaces an existing one, so only the delta counts.
      const projected = (await store.imageUsage(c, room.id)) - (existing.thumb_bytes || 0) + data.length;
      if (projected > imageQuotaBytes) {
        await c.query('ROLLBACK');
        started = false;
        res.writeHead(413);
        res.end('{"error":"quota_exceeded"}');
        return;
      }
      await c.query('UPDATE quiz_images SET thumb_mime=$1,thumb_bytes=$2,thumb_data=$3 WHERE id=$4 AND room_id=$5', [
        type,
        data.length,
        data,
        id,
        room.id
      ]);
      await store.audit(c, room.id, room.session_id, 'image_thumbnail', 'ok', reqId, req, {
        imageId: id,
        bytes: data.length
      });
      await c.query('COMMIT');
      started = false;
      res.writeHead(200);
      res.end('{"ok":true}');
    } catch (e) {
      if (started) await c.query('ROLLBACK').catch(() => {});
      sec.log('warning', 'thumbnail_rejected', { reason: e.code || e.message });
      if (!res.headersSent) res.writeHead(400);
      res.end('{"error":"thumbnail_failed"}');
    } finally {
      c.release();
    }
  }

  async function imageGet(req, res) {
    sec.sec(res);
    if (req.headers.origin !== undefined && !config.origins.includes(req.headers.origin)) {
      res.writeHead(403);
      res.end('{"error":"origin_denied"}');
      return;
    }
    if (sec.limited(sec.imageReadBuckets, sec.ip(req), 300, 60000)) {
      res.writeHead(429);
      res.end('{"error":"rate_limited"}');
      return;
    }
    const parsed = new URL(req.url, 'http://x'),
      id = (/^\/api\/images\/([0-9a-f-]{36})$/.exec(parsed.pathname) || [])[1],
      thumb = parsed.searchParams.get('thumb') === '1';
    if (!id) {
      res.writeHead(404);
      res.end();
      return;
    }
    const c = await pool.connect();
    try {
      const room = await store.savedSession(c, req);
      if (!room) {
        res.writeHead(401);
        res.end('{"error":"session_expired"}');
        return;
      }
      let image = thumb
        ? (
            await c.query(
              'SELECT thumb_mime AS mime,thumb_data AS data FROM quiz_images WHERE id=$1 AND room_id=$2 AND thumb_data IS NOT NULL',
              [id, room.id]
            )
          ).rows[0]
        : null;
      if (!image)
        image = (await c.query('SELECT mime,data FROM quiz_images WHERE id=$1 AND room_id=$2', [id, room.id])).rows[0];
      if (!image) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.setHeader('Content-Type', image.mime);
      res.setHeader('Content-Length', image.data.length);
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Content-Disposition', 'inline');
      res.writeHead(200);
      res.end(image.data);
    } catch (e) {
      sec.log('warning', 'image_read_failed', { reason: e.code || e.message });
      if (!res.headersSent) res.writeHead(404);
      res.end();
    } finally {
      c.release();
    }
  }

  async function quizSave(req, res, reqId) {
    sec.sec(res);
    if (!config.origins.includes(req.headers.origin)) {
      res.writeHead(403);
      res.end('{"error":"origin_denied"}');
      return;
    }
    let room = await store.sessionCheck(req, 'host');
    if (!room) {
      res.writeHead(401);
      res.end('{"error":"session_expired"}');
      return;
    }
    if (sec.limited(sec.quizBuckets, sec.ip(req), 30, 15 * 60e3)) {
      res.writeHead(429);
      res.end('{"error":"rate_limited"}');
      return;
    }
    let body;
    try {
      body = await sec.read(req, 262144);
    } catch (e) {
      sec.log('warning', 'quiz_rejected', { reason: e.code || e.message });
      res.writeHead(400);
      res.end('{"error":"quiz_save_failed"}');
      return;
    }
    const title = txt(body.title, 120),
      input = Array.isArray(body.questions) ? body.questions : [];
    const languagePrimary = body.languagePrimary === undefined ? 'Nederlands' : txt(body.languagePrimary, 40),
      languageSecondary = body.languageSecondary === undefined ? 'English' : txt(body.languageSecondary, 40);
    if (!title || !languagePrimary || !languageSecondary || !input.length || input.length > 100) {
      res.writeHead(400);
      res.end('{"error":"invalid_input"}');
      return;
    }
    const questions = [];
    for (const item of input) {
      const prompt = txt(item && item.prompt, 500),
        points = integer(item && item.points, 1, 1000000),
        imageId = item && validUuid(item.imageId) ? item.imageId : null;
      const layout = QUIZ_LAYOUTS.includes(item && item.layout) ? item.layout : 'stacked';
      let promptAlt = null;
      if (item && item.promptAlt !== undefined && item.promptAlt !== null && item.promptAlt !== '') {
        if (typeof item.promptAlt !== 'string' || !txt(item.promptAlt, 500)) {
          res.writeHead(400);
          res.end('{"error":"invalid_input"}');
          return;
        }
        promptAlt = txt(item.promptAlt, 500);
      }
      if (!prompt || points === null) {
        res.writeHead(400);
        res.end('{"error":"invalid_input"}');
        return;
      }
      questions.push({ prompt, promptAlt, points, layout, imageId });
    }
    const update = body.quizId !== undefined && body.quizId !== null && body.quizId !== '';
    if (update && !validUuid(body.quizId)) {
      res.writeHead(400);
      res.end('{"error":"invalid_input"}');
      return;
    }
    const c = await pool.connect();
    let started = false;
    try {
      room = await store.savedSession(c, req, 'host');
      if (!room) {
        res.writeHead(401);
        res.end('{"error":"session_expired"}');
        return;
      }
      const ids = [...new Set(questions.map(q => q.imageId).filter(Boolean))];
      const owned = (
        await c.query('SELECT id FROM quiz_images WHERE room_id=$1 AND id=ANY($2::uuid[])', [room.id, ids])
      ).rows.map(row => row.id);
      if (owned.length !== ids.length) {
        res.writeHead(400);
        res.end('{"error":"invalid_image"}');
        return;
      }
      await c.query('BEGIN');
      started = true;
      let quizId;
      if (update) {
        if (
          !(
            await c.query(
              'UPDATE quizzes SET title=$1,language_primary=$2,language_secondary=$3,updated_at=clock_timestamp() WHERE room_id=$4 AND id=$5 RETURNING id',
              [title, languagePrimary, languageSecondary, room.id, body.quizId]
            )
          ).rowCount
        )
          throw Error('quiz');
        quizId = body.quizId;
        await c.query('DELETE FROM quiz_questions WHERE quiz_id=$1', [quizId]);
      } else {
        quizId = (
          await c.query(
            'INSERT INTO quizzes(room_id,title,language_primary,language_secondary) VALUES($1,$2,$3,$4) RETURNING id',
            [room.id, title, languagePrimary, languageSecondary]
          )
        ).rows[0].id;
      }
      for (let i = 0; i < questions.length; i++)
        await c.query(
          'INSERT INTO quiz_questions(quiz_id,ordinal,prompt,prompt_alt,points,layout,image_id) VALUES($1,$2,$3,$4,$5,$6,$7)',
          [
            quizId,
            i + 1,
            questions[i].prompt,
            questions[i].promptAlt,
            questions[i].points,
            questions[i].layout,
            questions[i].imageId
          ]
        );
      await c.query('UPDATE rooms SET revision=revision+1,updated_at=now() WHERE id=$1', [room.id]);
      await store.audit(c, room.id, room.session_id, update ? 'quiz_updated' : 'quiz_created', 'ok', reqId, req, {
        quizId,
        questions: questions.length
      });
      await c.query('COMMIT');
      started = false;
      ctx.ws
        .broadcastState(room.slug)
        .catch(error => sec.log('warning', 'state_broadcast_failed', { reason: error.message }));
      res.writeHead(update ? 200 : 201);
      res.end(JSON.stringify({ quizId }));
    } catch (e) {
      if (started) await c.query('ROLLBACK').catch(() => {});
      sec.log('warning', 'quiz_rejected', { reason: e.code || e.message });
      if (!res.headersSent) res.writeHead(e.code === '23505' ? 409 : e.message === 'quiz' ? 404 : 400);
      res.end(
        JSON.stringify({
          error: e.code === '23505' ? 'duplicate_quiz' : e.message === 'quiz' ? 'not_found' : 'quiz_save_failed'
        })
      );
    } finally {
      c.release();
    }
  }

  async function quizDelete(req, res, reqId) {
    sec.sec(res);
    if (!config.origins.includes(req.headers.origin)) {
      res.writeHead(403);
      res.end('{"error":"origin_denied"}');
      return;
    }
    const id = (/^\/api\/quizzes\/([0-9a-f-]{36})$/.exec(req.url) || [])[1];
    if (!id) {
      res.writeHead(404);
      res.end();
      return;
    }
    const c = await pool.connect();
    let started = false;
    try {
      const room = await store.savedSession(c, req, 'host');
      if (!room) {
        res.writeHead(401);
        res.end('{"error":"session_expired"}');
        return;
      }
      await c.query('BEGIN');
      started = true;
      if (!(await c.query('DELETE FROM quizzes WHERE room_id=$1 AND id=$2 RETURNING id', [room.id, id])).rowCount)
        throw Error('quiz');
      await c.query('UPDATE rooms SET revision=revision+1,updated_at=now() WHERE id=$1', [room.id]);
      await store.audit(c, room.id, room.session_id, 'quiz_deleted', 'ok', reqId, req, { quizId: id });
      await c.query('COMMIT');
      started = false;
      ctx.ws
        .broadcastState(room.slug)
        .catch(error => sec.log('warning', 'state_broadcast_failed', { reason: error.message }));
      res.writeHead(200);
      res.end('{"ok":true}');
    } catch (e) {
      if (started) await c.query('ROLLBACK').catch(() => {});
      sec.log('warning', 'quiz_delete_rejected', { reason: e.code || e.message });
      if (!res.headersSent) res.writeHead(e.message === 'quiz' ? 404 : 400);
      res.end('{"error":"quiz_delete_failed"}');
    } finally {
      c.release();
    }
  }

  function exportStamp(d = new Date()) {
    const p = n => String(n).padStart(2, '0');
    return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}`;
  }

  async function quizExport(req, res, reqId, quizId) {
    sec.sec(res);
    if (req.headers.origin !== undefined && !config.origins.includes(req.headers.origin)) {
      res.writeHead(403);
      res.end('{"error":"origin_denied"}');
      return;
    }
    if (sec.limited(sec.exportBuckets, sec.ip(req), 30, 15 * 60e3)) {
      res.writeHead(429);
      res.end('{"error":"rate_limited"}');
      return;
    }
    const c = await pool.connect();
    try {
      const room = await store.savedSession(c, req, 'host');
      if (!room) {
        res.writeHead(401);
        res.end('{"error":"session_expired"}');
        return;
      }
      const quizzes = await store.quizExportData(c, room.id, quizId);
      if (quizId && !quizzes.length) {
        res.writeHead(404);
        res.end('{"error":"not_found"}');
        return;
      }
      const doc = buildQuizExport(quizzes);
      await store.audit(c, room.id, room.session_id, 'quiz_exported', 'ok', reqId, req, {
        quizzes: doc.quizzes.length,
        quizId: quizId || null
      });
      res.setHeader('Content-Disposition', `attachment; filename="scanscore-quizzen-${exportStamp()}.json"`);
      res.writeHead(200);
      res.end(JSON.stringify(doc));
    } catch (e) {
      sec.log('warning', 'quiz_export_failed', { reason: e.code || e.message });
      if (!res.headersSent) res.writeHead(400);
      res.end('{"error":"request_failed"}');
    } finally {
      c.release();
    }
  }

  function uniqueQuizTitle(base, taken) {
    if (!taken.has(base.toLowerCase())) return base;
    const stem = base.length > 105 ? base.slice(0, 105) : base;
    for (let n = 2; ; n++) {
      const candidate = `${stem} (kopie ${n})`;
      if (candidate.length <= 120 && !taken.has(candidate.toLowerCase())) return candidate;
    }
  }

  async function quizImport(req, res, reqId) {
    sec.sec(res);
    if (!config.origins.includes(req.headers.origin)) {
      res.writeHead(403);
      res.end('{"error":"origin_denied"}');
      return;
    }
    let room = await store.sessionCheck(req, 'host');
    if (!room) {
      res.writeHead(401);
      res.end('{"error":"session_expired"}');
      return;
    }
    if (sec.limited(sec.importBuckets, sec.ip(req), 10, 15 * 60e3)) {
      res.writeHead(429);
      res.end('{"error":"rate_limited"}');
      return;
    }
    let body;
    try {
      body = await sec.read(req, MAX_IMPORT_BYTES);
    } catch (e) {
      sec.log('warning', 'quiz_import_rejected', { reason: e.code || e.message });
      res.writeHead(e.message === 'large' ? 413 : 400);
      res.end(e.message === 'large' ? '{"error":"file_too_large"}' : '{"error":"invalid_export"}');
      return;
    }
    const onDuplicate = body.onDuplicate === undefined ? 'rename' : body.onDuplicate;
    let quizzes;
    try {
      if (!['rename', 'skip'].includes(onDuplicate)) throw Object.assign(Error('onDuplicate'), { code: 'input' });
      quizzes = parseQuizExport(body);
    } catch (e) {
      sec.log('warning', 'quiz_import_rejected', { reason: e.code || e.message });
      res.writeHead(400);
      res.end(e.code === 'input' ? '{"error":"invalid_input"}' : '{"error":"invalid_export"}');
      return;
    }
    const c = await pool.connect();
    let started = false;
    try {
      room = await store.savedSession(c, req, 'host');
      if (!room) {
        res.writeHead(401);
        res.end('{"error":"session_expired"}');
        return;
      }
      await c.query('BEGIN');
      started = true;
      // Lock the room row so parallel imports and uploads cannot pass the
      // quota together; the import is all or nothing.
      await store.lockRoom(c, room.id);
      const taken = new Set(
        (await c.query('SELECT lower(btrim(title)) AS t FROM quizzes WHERE room_id=$1', [room.id])).rows.map(r => r.t)
      );
      let importBytes = 0;
      for (const quiz of quizzes) {
        if (onDuplicate === 'skip' && taken.has(quiz.title.toLowerCase())) continue;
        for (const image of quiz.images) importBytes += image.bytes.length;
      }
      if ((await store.imageUsage(c, room.id)) + importBytes > imageQuotaBytes) {
        await c.query('ROLLBACK');
        started = false;
        res.writeHead(413);
        res.end('{"error":"quota_exceeded"}');
        return;
      }
      const results = [];
      let imported = 0,
        skipped = 0,
        questionCount = 0;
      for (const quiz of quizzes) {
        let title = quiz.title;
        if (taken.has(title.toLowerCase())) {
          if (onDuplicate === 'skip') {
            results.push({ title, status: 'skipped' });
            skipped++;
            continue;
          }
          title = uniqueQuizTitle(quiz.title, taken);
        }
        const imageIds = new Map();
        for (const image of quiz.images) {
          const row = (
            await c.query('INSERT INTO quiz_images(room_id,mime,bytes,data) VALUES($1,$2,$3,$4) RETURNING id', [
              room.id,
              image.mime,
              image.bytes.length,
              image.bytes
            ])
          ).rows[0];
          imageIds.set(image.key, row.id);
        }
        const quizRow = (
          await c.query(
            'INSERT INTO quizzes(room_id,title,language_primary,language_secondary) VALUES($1,$2,$3,$4) RETURNING id',
            [room.id, title, quiz.languagePrimary, quiz.languageSecondary]
          )
        ).rows[0];
        for (const question of quiz.questions)
          await c.query(
            'INSERT INTO quiz_questions(quiz_id,ordinal,prompt,prompt_alt,points,layout,image_id) VALUES($1,$2,$3,$4,$5,$6,$7)',
            [
              quizRow.id,
              question.ordinal,
              question.prompt,
              question.promptAlt,
              question.points,
              question.layout,
              question.image ? imageIds.get(question.image) : null
            ]
          );
        taken.add(title.toLowerCase());
        results.push({ title, quizId: quizRow.id, status: 'imported', questions: quiz.questions.length });
        imported++;
        questionCount += quiz.questions.length;
      }
      await c.query('UPDATE rooms SET revision=revision+1,updated_at=now() WHERE id=$1', [room.id]);
      await store.audit(c, room.id, room.session_id, 'quiz_imported', 'ok', reqId, req, {
        imported,
        skipped,
        questions: questionCount
      });
      await c.query('COMMIT');
      started = false;
      ctx.ws
        .broadcastState(room.slug)
        .catch(error => sec.log('warning', 'state_broadcast_failed', { reason: error.message }));
      res.writeHead(201);
      res.end(JSON.stringify({ imported, skipped, results }));
    } catch (e) {
      if (started) await c.query('ROLLBACK').catch(() => {});
      sec.log('warning', 'quiz_import_failed', { reason: e.code || e.message });
      if (!res.headersSent) res.writeHead(e.code === '23505' ? 409 : 400);
      res.end(JSON.stringify({ error: e.code === '23505' ? 'duplicate_quiz' : 'import_failed' }));
    } finally {
      c.release();
    }
  }

  async function sessionRequest(req, res) {
    sec.sec(res);
    if (!['GET', 'POST', 'DELETE'].includes(req.method)) {
      res.writeHead(405);
      res.end('{"error":"method_not_allowed"}');
      return;
    }
    if ((req.method !== 'GET' || req.headers.origin !== undefined) && !config.origins.includes(req.headers.origin)) {
      res.writeHead(403);
      res.end('{"error":"origin_denied"}');
      return;
    }
    const role = new URL(req.url, 'http://localhost').searchParams.get('role');
    if (req.method !== 'DELETE' && !['host', 'display'].includes(role)) {
      res.writeHead(400);
      res.end('{"error":"invalid_role"}');
      return;
    }
    /* Insert the one-time socket ticket and answer on a connection the caller
       still holds; no connection is ever held across a password hash. */
    async function answerWithTicket(c, room) {
      const socketToken = b64(32);
      await c.query(
        "INSERT INTO socket_tickets(session_id,token_hash,socket_role,expires_at) VALUES($1,$2,$3,now()+interval '30 seconds')",
        [room.session_id, sec.hmac('socket-ticket:' + socketToken), role]
      );
      res.end(JSON.stringify({ roomName: room.title, socketTicket: socketToken }));
    }
    let body, name, loginKeys;
    if (req.method === 'POST') {
      body = await sec.read(req);
      name = txt(body.roomName);
      if (!name) {
        res.writeHead(400);
        res.end('{"error":"invalid_input"}');
        return;
      }
      if (!strongPassword(body.secret, name)) {
        res.writeHead(400);
        res.end('{"error":"weak_password"}');
        return;
      }
      if (sec.limited(sec.authBuckets, sec.ip(req) + ':' + name.toLowerCase(), LOGIN_PAIR_LIMIT, 15 * 60e3)) {
        res.writeHead(429);
        res.end('{"error":"rate_limited"}');
        return;
      }
      loginKeys = [
        sec.hmac('login-pair:' + sec.ip(req) + ':' + name.toLowerCase()),
        sec.hmac('login-room:' + name.toLowerCase())
      ];
      const pre = await pool.connect();
      let throttle;
      try {
        throttle = await store.loginThrottle(pre, loginKeys);
      } finally {
        pre.release();
      }
      if (throttle.blocked) {
        res.writeHead(429);
        res.end('{"error":"rate_limited"}');
        return;
      }
      if (throttle.delayMs) await sleep(throttle.delayMs);
      // Short connection 1: read the room, then release it before scrypt runs.
      const reader = await pool.connect();
      let room;
      try {
        room = (await reader.query('SELECT * FROM rooms WHERE login_name=lower($1)', [name])).rows[0];
      } finally {
        reader.release();
      }
      const verifiedHash = room?.host_secret_hash || null;
      // No database connection is held while the password is hashed; unknown
      // rooms still get the dummy hash so the timing stays uniform.
      const passwordMatches = await sec.passOk(body.secret, verifiedHash || sec.DUMMY_PASSWORD_HASH);
      if (!room || !passwordMatches) {
        const c = await pool.connect();
        try {
          await store.audit(c, room?.id || null, null, 'session_login', 'denied', crypto.randomUUID(), req);
        } finally {
          c.release();
        }
        sec.log('warning', 'session_login_rejected');
        res.writeHead(401);
        res.end('{"error":"denied"}');
        return;
      }
      // Short connection 2: create the session only while the stored hash is
      // still the value that was verified. A password rotation during the
      // hash run invalidates this login.
      const c = await pool.connect();
      try {
        const stored = (await c.query('SELECT host_secret_hash FROM rooms WHERE id=$1', [room.id])).rows[0];
        if (!stored || !safeEq(Buffer.from(stored.host_secret_hash), Buffer.from(verifiedHash))) {
          await store.audit(c, room.id, null, 'session_login', 'denied', crypto.randomUUID(), req);
          sec.log('warning', 'session_login_rejected');
          res.writeHead(401);
          res.end('{"error":"denied"}');
          return;
        }
        await c.query('DELETE FROM login_attempts WHERE key_hash=ANY($1::bytea[])', [loginKeys]);
        const token = b64(32);
        const session = (
          await c.query(
            `INSERT INTO host_sessions(room_id,token_hash,socket_role,expires_at)
    VALUES($1,$2,$3,now()+($4 * interval '1 second')) RETURNING id,expires_at`,
            [room.id, sec.hmac('browser-session:' + token), role, store.SESSION_TTL_SECONDS]
          )
        ).rows[0];
        await c.query(
          `UPDATE host_sessions SET revoked_at=now() WHERE id IN(
    SELECT id FROM host_sessions WHERE room_id=$1 AND revoked_at IS NULL AND expires_at>now()
    ORDER BY created_at DESC OFFSET 12)`,
          [room.id]
        );
        room = { ...room, session_id: session.id, session_expires_at: session.expires_at };
        res.setHeader('Set-Cookie', store.sessionCookie(req, token, store.SESSION_TTL_SECONDS));
        await answerWithTicket(c, room);
      } finally {
        c.release();
      }
      return;
    }
    // GET and DELETE share one short connection; no hashing is involved.
    const c = await pool.connect();
    try {
      const room = await store.savedSession(c, req, req.method === 'DELETE' ? undefined : role);
      if (req.method === 'DELETE') {
        if (room) {
          await c.query('UPDATE host_sessions SET revoked_at=now() WHERE id=$1', [room.session_id]);
          await c.query('DELETE FROM socket_tickets WHERE session_id=$1', [room.session_id]);
          for (const socket of ctx.ws.wss.clients) if (socket.session === room.session_id) socket.close(4401, 'logout');
        }
        res.setHeader('Set-Cookie', store.sessionCookie(req, '', 0));
        res.end('{"ok":true}');
        return;
      }
      if (!room) {
        res.writeHead(401);
        res.end('{"error":"session_expired"}');
        return;
      }
      await answerWithTicket(c, room);
    } finally {
      c.release();
    }
  }

  async function rotatePassword(req, res, reqId) {
    sec.sec(res);
    if (!config.origins.includes(req.headers.origin)) {
      res.writeHead(403);
      res.end('{"error":"origin_denied"}');
      return;
    }
    const body = await sec.read(req),
      name = txt(body.roomName),
      oldPassword = body.currentPassword,
      newPassword = body.newPassword;
    if (
      !name ||
      typeof oldPassword !== 'string' ||
      oldPassword.length < 16 ||
      oldPassword.length > 128 ||
      !strongPassword(newPassword, name)
    ) {
      res.writeHead(400);
      res.end('{"error":"invalid_input"}');
      return;
    }
    const keys = [
      sec.hmac('login-pair:' + sec.ip(req) + ':' + name.toLowerCase()),
      sec.hmac('login-room:' + name.toLowerCase())
    ];
    const pre = await pool.connect();
    let current, throttle;
    try {
      current = await store.savedSession(pre, req, 'host');
      if (current && current.login_name === name.toLowerCase()) throttle = await store.loginThrottle(pre, keys);
    } finally {
      pre.release();
    }
    if (!current || current.login_name !== name.toLowerCase()) {
      res.writeHead(401);
      res.end('{"error":"session_expired"}');
      return;
    }
    if (throttle.blocked) {
      res.writeHead(429);
      res.end('{"error":"rate_limited"}');
      return;
    }
    if (throttle.delayMs) await sleep(throttle.delayMs);
    // No database connection is held while the passwords are hashed: verify
    // the current password and hash the new one between two short connections.
    const verifiedHash = current.host_secret_hash;
    if (!(await sec.passOk(oldPassword, verifiedHash))) {
      sec.log('warning', 'password_rotation_rejected', { reqId });
      res.writeHead(401);
      res.end('{"error":"denied"}');
      return;
    }
    const hash = await sec.passHash(newPassword, name),
      token = b64(32);
    const c = await pool.connect();
    let started = false;
    try {
      await c.query('BEGIN');
      started = true;
      const room = (await c.query('SELECT * FROM rooms WHERE id=$1 FOR UPDATE', [current.id])).rows[0];
      // The password may have been rotated while the hashes ran: only update
      // while the stored hash is still the value that was verified.
      if (!room || !safeEq(Buffer.from(room.host_secret_hash), Buffer.from(verifiedHash))) throw Error('credentials');
      await c.query('UPDATE rooms SET host_secret_hash=$1,updated_at=now() WHERE id=$2', [hash, room.id]);
      await c.query('UPDATE host_sessions SET revoked_at=now() WHERE room_id=$1 AND revoked_at IS NULL', [room.id]);
      await c.query('DELETE FROM socket_tickets WHERE session_id IN (SELECT id FROM host_sessions WHERE room_id=$1)', [
        room.id
      ]);
      const session = (
        await c.query(
          `INSERT INTO host_sessions(room_id,token_hash,socket_role,expires_at)
   VALUES($1,$2,'host',now()+($3 * interval '1 second')) RETURNING id`,
          [room.id, sec.hmac('browser-session:' + token), store.SESSION_TTL_SECONDS]
        )
      ).rows[0];
      await store.audit(c, room.id, session.id, 'password_rotated', 'ok', reqId, req);
      await c.query('COMMIT');
      started = false;
      res.setHeader('Set-Cookie', store.sessionCookie(req, token, store.SESSION_TTL_SECONDS));
      for (const socket of ctx.ws.wss.clients) if (socket.room?.id === room.id) socket.close(4401, 'password_rotated');
      res.end('{"ok":true}');
    } catch (error) {
      if (started) await c.query('ROLLBACK').catch(() => {});
      if (error.message === 'credentials') {
        sec.log('warning', 'password_rotation_rejected', { reqId });
        res.writeHead(401);
        res.end('{"error":"denied"}');
        return;
      }
      throw error;
    } finally {
      c.release();
    }
  }

  async function revokeAllSessions(req, res, reqId) {
    sec.sec(res);
    if (!config.origins.includes(req.headers.origin)) {
      res.writeHead(403);
      res.end('{"error":"origin_denied"}');
      return;
    }
    const c = await pool.connect();
    try {
      const room = await store.savedSession(c, req, 'host');
      if (!room) {
        res.writeHead(401);
        res.end('{"error":"session_expired"}');
        return;
      }
      await c.query('BEGIN');
      await c.query('UPDATE host_sessions SET revoked_at=now() WHERE room_id=$1 AND revoked_at IS NULL', [room.id]);
      await c.query('DELETE FROM socket_tickets WHERE session_id IN (SELECT id FROM host_sessions WHERE room_id=$1)', [
        room.id
      ]);
      await store.audit(c, room.id, room.session_id, 'sessions_revoked', 'ok', reqId, req);
      await c.query('COMMIT');
      res.setHeader('Set-Cookie', store.sessionCookie(req, '', 0));
      for (const socket of ctx.ws.wss.clients) if (socket.room?.id === room.id) socket.close(4401, 'logout_all');
      res.end('{"ok":true}');
    } catch (error) {
      await c.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      c.release();
    }
  }

  /* Public, session-free signal so the host form can show the invite field
     only when the server actually requires a code. */
  async function inviteInfo(req, res) {
    sec.sec(res);
    if (req.headers.origin !== undefined && !config.origins.includes(req.headers.origin)) {
      res.writeHead(403);
      res.end('{"error":"origin_denied"}');
      return;
    }
    res.writeHead(200);
    res.end(JSON.stringify({ required: Boolean(config.roomInviteCode) }));
  }

  async function createRoom(req, res, reqId) {
    sec.sec(res);
    if (!config.origins.includes(req.headers.origin)) {
      res.writeHead(403);
      res.end('{"error":"origin_denied"}');
      return;
    }
    const body = await sec.read(req),
      title = txt(body.roomName),
      secret = body.hostSecret;
    if (!title) {
      res.writeHead(400);
      res.end('{"error":"invalid_input"}');
      return;
    }
    if (!strongPassword(secret, title)) {
      res.writeHead(400);
      res.end('{"error":"weak_password"}');
      return;
    }
    if (config.roomInviteCode) {
      // Rate-limit invite guesses before comparing; only a hashed client
      // identifier is logged, never the code itself.
      if (
        sec.limited(sec.inviteBuckets, sec.ip(req), INVITE_CLIENT_LIMIT, INVITE_WINDOW_MS) ||
        sec.limited(sec.inviteBuckets, 'invite-global', INVITE_GLOBAL_LIMIT, INVITE_WINDOW_MS)
      ) {
        res.writeHead(429);
        res.end('{"error":"rate_limited"}');
        return;
      }
      const provided = typeof body.inviteCode === 'string' ? body.inviteCode : '';
      // Compare HMACs so the comparison is constant-time regardless of length.
      const matches = safeEq(sec.hmac('room-invite:' + provided), sec.hmac('room-invite:' + config.roomInviteCode));
      if (!matches) {
        sec.log('warning', 'room_invite_rejected', {
          client: sec
            .hmac('room-invite-log:' + sec.ip(req))
            .toString('hex')
            .slice(0, 16)
        });
        res.writeHead(403);
        res.end('{"error":"invite_required"}');
        return;
      }
    }
    const keys = [sec.hmac('room-create-client:' + sec.ip(req)), sec.hmac('room-create-global:all')];
    // Short connection 1: rate-limit, then release before scrypt runs.
    const pre = await pool.connect();
    let attempts;
    try {
      attempts = (
        await pre.query(
          `INSERT INTO login_attempts(key_hash,attempts,expires_at)
    SELECT candidate,1,now()+interval '15 seconds' FROM unnest($1::bytea[]) AS hashes(candidate)
   ON CONFLICT(key_hash) DO UPDATE SET attempts=CASE WHEN login_attempts.expires_at<=now() THEN 1 ELSE login_attempts.attempts+1 END,
     expires_at=CASE WHEN login_attempts.expires_at<=now() THEN now()+interval '15 seconds' ELSE login_attempts.expires_at END
   RETURNING key_hash,attempts`,
          [keys]
        )
      ).rows;
    } finally {
      pre.release();
    }
    if (attempts.some(row => (row.key_hash.equals(keys[0]) ? 5 : 30) < row.attempts)) {
      sec.log('warning', 'room_creation_rate_limited', {
        client: sec
          .hmac('room-create-log:' + sec.ip(req))
          .toString('hex')
          .slice(0, 16)
      });
      res.setHeader('Retry-After', '15');
      res.writeHead(429);
      res.end('{"error":"rate_limited"}');
      return;
    }
    const slug = crypto.randomUUID();
    // No database connection is held while the password is hashed.
    const hostSecretHash = await sec.passHash(secret, title);
    // Short connection 2: insert the room.
    const c = await pool.connect();
    let started = false;
    try {
      await c.query('BEGIN');
      started = true;
      const room = (
        await c.query(
          'INSERT INTO rooms(slug,title,login_name,host_secret_hash) VALUES($1,$2,lower($4),$3) RETURNING id',
          [slug, title, hostSecretHash, title]
        )
      ).rows[0];
      await store.audit(c, room.id, null, 'room_created', 'ok', reqId, req);
      await c.query('COMMIT');
      started = false;
      res.writeHead(201);
      res.end(JSON.stringify({ roomId: slug }));
    } catch (error) {
      if (started) await c.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      c.release();
    }
  }

  async function handle(req, res) {
    const reqId = crypto.randomUUID();
    try {
      const route = new URL(req.url, 'http://localhost').pathname;
      if (req.method === 'GET' && route.startsWith('/api/images/')) return await imageGet(req, res);
      const thumbRoute = /^\/api\/images\/([0-9a-f-]{36})\/thumbnail$/.exec(route);
      if (req.method === 'POST' && thumbRoute) return await imageThumb(req, res, thumbRoute[1], reqId);
      if (sec.limited(sec.ipBuckets, sec.ip(req), 120, 60000)) {
        sec.sec(res);
        res.writeHead(429);
        return res.end('{"error":"rate_limited"}');
      }
      if (req.method === 'POST' && route === '/api/session/password') return await rotatePassword(req, res, reqId);
      if (req.method === 'DELETE' && route === '/api/session/all') return await revokeAllSessions(req, res, reqId);
      if (route === '/api/session') return await sessionRequest(req, res);
      if (req.method === 'POST' && route === '/api/images') return await imageUpload(req, res, reqId);
      if (req.method === 'POST' && route === '/api/quizzes') return await quizSave(req, res, reqId);
      if (req.method === 'POST' && route === '/api/quizzes/import') return await quizImport(req, res, reqId);
      if (req.method === 'GET' && route === '/api/quizzes/export') return await quizExport(req, res, reqId, null);
      const quizExportRoute = /^\/api\/quizzes\/([0-9a-f-]{36})\/export$/.exec(route);
      if (req.method === 'GET' && quizExportRoute) return await quizExport(req, res, reqId, quizExportRoute[1]);
      if (req.method === 'DELETE' && route.startsWith('/api/quizzes/')) return await quizDelete(req, res, reqId);
      if (req.method === 'GET' && route === '/api/rooms/invite') return await inviteInfo(req, res);
      if (req.method === 'POST' && route === '/api/rooms') return await createRoom(req, res, reqId);
      if (req.url === '/healthz' || req.url === '/readyz') {
        const c = await pool.connect();
        try {
          if (req.url === '/readyz') await store.schemaReady(c);
          else await c.query('SELECT 1');
          sec.sec(res);
          res.end('{"ok":true}');
        } catch (error) {
          sec.log('error', 'readiness_failed', { code: error.code || error.message });
          sec.sec(res);
          res.writeHead(503);
          res.end('{"error":"schema_unavailable"}');
        } finally {
          c.release();
        }
        return;
      }
      let u = req.url.split('?')[0];
      if (u === '/') u = '/index.html';
      if (u === '/vendor/html5-qrcode.min.js') {
        sec.sec(res, 'text/javascript; charset=utf-8');
        const vendor = fs.createReadStream(config.vendorFile);
        vendor.on('error', error => {
          sec.log('error', 'vendor_read_failed', { message: error.message });
          if (!res.headersSent) {
            res.writeHead(500);
            res.end();
          } else res.destroy();
        });
        return vendor.pipe(res);
      }
      const f = path.normalize(path.join(config.publicDir, u));
      if (!f.startsWith(config.publicDir + path.sep)) {
        sec.sec(res);
        res.writeHead(403);
        return res.end();
      }
      const types = {
        '.html': 'text/html; charset=utf-8',
        '.js': 'text/javascript; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
        '.webmanifest': 'application/manifest+json; charset=utf-8',
        '.png': 'image/png',
        '.svg': 'image/svg+xml',
        '.woff2': 'font/woff2'
      };
      sec.sec(res, types[path.extname(f)] || 'application/octet-stream');
      fs.stat(f, (e, s) => {
        if (e || !s.isFile()) {
          res.writeHead(404);
          res.end();
        } else {
          const stream = fs.createReadStream(f);
          stream.on('error', error => {
            sec.log('warning', 'static_read_failed', { message: error.message });
            if (!res.headersSent) {
              res.writeHead(404);
              res.end();
            } else res.destroy();
          });
          stream.pipe(res);
        }
      });
    } catch (e) {
      sec.log('error', 'http_error', { reqId, message: e.code || e.message });
      if (!res.headersSent) sec.sec(res);
      const databaseUnavailable =
        /^(42|53|57)/.test(String(e.code || '')) || ['ECONNREFUSED', 'ETIMEDOUT', 'ENETUNREACH'].includes(e.code);
      const status = e.code === '23505' ? 409 : e.code === 'RESOURCE_BUSY' || databaseUnavailable ? 503 : 400;
      res.writeHead(status);
      res.end(status === 503 ? '{"error":"temporarily_unavailable"}' : '{"error":"request_failed"}');
    }
  }

  return {
    handle,
    imageUpload,
    imageThumb,
    imageGet,
    quizSave,
    quizDelete,
    quizExport,
    quizImport,
    sessionRequest,
    rotatePassword,
    revokeAllSessions,
    inviteInfo,
    createRoom
  };
}

module.exports = { createHttpApi };
