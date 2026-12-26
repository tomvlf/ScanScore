'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const {
  buildQuizExport,
  parseQuizExport,
  EXPORT_FORMAT,
  EXPORT_VERSION
} = require('../lib/features/quizzes/quizTransfer.js');

const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d', 'hex'), Buffer.alloc(64, 7)]);
const JPEG = Buffer.concat([Buffer.from('ffd8ffe000104a46494600010100', 'hex'), Buffer.alloc(64, 3)]);

function sampleRows() {
  return [
    {
      title: 'Filmavond',
      languagePrimary: 'Nederlands',
      languageSecondary: 'English',
      questions: [
        {
          ordinal: 1,
          prompt: 'Eerste vraag?',
          promptAlt: 'First question?',
          answer: 'Oppenheimer',
          answerAlt: 'Oppenheimer',
          points: 25,
          layout: 'split',
          imageId: 'img-a'
        },
        {
          ordinal: 2,
          prompt: 'Tweede vraag?',
          promptAlt: null,
          answer: null,
          answerAlt: null,
          points: 75,
          layout: 'stacked',
          imageId: null
        }
      ],
      images: [{ id: 'img-a', mime: 'image/png', data: PNG }]
    }
  ];
}

test('export document is versioned and self-contained', () => {
  const doc = buildQuizExport(sampleRows(), '2026-01-02T03:04:05.000Z');
  assert.equal(doc.app, 'scanscore');
  assert.equal(doc.format, EXPORT_FORMAT);
  assert.equal(doc.version, EXPORT_VERSION);
  assert.equal(doc.exportedAt, '2026-01-02T03:04:05.000Z');
  assert.equal(doc.quizzes.length, 1);
  const quiz = doc.quizzes[0];
  assert.equal(quiz.title, 'Filmavond');
  assert.equal(quiz.questions[0].image, 'img-1');
  assert.equal(quiz.questions[1].image, null);
  assert.equal(quiz.images.length, 1);
  assert.equal(quiz.images[0].mime, 'image/png');
  assert.equal(Buffer.from(quiz.images[0].data, 'base64').equals(PNG), true);
});

test('export then parse round-trips quizzes, questions and images', () => {
  const parsed = parseQuizExport(buildQuizExport(sampleRows()));
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].title, 'Filmavond');
  assert.equal(parsed[0].languagePrimary, 'Nederlands');
  assert.deepEqual(parsed[0].questions[0], {
    ordinal: 1,
    prompt: 'Eerste vraag?',
    promptAlt: 'First question?',
    answer: 'Oppenheimer',
    answerAlt: 'Oppenheimer',
    points: 25,
    layout: 'split',
    image: 'img-1',
    roundTitle: null,
    roundTitleAlt: null,
    roundImage: null,
    timeLimit: 60
  });
  assert.deepEqual(parsed[0].questions[1], {
    ordinal: 2,
    prompt: 'Tweede vraag?',
    promptAlt: null,
    answer: null,
    answerAlt: null,
    points: 75,
    layout: 'stacked',
    image: null,
    roundTitle: null,
    roundTitleAlt: null,
    roundImage: null,
    timeLimit: 60
  });
  assert.equal(parsed[0].images.length, 1);
  assert.equal(parsed[0].images[0].key, 'img-1');
  assert.ok(parsed[0].images[0].bytes.equals(PNG));
});

test('parse rejects wrong envelope, version and empty quiz lists', () => {
  const good = buildQuizExport(sampleRows());
  assert.throws(() => parseQuizExport(null), { code: 'format' });
  assert.throws(() => parseQuizExport([]), { code: 'format' });
  assert.throws(() => parseQuizExport({ ...good, app: 'other' }), { code: 'format' });
  assert.throws(() => parseQuizExport({ ...good, format: 'other' }), { code: 'format' });
  assert.throws(() => parseQuizExport({ ...good, version: 2 }), { code: 'version' });
  assert.throws(() => parseQuizExport({ ...good, quizzes: [] }), { code: 'quizzes' });
  assert.throws(() => parseQuizExport({ ...good, quizzes: 'x' }), { code: 'quizzes' });
  assert.throws(() => parseQuizExport({ ...good, quizzes: Array(51).fill(good.quizzes[0]) }), { code: 'quizzes' });
});

