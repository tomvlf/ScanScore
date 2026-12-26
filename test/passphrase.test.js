'use strict';

const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  vm = require('node:vm');
const { strongPassword } = require('../lib/core/util.js');

const context = vm.createContext({ crypto: globalThis.crypto });
vm.runInContext(fs.readFileSync('public/host/passphrase.js', 'utf8'), context);
const words = vm.runInContext('PASSPHRASE_WORDS', context);

test('the word list is large, unique and easy to type', () => {
  assert.ok(words.length >= 256, `${words.length} words`);
  assert.equal(new Set(words).size, words.length);
  for (const word of words) assert.match(word, /^[a-z]{3,8}$/);
});

test('every suggestion passes the server password rules', () => {
  const seen = new Set();
  for (let i = 0; i < 2000; i++) {
    const phrase = context.suggestPassphrase('Familiequiz');
    assert.ok(strongPassword(phrase, 'Familiequiz'), phrase);
    seen.add(phrase);
  }
  assert.ok(seen.size > 1990);
});

test('a suggestion never contains the room name', () => {
  for (let i = 0; i < 500; i++) {
    const phrase = context.suggestPassphrase('Tak');
    assert.ok(strongPassword(phrase, 'Tak'), phrase);
  }
});
