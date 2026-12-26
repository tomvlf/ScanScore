'use strict';

/* Browser suite (P2-2). Drives the real host page and the public scoreboard in
   Chromium against a stack started with the browser override:

     docker compose -f compose.yml -f compose.browser.yml up -d --build --wait
     npm run test:browser

   This suite guards the P0-2 fix (becc92b): quiz images and quiz export are
   fetched by the browser without an Origin header on same-origin GETs, and
   must not be refused with 403. Players and winners are added over WebSocket
   from this test; real camera scanning stays a manual check. */

const { test, expect } = require('@playwright/test');
const crypto = require('node:crypto');
const fs = require('node:fs');
const { WsClient, pngBuffer } = require('./helpers.js');

const baseURL = process.env.APP_URL || 'http://localhost:8088';
const roomName = `Browser quiz ${crypto.randomBytes(4).toString('hex')}`;
const secret = 'correct horse battery staple';
const quizTitle = 'Browser test quiz';
const quizPrompt = 'Which planet appears red in the night sky?';

/* Console errors and uncaught page errors per page, checked at the end. */
const consoleProblems = [];
function watchConsole(page, label) {
  page.on('console', message => {
    if (message.type() === 'error') consoleProblems.push(`[${label}] console: ${message.text()}`);
  });
  page.on('pageerror', error => consoleProblems.push(`[${label}] pageerror: ${error.message}`));
}

function currentQuestion(state) {
  return state.game.questions.find(question => question.ordinal === state.game.question);
}

const ctx = {
  context: null,
  hostPage: null,
  hostClient: null,
  displayContext: null,
  displayPage: null,
  quizId: null,
  imageSrc: null
};

test.describe.configure({ mode: 'serial' });

test.afterAll(async () => {
  ctx.hostClient?.close();
  await ctx.displayContext?.close();
  await ctx.context?.close();
});

/* Playwright gives every test a fresh browser context, which would lose the
   session cookie. The suite therefore runs serially in one shared context:
   the host page stays logged in across the tests. */
test('the host creates a room in the browser', async ({ browser }) => {
  ctx.context = await browser.newContext({ baseURL, viewport: { width: 1280, height: 800 } });
  const page = await ctx.context.newPage();
  watchConsole(page, 'host');
  ctx.hostPage = page;
  await page.goto('/');
  await expect(page.locator('#login')).toBeVisible();
  await page.click('#showCreate');
  await expect(page.locator('#newSecret')).toHaveValue(/^[a-z]+(-[a-z]+){3}-\d\d$/);
  await page.fill('#newRoomName', roomName);
  await page.fill('#newSecret', secret);
  // Enter does what the only visible button does.
  await page.press('#newSecret', 'Enter');
  await expect(page.locator('#app')).toBeVisible();
  await expect(page.locator('#status')).toContainText('Live');
  await expect(page.locator('#roomTitle')).toHaveText(roomName);

  // A new room starts with three rows: players, quiz and big screen.
  await expect(page.locator('#startPlayers')).toContainText('Nog geen spelers');
  await expect(page.locator('#quizSelect option:checked')).toContainText('Trivia Time');
  await expect(page.locator('#startScreenRow')).toContainText('Nog niet verbonden');
  await expect(page.locator('.rail button')).toHaveText(['Spelen', 'Spelers', 'Quizzen']);
  await page.click('#openRoomMenu');
  await page.click('#roomMenu [data-page="more"]');
  await expect(page.locator('#roomMenu')).toBeHidden();
  await expect(page.locator('#themePicker')).toBeVisible();
  await page.click('button.nav[data-page="play"]');

  // A second host session over WebSocket, used to add players and winners
  // the way the test instead of the camera would.
  ctx.hostClient = new WsClient(baseURL, roomName, secret, 'host');
  await ctx.hostClient.connect();
});

