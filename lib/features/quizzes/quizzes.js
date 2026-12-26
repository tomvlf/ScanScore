'use strict';

/* Quiz feature (P4-2 lane B): quiz save, delete, export and import plus the
   quiz image upload, thumbnail and read handlers. The pure export/import
   format lives next to this module in quizTransfer.js. One instance per app.
   Handlers keep their own checks so they also work when called directly
   (test seam). */

const { txt, integer, timeLimit, validUuid, imageMime, uniqueQuizTitle } = require('../../core/util.js');
const {
  MAX_IMAGE_READS,
  IMAGE_TYPES,
  MAX_IMAGE_BYTES,
  MAX_IMPORT_BYTES,
  QUIZ_LAYOUTS
} = require('../../core/constants.js');
const { buildQuizExport, parseQuizExport, roundTitles } = require('./quizTransfer.js');

function createQuizzes(ctx) {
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
    if (!req.protected && sec.limited(sec.imageBuckets, sec.ip(req), 30, 15 * 60e3)) {
      res.writeHead(429);
      res.end('{"error":"rate_limited"}');
      return;
    }
    let room = req.room || (await store.sessionCheck(req, 'host'));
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
      data = await sec.readBuffer(req, req.maxBody ?? MAX_IMAGE_BYTES);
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

  async function imageThumb(req, res, reqId, id) {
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
    if (!req.protected && sec.limited(sec.imageBuckets, sec.ip(req), 60, 15 * 60e3)) {
      res.writeHead(429);
      res.end('{"error":"rate_limited"}');
      return;
    }
    let room = req.room || (await store.sessionCheck(req, 'host'));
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
      data = await sec.readBuffer(req, req.maxBody ?? 512 * 1024);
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
    if (!req.protected && sec.limited(sec.imageReadBuckets, sec.ip(req), 300, 60000)) {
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
      const room = req.room || (await store.savedSession(c, req));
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
    let room = req.room || (await store.sessionCheck(req, 'host'));
    if (!room) {
      res.writeHead(401);
      res.end('{"error":"session_expired"}');
      return;
    }
    if (!req.protected && sec.limited(sec.quizBuckets, sec.ip(req), 30, 15 * 60e3)) {
      res.writeHead(429);
      res.end('{"error":"rate_limited"}');
      return;
    }
    let body;
    try {
      body = await sec.read(req, req.maxBody ?? 262144);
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
      let promptAlt = null,
        answer = null,
        answerAlt = null;
      if (item && item.promptAlt !== undefined && item.promptAlt !== null && item.promptAlt !== '') {
        if (typeof item.promptAlt !== 'string' || !txt(item.promptAlt, 500)) {
          res.writeHead(400);
          res.end('{"error":"invalid_input"}');
          return;
        }
        promptAlt = txt(item.promptAlt, 500);
      }
      for (const [field, value] of [
        ['answer', item && item.answer],
        ['answerAlt', item && item.answerAlt]
      ]) {
        if (value !== undefined && value !== null && value !== '') {
          if (typeof value !== 'string' || !txt(value, 500)) {
            res.writeHead(400);
            res.end('{"error":"invalid_input"}');
            return;
          }
          if (field === 'answer') answer = txt(value, 500);
          else answerAlt = txt(value, 500);
        }
      }
      // A round title makes this the first question of a new round.
      const round = roundTitles(item);
      const limit = timeLimit(item?.timeLimit);
      if (!round || !prompt || points === null || limit === null) {
        res.writeHead(400);
        res.end('{"error":"invalid_input"}');
        return;
      }
      // The picture belongs to the theme: without a round there is none.
      const roundImageId = round.roundTitle && validUuid(item.roundImageId) ? item.roundImageId : null;
      questions.push({
        prompt,
        promptAlt,
        answer,
        answerAlt,
        points,
        layout,
        imageId,
        ...round,
        roundImageId,
        timeLimit: limit
      });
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
      const ids = [...new Set(questions.flatMap(q => [q.imageId, q.roundImageId]).filter(Boolean))];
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
          'INSERT INTO quiz_questions(quiz_id,ordinal,prompt,prompt_alt,answer,answer_alt,points,layout,image_id,round_title,round_title_alt,round_image_id,time_limit) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',
          [
            quizId,
            i + 1,
            questions[i].prompt,
            questions[i].promptAlt,
            questions[i].answer,
            questions[i].answerAlt,
            questions[i].points,
            questions[i].layout,
            questions[i].imageId,
            questions[i].roundTitle,
            questions[i].roundTitleAlt,
            questions[i].roundImageId,
            questions[i].timeLimit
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
    if (!req.protected && sec.limited(sec.exportBuckets, sec.ip(req), 30, 15 * 60e3)) {
      res.writeHead(429);
      res.end('{"error":"rate_limited"}');
      return;
    }
    const c = await pool.connect();
    try {
      const room = req.room || (await store.savedSession(c, req, 'host'));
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
      res.setHeader('Content-Disposition', `attachment; filename="scorescan-quizzen-${exportStamp()}.json"`);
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

  async function quizImport(req, res, reqId) {
    sec.sec(res);
    if (!config.origins.includes(req.headers.origin)) {
      res.writeHead(403);
      res.end('{"error":"origin_denied"}');
      return;
    }
    let room = req.room || (await store.sessionCheck(req, 'host'));
    if (!room) {
      res.writeHead(401);
      res.end('{"error":"session_expired"}');
      return;
    }
    if (!req.protected && sec.limited(sec.importBuckets, sec.ip(req), 10, 15 * 60e3)) {
      res.writeHead(429);
      res.end('{"error":"rate_limited"}');
      return;
    }
    let body;
    try {
      body = await sec.read(req, req.maxBody ?? MAX_IMPORT_BYTES);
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
            'INSERT INTO quiz_questions(quiz_id,ordinal,prompt,prompt_alt,answer,answer_alt,points,layout,image_id,round_title,round_title_alt,round_image_id,time_limit) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',
            [
              quizRow.id,
              question.ordinal,
              question.prompt,
              question.promptAlt,
              question.answer,
              question.answerAlt,
              question.points,
              question.layout,
              question.image ? imageIds.get(question.image) : null,
              question.roundTitle,
              question.roundTitleAlt,
              question.roundImage ? imageIds.get(question.roundImage) : null,
              question.timeLimit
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

  return {
    imageUpload,
    imageThumb,
    imageGet,
    quizSave,
    quizDelete,
    quizExport,
    quizImport
  };
}

module.exports = { createQuizzes };
