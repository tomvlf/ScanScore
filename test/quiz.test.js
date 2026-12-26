'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const { imageMime, validUuid } = require('../lib/core/util.js');

test('image uploads are accepted only for real JPEG, PNG and WebP bytes', () => {
  const mime = bytes => imageMime(Buffer.from(bytes, 'hex'));
  assert.equal(mime('ffd8ffe000104a46494600010100'), 'image/jpeg');
  assert.equal(mime('89504e470d0a1a0a0000000d'), 'image/png');
  assert.equal(mime('524946460000000057454250'), 'image/webp');
  assert.equal(mime('3c73766720786d6c6e733d'), null);
  assert.equal(mime('000000000000'), null);
});

test('quiz image references require a UUID', () => {
  const valid = value => validUuid(value);
  assert.equal(valid('a3c0f0d4-1b2c-4d5e-8f90-123456789abc'), true);
  assert.equal(valid('../../etc/passwd'), false);
  assert.equal(valid('a3c0f0d4-1b2c-4d5e-8f90'), false);
  assert.equal(valid(42), false);
});