test('the host builds a quiz with an image in the editor', async () => {
  const page = ctx.hostPage;
  await page.click('button.nav[data-page="quizzes"]');
  await page.click('#newQuiz');
  await expect(page.locator('#quizEditor')).toBeVisible();
  await page.fill('#quizTitleInput', quizTitle);
  await page.fill('[data-prompt="0"]', quizPrompt);
  await page.fill('[data-points="0"]', '50');
  await page.setInputFiles('[data-image-input="0"]', {
    name: 'question.png',
    mimeType: 'image/png',
    buffer: pngBuffer(64, 48, [194, 64, 42])
  });
  await expect(page.locator('#quizStatus')).toHaveText('Afbeelding klaar.');
  // The editor preview loads the uploaded image through the browser, without
  // an Origin header: this must not be refused (P0-2).
  await page.waitForFunction(
    () => {
      const image = document.querySelector('[data-image-drop="0"] img');
      return image && image.complete && image.naturalWidth > 0;
    },
    null,
    { timeout: 15000 }
  );
  await page.click('#saveQuiz');
  await expect(page.locator('#quizEditor')).toBeHidden();
  // New rooms also contain the premade quiz, so target the quiz created here.
  const quizCard = page
    .locator('#quizList .quiz-card')
    .filter({ has: page.getByRole('heading', { name: quizTitle, exact: true }) });
  await expect(quizCard).toBeVisible();
  ctx.quizId = await quizCard.locator('[data-start-quiz]').getAttribute('data-start-quiz');
  expect(ctx.quizId).toMatch(/^[0-9a-f-]{36}$/);
});

test('quiz export downloads valid JSON in the browser', async () => {
  const page = ctx.hostPage;
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 15000 }),
    page.click('#exportQuizzes')
  ]);
  expect(download.suggestedFilename()).toMatch(/^scorescan-quizzen-\d{8}-\d{4}\.json$/);
  const doc = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
  expect(doc.app).toBe('scanscore');
  expect(doc.format).toBe('scanscore-quiz-export');
  const quiz = doc.quizzes.find(entry => entry.title === quizTitle);
  expect(quiz).toBeDefined();
  expect(quiz.questions).toHaveLength(1);
  expect(quiz.questions[0].prompt).toBe(quizPrompt);
  expect(quiz.images).toHaveLength(1);
  expect(quiz.questions[0].image).toBe(quiz.images[0].key);
  const bytes = Buffer.from(quiz.images[0].data, 'base64');
  expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
});

test('the quiz image really loads on the host page', async () => {
  const page = ctx.hostPage;
  await page.click('button.nav[data-page="play"]');
  await page.waitForFunction(
    id => [...document.querySelectorAll('#quizSelect option')].some(option => option.value === id),
    ctx.quizId,
    { timeout: 15000 }
  );
  await page.selectOption('#quizSelect', ctx.quizId);
  await page.click('#startGame');
  await expect(page.locator('#currentQuestion')).toBeVisible();
  await page.waitForFunction(
    () => {
      const image = document.querySelector('#questionImage');
      return image && image.complete && image.naturalWidth > 0;
    },
    null,
    { timeout: 15000 }
  );
  ctx.imageSrc = await page.locator('#questionImage').getAttribute('src');
  expect(ctx.imageSrc).toMatch(/^\/api\/images\/[0-9a-f-]{36}$/);
});