test('parse applies quizSave-level validation to every question', () => {
  const good = buildQuizExport(sampleRows());
  const withQuestions = questions => ({ ...good, quizzes: [{ ...good.quizzes[0], questions }] });
  assert.throws(() => parseQuizExport(withQuestions([])), { code: 'questions' });
  assert.throws(() => parseQuizExport(withQuestions([{ prompt: '', points: 10 }])), { code: 'question' });
  assert.throws(() => parseQuizExport(withQuestions([{ prompt: 'x'.repeat(501), points: 10 }])), { code: 'question' });
  assert.throws(() => parseQuizExport(withQuestions([{ prompt: 'ok', points: 0 }])), { code: 'question' });
  assert.throws(() => parseQuizExport(withQuestions([{ prompt: 'ok', points: 1000001 }])), { code: 'question' });
  assert.throws(() => parseQuizExport(withQuestions([{ prompt: 'ok', points: 10, promptAlt: 42 }])), {
    code: 'question'
  });
  assert.throws(() => parseQuizExport(withQuestions([{ prompt: 'ok', points: 10, answer: 42 }])), {
    code: 'question'
  });
  assert.throws(() => parseQuizExport(withQuestions([{ prompt: 'ok', points: 10, answerAlt: 'x'.repeat(501) }])), {
    code: 'question'
  });
  // unknown layout falls back to stacked, like quizSave
  const parsed = parseQuizExport(withQuestions([{ prompt: 'ok', points: 10, layout: 'banner' }]));
  assert.equal(parsed[0].questions[0].layout, 'stacked');
  // default languages when omitted
  const noLang = { ...good, quizzes: [{ title: 'T', questions: [{ prompt: 'ok', points: 1 }] }] };
  const parsedDefault = parseQuizExport(noLang);
  assert.equal(parsedDefault[0].languagePrimary, 'Nederlands');
  assert.equal(parsedDefault[0].languageSecondary, 'English');
});

test('parse validates image mime, strict base64 and size', () => {
  const doc = buildQuizExport(sampleRows());
  const quiz = doc.quizzes[0];
  const withImage = image => ({ ...doc, quizzes: [{ ...quiz, images: [image] }] });
  assert.throws(() => parseQuizExport(withImage({ key: 'img-1', mime: 'image/gif', data: PNG.toString('base64') })), {
    code: 'image'
  });
  assert.throws(() => parseQuizExport(withImage({ key: 'img-1', mime: 'image/png', data: '!!!not-base64!!!' })), {
    code: 'image'
  });
  // valid base64 that is not a PNG although the mime claims it
  assert.throws(() => parseQuizExport(withImage({ key: 'img-1', mime: 'image/png', data: JPEG.toString('base64') })), {
    code: 'image'
  });
  // duplicate keys and bad key names
  assert.throws(
    () =>
      parseQuizExport({
        ...doc,
        quizzes: [
          {
            ...quiz,
            images: [
              { key: 'img-1', mime: 'image/png', data: PNG.toString('base64') },
              { key: 'img-1', mime: 'image/png', data: PNG.toString('base64') }
            ]
          }
        ]
      }),
    { code: 'image' }
  );
  assert.throws(() => parseQuizExport(withImage({ key: '../etc', mime: 'image/png', data: PNG.toString('base64') })), {
    code: 'image'
  });
  // question referencing a missing image key
  assert.throws(
    () =>
      parseQuizExport({
        ...doc,
        quizzes: [{ ...quiz, questions: [{ ordinal: 1, prompt: 'ok', points: 1, image: 'img-99' }], images: [] }]
      }),
    { code: 'image_ref' }
  );
  // oversized image
  const big = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d', 'hex'), Buffer.alloc(5 * 1024 * 1024, 1)]);
  assert.throws(() => parseQuizExport(withImage({ key: 'img-1', mime: 'image/png', data: big.toString('base64') })), {
    code: 'image'
  });
});

test('rounds survive an export, and files from before rounds still import', () => {
  const question = { ordinal: 1, prompt: 'Vraag?', points: 10, layout: 'stacked' };
  const doc = buildQuizExport([
    { title: 'Rondes', questions: [{ ...question, roundTitle: 'Film', roundTitleAlt: 'Movies' }, question] }
  ]);
  const rounds = parsed => parsed[0].questions.map(({ roundTitle, roundTitleAlt }) => [roundTitle, roundTitleAlt]);
  assert.deepEqual(rounds(parseQuizExport(JSON.parse(JSON.stringify(doc)))), [
    ['Film', 'Movies'],
    [null, null]
  ]);
  const old = JSON.parse(JSON.stringify(doc));
  for (const entry of old.quizzes[0].questions) {
    delete entry.roundTitle;
    delete entry.roundTitleAlt;
    delete entry.roundImage;
  }
  assert.deepEqual(rounds(parseQuizExport(old)), [
    [null, null],
    [null, null]
  ]);
  const lost = JSON.parse(JSON.stringify(doc));
  lost.quizzes[0].questions[0].roundImage = 'img-9';
  assert.throws(() => parseQuizExport(lost), { code: 'image_ref' });
  old.quizzes[0].questions[0].roundTitle = 'x'.repeat(81);
  assert.throws(() => parseQuizExport(old), { code: 'question' });
});

test('the time limit survives an export, and files from before timers get a minute', () => {
  const question = { ordinal: 1, prompt: 'Vraag?', points: 10, layout: 'stacked' };
  const doc = buildQuizExport([
    { title: 'Tijd', questions: [{ ...question, timeLimit: 90 }, { ...question, timeLimit: 0 }, question] }
  ]);
  const limits = value => parseQuizExport(value)[0].questions.map(entry => entry.timeLimit);
  assert.deepEqual(limits(doc), [90, 0, 60]);
  for (const entry of doc.quizzes[0].questions) delete entry.timeLimit;
  assert.deepEqual(limits(doc), [60, 60, 60]);
  doc.quizzes[0].questions[0].timeLimit = 4000;
  assert.throws(() => parseQuizExport(doc), { code: 'question' });
});
