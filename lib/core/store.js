'use strict';

/* Database access layer: session lookups, login throttling, audit events,
   schema probes and the read-only room state snapshot. One instance per app. */

const { SESSION_TTL_SECONDS, LOGIN_PAIR_LIMIT, LOGIN_ROOM_DELAY_THRESHOLD } = require('./constants.js');

function createStore(ctx) {
  const { pool, sec, display } = ctx;
  const hmac = sec.hmac;

  async function audit(c, room, session, event, outcome, reqId, req, meta = {}) {
    await c.query(
      'INSERT INTO audit_events(room_id,actor_session_id,severity,event_type,outcome,ip_hash,correlation_id,metadata) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
      [
        room,
        session,
        outcome === 'ok' ? 'info' : 'warning',
        event,
        outcome,
        hmac(sec.ip(req)),
        reqId,
        JSON.stringify(meta)
      ]
    );
  }

  async function state(c, slug, gameId, includeQuizzes = false) {
    await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    try {
      const r = (await c.query('SELECT * FROM rooms WHERE slug=$1', [slug])).rows[0];
      if (!r) {
        await c.query('COMMIT');
        return null;
      }
      const games = (
        await c.query(
          'SELECT id,points_per_question,current_question,legacy,started_at,ended_at,quiz_id,quiz_title,language_primary,language_secondary,question_count,EXTRACT(EPOCH FROM clock_timestamp()-question_started_at)::float8 AS question_elapsed FROM games WHERE room_id=$1 ORDER BY started_at DESC,id',
          [r.id]
        )
      ).rows.map(g => ({
        id: g.id,
        pointsPerQuestion: g.points_per_question,
        question: g.current_question,
        legacy: g.legacy,
        startedAt: g.started_at,
        endedAt: g.ended_at,
        quizId: g.quiz_id,
        quizTitle: g.quiz_title,
        languagePrimary: g.language_primary,
        languageSecondary: g.language_secondary,
        questionCount: g.question_count,
        // Seconds since the current question came on the big screen. A duration,
        // because the clocks of the screens may differ from the server's.
        questionElapsed: g.ended_at ? null : (g.question_elapsed ?? null)
      }));
      const activeGame = games.find(g => !g.endedAt);
      const game = games.find(g => g.id === gameId) || activeGame || games[0] || null;
      const questions = game
        ? (
            await c.query(
              `SELECT id,ordinal,points,label,prompt,prompt_alt,answer,answer_alt,
   EXISTS(SELECT 1 FROM answer_reveals r WHERE r.question_id=game_questions.id) AS answer_revealed,
   layout,image_id,round_title,round_title_alt,round_image_id,time_limit
   FROM game_questions WHERE game_id=$1 ORDER BY ordinal`,
              [game.id]
            )
          ).rows
        : [];
      const awards = game
        ? (
            await c.query(
              `SELECT w.question_id,w.player_id,
   COALESCE(w.legacy_points::numeric,q.points::numeric/count(*) OVER(PARTITION BY q.id)) points
   FROM question_winners w JOIN game_questions q ON q.id=w.question_id WHERE q.game_id=$1
   ORDER BY w.question_id,w.created_at,w.player_id`,
              [game.id]
            )
          ).rows
        : [];
      const scanHistory = game
        ? (
            await c.query(
              `SELECT gs.question_id,gs.scan_mode,gs.created_at,gs.idempotency_key
   FROM game_scans gs JOIN game_questions gq ON gq.id=gs.question_id
   WHERE gq.game_id=$1 ORDER BY gs.created_at ASC,gs.idempotency_key ASC`,
              [game.id]
            )
          ).rows
        : [];
      const exclusions =
        game && includeQuizzes
          ? (
              await c.query(
                `SELECT x.question_id,x.player_id,x.id,x.created_at,p.name,p.deleted_at IS NOT NULL AS deleted
   FROM question_exclusions x
   JOIN game_questions gq ON gq.id=x.question_id
   JOIN players p ON p.id=x.player_id
   WHERE gq.game_id=$1 ORDER BY x.created_at ASC,x.id ASC`,
                [game.id]
              )
            ).rows
          : [];
      const scanInfo = new Map();
      for (const row of scanHistory)
        if (!scanInfo.has(row.question_id)) scanInfo.set(row.question_id, { mode: row.scan_mode });
      const exclusionsByQuestion = new Map();
      for (const row of exclusions) {
        if (!exclusionsByQuestion.has(row.question_id)) exclusionsByQuestion.set(row.question_id, []);
        exclusionsByQuestion.get(row.question_id).push({
          playerId: row.player_id,
          name: row.name,
          deleted: row.deleted
        });
      }
      const awardQuestionIds = new Set(awards.map(award => award.question_id));
      const players = (
        await c.query(
          `SELECT p.id,p.name,p.kind,p.deleted_at IS NOT NULL AS deleted
   FROM players p WHERE p.room_id=$1 AND (p.deleted_at IS NULL OR EXISTS(
    SELECT 1 FROM question_winners w JOIN game_questions q ON q.id=w.question_id
    WHERE w.player_id=p.id AND q.game_id=$2)) ORDER BY p.created_at,p.id`,
          [r.id, game?.id || null]
        )
      ).rows.map(p => {
        const scores = Object.fromEntries(
          awards.filter(a => a.player_id === p.id).map(a => [a.question_id, Number(a.points)])
        );
        return { ...p, scores, score: Object.values(scores).reduce((sum, points) => sum + points, 0) };
      });
      let quizzes = [];
      if (includeQuizzes) {
        const quizRows = (
          await c.query(
            'SELECT id,title,language_primary,language_secondary,updated_at FROM quizzes WHERE room_id=$1 ORDER BY updated_at DESC,id',
            [r.id]
          )
        ).rows;
        const quizIds = quizRows.map(q => q.id);
        const quizQuestions = quizIds.length
          ? (
              await c.query(
                'SELECT quiz_id,id,ordinal,prompt,prompt_alt,answer,answer_alt,points,layout,image_id,round_title,round_title_alt,round_image_id,time_limit FROM quiz_questions WHERE quiz_id=ANY($1::uuid[]) ORDER BY quiz_id,ordinal',
                [quizIds]
              )
            ).rows
          : [];
        quizzes = quizRows.map(q => ({
          id: q.id,
          title: q.title,
          languagePrimary: q.language_primary,
          languageSecondary: q.language_secondary,
          updatedAt: q.updated_at,
          questions: quizQuestions
            .filter(x => x.quiz_id === q.id)
            .map(x => ({
              id: x.id,
              ordinal: x.ordinal,
              prompt: x.prompt,
              promptAlt: x.prompt_alt,
              answer: x.answer ?? null,
              answerAlt: x.answer_alt ?? null,
              points: x.points,
              layout: x.layout,
              roundTitle: x.round_title ?? null,
              roundTitleAlt: x.round_title_alt ?? null,
              roundImageId: x.round_image_id ?? null,
              timeLimit: x.time_limit,
              imageId: x.image_id,
              imageUrl: x.image_id ? '/api/images/' + x.image_id : null,
              thumbUrl: x.image_id ? '/api/images/' + x.image_id + '?thumb=1' : null
            }))
        }));
      }
      const result = {
        title: r.title,
        displayMode: display.modes.get(r.id) || r.display_mode || 'scores',
        displayLanguage: display.languages.get(r.id) || r.display_language || 'primary',
        games,
        activeGameId: activeGame?.id || null,
        game: game
          ? {
              ...game,
              questions: questions.map(q => {
                const questionExclusions = exclusionsByQuestion.get(q.id) || [];
                const questionScan = scanInfo.get(q.id);
                // Answers never reach display clients before the host reveals
                // them; hosts (includeQuizzes) always receive them. The raw
                // snake_case columns are kept out of the snapshot either way.
                const {
                  answer,
                  answer_alt,
                  answer_revealed,
                  round_title,
                  round_title_alt,
                  round_image_id,
                  time_limit,
                  ...rest
                } = q;
                const mapped = {
                  ...rest,
                  prompt: q.prompt,
                  promptAlt: q.prompt_alt,
                  answerRevealed: !!answer_revealed,
                  roundTitle: round_title ?? null,
                  roundTitleAlt: round_title_alt ?? null,
                  roundImageId: round_image_id ?? null,
                  timeLimit: time_limit ?? 0,
                  layout: q.layout,
                  imageId: q.image_id,
                  imageUrl: q.image_id ? '/api/images/' + q.image_id : null,
                  thumbUrl: q.image_id ? '/api/images/' + q.image_id + '?thumb=1' : null,
                  scanMode: questionScan?.mode || (questionExclusions.length ? 'reverse' : 'normal'),
                  scanLocked: !!questionScan || awardQuestionIds.has(q.id) || questionExclusions.length > 0,
                  winners: awards
                    .filter(a => a.question_id === q.id)
                    .map(a => ({ playerId: a.player_id, points: Number(a.points) }))
                };
                if (includeQuizzes) {
                  mapped.exclusions = questionExclusions;
                  mapped.excludedPlayerIds = questionExclusions.map(exclusion => exclusion.playerId);
                }
                if (includeQuizzes || answer_revealed) {
                  mapped.answer = answer ?? null;
                  mapped.answerAlt = answer_alt ?? null;
                }
                return mapped;
              })
            }
          : null,
        players,
        ...(includeQuizzes ? { quizzes } : {}),
        revision: Number(r.revision)
      };
      await c.query('COMMIT');
      return result;
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    }
  }

  /* All quizzes of a room (or one quiz) with their questions and the full
     image bytes, shaped for buildQuizExport(). Read-only. */
  async function quizExportData(c, roomId, quizId) {
    const quizRows = quizId
      ? (
          await c.query(
            'SELECT id,title,language_primary,language_secondary,updated_at FROM quizzes WHERE room_id=$1 AND id=$2',
            [roomId, quizId]
          )
        ).rows
      : (
          await c.query(
            'SELECT id,title,language_primary,language_secondary,updated_at FROM quizzes WHERE room_id=$1 ORDER BY updated_at DESC,id',
            [roomId]
          )
        ).rows;
    const quizIds = quizRows.map(q => q.id);
    const questionRows = quizIds.length
      ? (
          await c.query(
            'SELECT quiz_id,ordinal,prompt,prompt_alt,answer,answer_alt,points,layout,image_id,round_title,round_title_alt,round_image_id,time_limit FROM quiz_questions WHERE quiz_id=ANY($1::uuid[]) ORDER BY quiz_id,ordinal',
            [quizIds]
          )
        ).rows
      : [];
    const imageIds = [...new Set(questionRows.flatMap(q => [q.image_id, q.round_image_id]).filter(Boolean))];
    const imageRows = imageIds.length
      ? (
          await c.query('SELECT id,mime,bytes,data FROM quiz_images WHERE room_id=$1 AND id=ANY($2::uuid[])', [
            roomId,
            imageIds
          ])
        ).rows
      : [];
    return quizRows.map(q => ({
      title: q.title,
      languagePrimary: q.language_primary,
      languageSecondary: q.language_secondary,
      questions: questionRows
        .filter(x => x.quiz_id === q.id)
        .map(x => ({
          ordinal: x.ordinal,
          prompt: x.prompt,
          promptAlt: x.prompt_alt,
          answer: x.answer ?? null,
          answerAlt: x.answer_alt ?? null,
          points: x.points,
          layout: x.layout,
          roundTitle: x.round_title ?? null,
          roundTitleAlt: x.round_title_alt ?? null,
          imageId: x.image_id,
          roundImageId: x.round_image_id ?? null,
          timeLimit: x.time_limit
        })),
      images: imageRows.filter(img =>
        questionRows.some(x => x.quiz_id === q.id && [x.image_id, x.round_image_id].includes(img.id))
      )
    }));
  }

  /* Every role has its own cookie, so the host controls and the public screen
     work side by side in one browser. */
  function cookieName(req, role) {
    const secure = ctx.config.production || req.socket.encrypted;
    return `${secure ? '__Host-' : ''}${role === 'display' ? 'scorescan_display' : 'scorescan_session'}`;
  }

  function sessionCookie(req, token, maxAge, role = 'host') {
    const secure = ctx.config.production || req.socket.encrypted;
    return `${cookieName(req, role)}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
  }

  /* The session tokens a request may use for a role, best match first. The
     display cookie never counts as a host session. A screen that was paired
     before displays had their own cookie still has its token in the host
     cookie; the query below then checks the role that is stored with it. */
  function sessionTokens(req, requiredRole) {
    const token = role =>
      new RegExp(`(?:^|;\\s*)${cookieName(req, role)}=([A-Za-z0-9_-]{43})(?:;|$)`).exec(req.headers.cookie || '')?.[1];
    const host = { cookie: 'host', token: token('host'), role: requiredRole || null },
      display = { cookie: 'display', token: token('display'), role: 'display' };
    const candidates =
      requiredRole === 'host' ? [host] : requiredRole === 'display' ? [display, host] : [host, display];
    return candidates.filter(candidate => candidate.token);
  }

  /* All valid sessions of this browser for a role, or for any role. Each row
     carries session_cookie: the role whose cookie holds the token. */
  async function savedSessions(c, req, requiredRole, limit = 2) {
    const sessions = [];
    for (const { cookie, token, role } of sessionTokens(req, requiredRole)) {
      const room = (
        await c.query(
          `SELECT r.*,s.id AS session_id,s.expires_at AS session_expires_at
  FROM host_sessions s JOIN rooms r ON r.id=s.room_id
  WHERE s.token_hash=$1 AND ($2::text IS NULL OR s.socket_role=$2)
   AND s.revoked_at IS NULL AND s.expires_at>now()`,
          [hmac('browser-session:' + token), role]
        )
      ).rows[0];
      if (room) sessions.push({ ...room, session_cookie: cookie });
      if (sessions.length === limit) break;
    }
    return sessions;
  }

  async function savedSession(c, req, requiredRole) {
    return (await savedSessions(c, req, requiredRole, 1))[0] || null;
  }

  async function ticketSession(c, ticket, role) {
    if (typeof ticket !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(ticket)) return null;
    return (
      (
        await c.query(
          `WITH claimed AS(
   DELETE FROM socket_tickets
   WHERE token_hash=$1 AND socket_role=$2 AND expires_at>now()
   RETURNING session_id)
  SELECT r.*,s.id AS session_id,s.expires_at AS session_expires_at
  FROM claimed t JOIN host_sessions s ON s.id=t.session_id
  JOIN rooms r ON r.id=s.room_id
  WHERE s.socket_role=$2 AND s.revoked_at IS NULL AND s.expires_at>now()`,
          [hmac('socket-ticket:' + ticket), role]
        )
      ).rows[0] || null
    );
  }

  async function loginThrottle(c, [pairKey, roomKey]) {
    const rows = (
      await c.query(
        `INSERT INTO login_attempts(key_hash,attempts,expires_at)
  SELECT candidate,1,now()+interval '15 minutes' FROM unnest($1::bytea[]) AS hashes(candidate)
  ON CONFLICT(key_hash) DO UPDATE SET attempts=CASE WHEN login_attempts.expires_at<=now() THEN 1 ELSE login_attempts.attempts+1 END,
   expires_at=CASE WHEN login_attempts.expires_at<=now() THEN now()+interval '15 minutes' ELSE login_attempts.expires_at END
  RETURNING key_hash,attempts`,
        [[pairKey, roomKey]]
      )
    ).rows;
    let blocked = false,
      delayMs = 0;
    for (const row of rows) {
      if (row.key_hash.equals(pairKey) && row.attempts > LOGIN_PAIR_LIMIT) blocked = true;
      else if (row.key_hash.equals(roomKey) && row.attempts > LOGIN_ROOM_DELAY_THRESHOLD)
        delayMs = Math.min(250 * 2 ** (row.attempts - LOGIN_ROOM_DELAY_THRESHOLD), 8000);
    }
    return { blocked, delayMs };
  }

  async function sessionCheck(req, role) {
    const c = await pool.connect();
    try {
      return await savedSession(c, req, role);
    } finally {
      c.release();
    }
  }

  /* What the big screen of a room shows, inside the caller's transaction. Used
     by display.mode and by a question that opens a new round. */
  async function setDisplayMode(c, roomId, mode) {
    await c.query('SAVEPOINT display_mode');
    try {
      await c.query('UPDATE rooms SET display_mode=$1 WHERE id=$2', [mode, roomId]);
      await c.query('RELEASE SAVEPOINT display_mode');
    } catch (error) {
      await c.query('ROLLBACK TO SAVEPOINT display_mode');
      await c.query('RELEASE SAVEPOINT display_mode');
      if (error.code !== '42703') throw error;
      sec.log('warning', 'display_mode_column_missing', { roomId });
    }
    display.modes.set(roomId, mode);
    // The timer runs from the moment a question is first on the big screen.
    if (mode === 'question')
      await c.query(
        'UPDATE games SET question_started_at=clock_timestamp() WHERE room_id=$1 AND ended_at IS NULL AND question_started_at IS NULL',
        [roomId]
      );
  }

  /* Another question becomes the current one: its timer starts at once when the
     big screen shows questions, and otherwise when it does. */
  async function resetQuestionTimer(c, room) {
    const shown = (display.modes.get(room.id) || room.display_mode) === 'question';
    await c.query(
      'UPDATE games SET question_started_at=CASE WHEN $2::boolean THEN clock_timestamp() END WHERE room_id=$1 AND ended_at IS NULL',
      [room.id, shown]
    );
  }

  /* Lock the room row for the rest of the transaction, so parallel writers
     (image uploads, thumbnails, imports) cannot pass a storage-limit check
     together. */
  async function lockRoom(c, roomId) {
    await c.query('SELECT id FROM rooms WHERE id=$1 FOR UPDATE', [roomId]);
  }

  /* Quota usage of a room in bytes: uploaded originals plus all thumbnails.
     Images of the premade quiz are shipped by the app, so they do not count. */
  async function imageUsage(c, roomId) {
    const row = (
      await c.query(
        'SELECT COALESCE(SUM(bytes) FILTER (WHERE NOT premade),0)+COALESCE(SUM(thumb_bytes),0) AS total FROM quiz_images WHERE room_id=$1',
        [roomId]
      )
    ).rows[0];
    return Number(row ? row.total : 0);
  }

  async function schemaReady(c) {
    await c.query(`SELECT hs.socket_role,st.socket_role,la.key_hash
   FROM host_sessions hs CROSS JOIN socket_tickets st CROSS JOIN login_attempts la
   LIMIT 0`);
    await c.query('SELECT hash,room_id,expires_at FROM display_pairings LIMIT 0');
    await c.query('SELECT code_hash,claim_hash,room_id,expires_at FROM display_requests LIMIT 0');
    await c.query('SELECT display_mode,display_language,premade_seeded FROM rooms LIMIT 0');
    await c.query('SELECT premade FROM quiz_images LIMIT 0');
    await c.query('SELECT language_primary,language_secondary FROM quizzes LIMIT 0');
    await c.query(
      'SELECT prompt_alt,layout,answer,answer_alt,round_title,round_title_alt,round_image_id,time_limit FROM quiz_questions LIMIT 0'
    );
    await c.query('SELECT language_primary,language_secondary,question_started_at FROM games LIMIT 0');
    await c.query(
      'SELECT prompt_alt,layout,answer,answer_alt,round_title,round_title_alt,round_image_id,time_limit FROM game_questions LIMIT 0'
    );
    await c.query('SELECT question_id,created_at FROM answer_reveals LIMIT 0');
    await c.query('SELECT scan_mode FROM game_scans LIMIT 0');
    await c.query('SELECT id,question_id,player_id,idempotency_key FROM question_exclusions LIMIT 0');
  }

  return {
    audit,
    state,
    quizExportData,
    sessionCookie,
    savedSession,
    savedSessions,
    ticketSession,
    loginThrottle,
    sessionCheck,
    setDisplayMode,
    resetQuestionTimer,
    lockRoom,
    imageUsage,
    schemaReady,
    SESSION_TTL_SECONDS
  };
}

module.exports = { createStore };