test('the quiz image really loads on the scoreboard', async ({ browser }) => {
  // A separate browser context: the scoreboard logs in with the display role
  // and must not overwrite the host session cookie.
  ctx.displayContext = await browser.newContext({ baseURL, viewport: { width: 1280, height: 800 } });
  const display = await ctx.displayContext.newPage();
  watchConsole(display, 'display');
  ctx.displayPage = display;
  await display.goto('/scoreboard.html');
  await expect(display.locator('#auth')).toBeVisible();
  // P3-3: the scoreboard pairs with a one-time code instead of the room
  // password. The host page holds the host session, so it can issue a code.
  const code = await ctx.hostPage.evaluate(() =>
    fetch('/api/display/pairing', { method: 'POST' })
      .then(response => response.json())
      .then(body => body.code)
  );
  await display.click('#typeCode summary');
  await display.fill('#pairCode', code);
  await display.click('#connect');
  await expect(display.locator('#board')).toBeVisible();
  await expect(display.locator('#title')).toHaveText(roomName);

  // Switch the public display to question mode over the host WebSocket.
  await ctx.hostClient.action('display.mode', { mode: 'question' }, state => state.displayMode === 'question');
  await expect(display.locator('#questionStage')).toBeVisible();
  await display.waitForFunction(
    () => {
      const image = document.querySelector('#stageImage');
      return image && image.complete && image.naturalWidth > 0;
    },
    null,
    { timeout: 15000 }
  );
  expect(await display.locator('#stageImage').getAttribute('src')).toBe(`${ctx.imageSrc}?role=display`);
});

test('players and a winner added over WebSocket update the scoreboard', async () => {
  const host = ctx.hostClient;
  await host.action('player.add', { name: 'Lena', playerType: 'person', code: 'qr-lena-0001' }, state =>
    state.players.some(player => player.name === 'Lena')
  );
  await host.action('player.add', { name: 'Noah', playerType: 'team', code: 'qr-noah-0002' }, state =>
    state.players.some(player => player.name === 'Noah')
  );
  // Back to scores mode so the scoreboard shows the ranking.
  await host.action('display.mode', { mode: 'scores' }, state => state.displayMode === 'scores');

  const state = await host.state();
  const min = host.lastRevision;
  host.send({
    type: 'scan.award',
    code: 'qr-lena-0001',
    idempotencyKey: crypto.randomUUID(),
    gameId: state.game.id,
    questionId: currentQuestion(state).id
  });
  const result = await host.next(message => message.type === 'scan.result' || message.type === 'error');
  expect(result).toMatchObject({ type: 'scan.result', ok: true, name: 'Lena', winnerCount: 1 });
  await host.next(
    message =>
      message.type === 'state' && message.state.revision > min && currentQuestion(message.state).winners.length === 1
  );

  const display = ctx.displayPage;
  await expect(display.locator('#scoreList .leader')).toContainText('Lena');
  await expect(display.locator('#scoreList .leader .points')).toHaveText('50');
  await expect(display.locator('#scoreList .leader .gained')).toHaveText('+50');
  await expect(ctx.hostPage.locator('#winnerCount')).toHaveText('1');
});

test('a correction updates the scoreboard', async () => {
  const host = ctx.hostClient;
  const state = await host.state();
  const min = host.lastRevision;
  host.send({ type: 'award.undo', gameId: state.game.id, questionId: currentQuestion(state).id });
  await host.next(
    message =>
      message.type === 'state' && message.state.revision > min && currentQuestion(message.state).winners.length === 0
  );

  const display = ctx.displayPage;
  const lena = display.locator('#scoreList li').filter({ hasText: 'Lena' });
  await expect(lena.locator('.points')).toHaveText('0');
  await expect(lena.locator('.rank')).toHaveText('–');
  await expect(display.locator('#scoreList .leader')).toHaveCount(0);
  await expect(ctx.hostPage.locator('#winnerCount')).toHaveText('0');
});

test('a multiple choice question fits the public screen and the editor preview', async () => {
  const host = ctx.hostClient,
    display = ctx.displayPage;
  let state = await host.state();
  await host.action('game.stop', { gameId: state.game.id, questionId: currentQuestion(state).id });
  const quizId = state.quizzes.find(quiz => quiz.title === 'Trivia Time').id;
  state = (await host.action('game.start', { quizId }, next => next.game?.quizTitle === 'Trivia Time')).state;
  await expect(display.locator('#roundStage')).toContainText('Dieren');
  await host.action('display.mode', { mode: 'question' }, next => next.displayMode === 'question');
  const question = currentQuestion(state);
  await host.action('answer.reveal', { gameId: state.game.id, questionId: question.id });
  await expect(display.locator('#stageOptions .correct')).toContainText(question.answer);

  /* Offsets ignore the reveal animation; the text must start and end inside the
     stage, the stage must end inside the window and nothing may scroll. */
  const overflow = (page, stage) =>
    page.locator(stage).evaluate(element => {
      const copy = element.querySelector('.stage-copy');
      return {
        text: copy.offsetTop + copy.offsetHeight > element.clientHeight,
        top: copy.offsetTop < 0,
        stage: element.getBoundingClientRect().bottom > window.innerHeight
      };
    });
  const inside = { text: false, top: false, stage: false };
  for (const viewport of [
    { width: 1920, height: 1080 },
    { width: 1366, height: 768 },
    { width: 1280, height: 720 },
    { width: 1280, height: 800 }
  ]) {
    await display.setViewportSize(viewport);
    for (const layout of ['split', 'overlay', 'text', 'stacked']) {
      await display.evaluate(name => {
        const stage = document.querySelector('#questionStage');
        stage.setAttribute('data-layout', name);
        window.dispatchEvent(new Event('resize'));
      }, layout);
      expect(await overflow(display, '#questionStage'), `${layout} at ${viewport.width}px`).toEqual(inside);
    }
  }

  const page = ctx.hostPage;
  // The host page follows the game that the other host session started.
  await page.click('#openMenu');
  await page.click('#gameMenu [data-page="quizzes"]');
  await page.click(`[data-edit-quiz="${quizId}"]`);
  await page.click('[data-preview-question="0"]');
  await expect(page.locator('#previewStage')).toBeVisible();
  expect(await overflow(page, '#previewStage')).toEqual(inside);
  await page.click('#closeQuestionPreview');
  await page.click('#closeQuizEditor');
});

test('one button leads the round and the public screen follows', async () => {
  const page = ctx.hostPage,
    display = ctx.displayPage,
    button = page.locator('#next');
  await page.click('button.nav[data-page="play"]');
  await expect(page.locator('.rail')).toBeHidden();
  // Taps closer together than a person would make them are ignored.
  const press = async (label, target = button) => {
    await expect(target).toHaveText(label);
    await page.waitForTimeout(450);
    await target.click();
  };
  await press('Toon stand');
  await expect(display.locator('#standings')).toBeVisible();
  await expect(display.locator('#questionStage')).toBeHidden();
  await expect(page.locator('#boardStandings li')).toHaveCount(await display.locator('#scoreList li').count());
  await expect(page.locator('#currentQuestion')).toBeHidden();
  await press('Volgende vraag');
  await expect(display.locator('#questionStage')).toBeVisible();
  await expect(display.locator('#stageNumber')).toHaveText('2 van 72');
  await expect(display.locator('#stageOptions .correct')).toHaveCount(0);
  await press('Toon antwoord');
  await expect(display.locator('#stageOptions .correct')).toHaveCount(1);
  await press('Stand overslaan', page.locator('#skipStandings'));
  await expect(display.locator('#stageNumber')).toHaveText('3 van 72');

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('body > header')).toBeHidden();
  const scroll = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
  expect(scroll, 'the console fits one phone screen').toBe(0);
  expect(await page.locator('button:visible, select:visible').count()).toBeLessThanOrEqual(8);
  await page.setViewportSize({ width: 1280, height: 800 });
});

test('rounds: a theme before the first question and a podium after the last one', async () => {
  const page = ctx.hostPage,
    display = ctx.displayPage,
    host = ctx.hostClient;
  let state = await host.state();
  await host.action(
    'game.stop',
    { gameId: state.game.id, questionId: currentQuestion(state).id },
    next => !next.activeGameId
  );

  await page.click('button.nav[data-page="quizzes"]');
  await page.click('#newQuiz');
  await page.fill('#quizTitleInput', 'Quiz met rondes');
  await page.fill('[data-prompt="0"]', 'Wie regisseerde Jaws?');
  await expect(page.locator('[data-time-limit="0"]')).toHaveValue('60');
  await page.locator('[data-time-limit="0"]').selectOption('90');
  await page.click('[data-start-round="0"]');
  await page.fill('[data-round-title="0"]', 'Film');
  await page.setInputFiles('[data-round-image-input="0"]', {
    name: 'round.png',
    mimeType: 'image/png',
    buffer: pngBuffer(64, 48, [42, 120, 194])
  });
  await expect(page.locator('#quizStatus')).toHaveText('Afbeelding klaar.');
  await expect(page.locator('[data-round-image-drop="0"] img')).toHaveCount(1);
  await expect(page.locator('[data-image-drop="0"] img')).toHaveCount(0);
  await page.click('#addRound');
  await expect(page.locator('[data-round-title="1"]')).toBeFocused();
  await page.fill('[data-round-title="1"]', 'Muziek');
  await page.fill('[data-prompt="1"]', 'Wie zong Imagine?');
  // The rounds stay where they are when their questions trade places.
  await page.click('[data-move-down="0"]');
  await expect(page.locator('[data-round-title="0"]')).toHaveValue('Film');
  await expect(page.locator('[data-round-image-drop="0"] img')).toHaveCount(1);
  await expect(page.locator('[data-prompt="0"]')).toHaveValue('Wie zong Imagine?');
  await page.click('[data-move-down="0"]');
  await page.click('#saveQuiz');
  await expect(page.locator('#quizEditor')).toBeHidden();

  await page.click('button.nav[data-page="play"]');
  await page.locator('#quizSelect').selectOption({ label: 'Quiz met rondes · 2 vragen' });
  await page.click('#startGame');
  await expect(display.locator('#roundNumber')).toHaveText('Ronde 1 van 2');
  await expect(display.locator('#roundTitle')).toHaveText('Film');
  await expect
    .poll(() => display.locator('#roundImage').evaluate(image => image.offsetHeight > 0 && image.naturalWidth))
    .toBe(64);
  await expect(display.locator('#questionStage')).toBeHidden();
  await expect(page.locator('#boardRoundTitle')).toHaveText('Film');
  await expect.poll(() => page.locator('#boardRoundImage').evaluate(image => image.naturalWidth)).toBe(64);
  const press = async (label, target = page.locator('#next')) => {
    await expect(target).toHaveText(label);
    await page.waitForTimeout(450);
    await target.click();
  };
  await press('Toon vraag');
  await expect(display.locator('#stagePrompt')).toHaveText('Wie regisseerde Jaws?');
  await expect(display.locator('#stageTimer')).toHaveText(/^1:2\d$/);
  await expect(page.locator('#consoleTimer')).toHaveText(/^1:2\d$/);
  await display.reload();
  await expect(display.locator('#stageTimer')).toHaveText(/^1:[12]\d$/);

  state = await host.state();
  host.send({
    type: 'scan.award',
    code: 'qr-lena-0001',
    idempotencyKey: crypto.randomUUID(),
    gameId: state.activeGameId,
    questionId: currentQuestion(state).id
  });
  await expect(page.locator('#winnerCount')).toHaveText('1');
  await press('Toon stand');
  await expect(display.locator('#standings')).toBeVisible();
  await press('Toon podium');
  await expect(display.locator('#podiumTitle')).toHaveText('Top 3 na ronde 1');
  await expect(display.locator('#podiumSteps .step-1')).toContainText('Lena');
  await expect(display.locator('#podiumSteps li')).toHaveCount(1);
  await expect(page.locator('#boardPodium .step-1')).toContainText('Lena');
  await press('Volgende ronde');
  await expect(display.locator('#roundTitle')).toHaveText('Muziek');
  await expect(display.locator('#roundMedia')).toBeHidden();
  await expect(display.locator('#podiumStage')).toBeHidden();
  await press('Toon vraag');
  await press('Toon stand');
  await press('Toon podium');
  await press('Quiz afronden');
  await page.click('#confirmOk');
  await expect(display.locator('#podiumTitle')).toHaveText('Eindstand');
  // The next tests use a running game.
  await page.click('#startGame');
  await expect(page.locator('#console')).toBeVisible();
});

test('the display cannot perform host actions', async () => {
  // HTTP: the display session is refused on a host route.
  const status = await ctx.displayPage.evaluate(() =>
    fetch('/api/quizzes', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    }).then(response => response.status)
  );
  expect(status).toBe(401);

  // WebSocket: a display socket cannot run host actions either.
  const displayClient = new WsClient(baseURL, roomName, secret, 'display');
  await displayClient.connect();
  displayClient.send({ type: 'player.add', name: 'Intruder', playerType: 'person', code: 'qr-intruder-0003' });
  expect(await displayClient.closed).toBe(1011);
  displayClient.close();

  const state = await ctx.hostClient.state();
  expect(state.players.some(player => player.name === 'Intruder')).toBe(false);
});

test('the host opens the big screen in the same browser and stays signed in', async () => {
  const page = ctx.hostPage;
  await page.click('#openMenu');
  await page.click('#gameMenu [data-open-screens]');
  await expect(page.locator('#gameMenu')).toBeHidden();
  const [screen] = await Promise.all([ctx.context.waitForEvent('page'), page.click('#displayMore')]);
  watchConsole(screen, 'own display');
  await expect(screen.locator('#board')).toBeVisible();
  await expect(screen.locator('#auth')).toBeHidden();
  // The host hears that the screen arrived.
  await expect(page.locator('#screenDialog')).toBeHidden();
  await expect(page.locator('#toast')).toHaveText('Het grote scherm is verbonden.');
  await page.reload();
  await expect(page.locator('#app')).toBeVisible();

  await screen.mouse.move(200, 200);
  await screen.click('#logout');
  await expect(screen.locator('#app')).toBeVisible();
  await screen.close();
  await page.reload();
  await expect(page.locator('#app')).toBeVisible();
});

test('the host connects another device by scanning its QR code', async ({ browser }) => {
  // The link in the QR code stands in for the camera, which needs real video.
  const context = await browser.newContext({ baseURL, viewport: { width: 1280, height: 720 } });
  const screen = await context.newPage();
  watchConsole(screen, 'scanned display');
  await screen.goto('/scoreboard.html');
  await expect(screen.locator('#screenQr svg')).toBeVisible();
  const shown = await screen.locator('#screenCodeText').textContent();
  const page = ctx.hostPage;
  await page.goto('/#koppel=' + shown.replace(' ', ''));
  await expect(page.locator('#confirmText')).toContainText(shown);
  expect(new URL(page.url()).hash).toBe('');
  await page.click('#confirmOk');
  await expect(screen.locator('#board')).toBeVisible();
  await expect(page.locator('#toast')).toHaveText('Het grote scherm is verbonden.');
  await expect(screen.locator('#auth')).toBeHidden();
  await context.close();
});

test('no CSP errors or page errors in the console', async () => {
  /* Only "Failed to load resource: 401" entries are tolerated: the
     session-restore probe without a cookie and the deliberate display-refusal
     check both answer 401 by design. Every CSP violation every other failed resource (a 403 from a P0-2 regression for example) and
     every uncaught page error fails the suite. */
  const unexpected = consoleProblems.filter(entry => {
    if (entry.includes('Failed to load resource: the server responded with a status of 401')) return false;
    return true;
  });
  expect(unexpected).toEqual([]);
});
