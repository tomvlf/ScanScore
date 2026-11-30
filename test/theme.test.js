'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  vm = require('node:vm');

/* Loads public/theme.js in a fake browser: enough document/localStorage to
   verify the saved theme is applied before first paint, that picker clicks
   switch and persist, and that invalid values fall back to 'auto'. */

function makeButton(id) {
  const classes = new Set();
  return {
    getAttribute: name => (name === 'data-theme' ? id : null),
    classList: {
      toggle(name, on) {
        if (on) classes.add(name);
        else classes.delete(name);
      },
      contains: name => classes.has(name)
    }
  };
}

function loadTheme({ saved, dark = false, storageBroken = false } = {}) {
  const storage = new Map();
  if (saved !== undefined && saved !== null) storage.set('scorescan-theme', saved);
  const rootAttrs = {};
  const metaAttrs = { content: '#c2402a' };
  const listeners = {};
  const buttons = ['auto', 'poster', 'inkt', 'stage', 'krijt', 'neon'].map(makeButton);
  const meta = {
    setAttribute: (name, value) => {
      metaAttrs[name] = value;
    },
    getAttribute: name => metaAttrs[name]
  };
  const sandbox = {
    document: {
      readyState: 'loading',
      documentElement: {
        setAttribute: (name, value) => {
          rootAttrs[name] = value;
        },
        removeAttribute: name => {
          delete rootAttrs[name];
        },
        getAttribute: name => rootAttrs[name]
      },
      querySelector: selector => (selector === 'meta[name="theme-color"]' ? meta : null),
      querySelectorAll: selector => (selector === 'button[data-theme]' ? buttons : []),
      addEventListener: (type, handler) => {
        (listeners[type] = listeners[type] || []).push(handler);
      }
    },
    localStorage: storageBroken
      ? {
          getItem() {
            throw Error('denied');
          },
          setItem() {
            throw Error('denied');
          }
        }
      : {
          getItem: key => (storage.has(key) ? storage.get(key) : null),
          setItem: (key, value) => storage.set(key, String(value)),
          removeItem: key => storage.delete(key)
        },
    window: {
      matchMedia: query => ({
        matches: query.includes('prefers-color-scheme: dark') && dark,
        addEventListener() {}
      })
    },
    console
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync('public/theme.js', 'utf8'), sandbox);
  const fire = type => (listeners[type] || []).forEach(handler => handler());
  const click = button =>
    (listeners.click || []).forEach(handler =>
      handler({ target: { closest: selector => (selector === 'button[data-theme]' ? button : null) } })
    );
  return { sandbox, buttons, rootAttrs, metaAttrs, storage, fire, click };
}

test('theme.js defaults to auto without touching storage or setting data-theme', () => {
  const env = loadTheme();
  assert.equal(env.sandbox.window.scoreTheme.current(), 'auto');
  assert.equal(env.rootAttrs['data-theme'], undefined);
  assert.equal(env.storage.has('scorescan-theme'), false);
  assert.equal(env.metaAttrs.content, '#c2402a');
  env.fire('DOMContentLoaded');
  assert.ok(env.buttons[0].classList.contains('active'));
  assert.ok(env.buttons.slice(1).every(button => !button.classList.contains('active')));
});

test('saved theme is applied on load, before paint, without rewriting storage', () => {
  const env = loadTheme({ saved: 'neon', dark: true });
  assert.equal(env.rootAttrs['data-theme'], 'neon');
  assert.equal(env.storage.get('scorescan-theme'), 'neon');
  assert.equal(env.metaAttrs.content, '#8f7bff');
  assert.equal(env.sandbox.window.scoreTheme.current(), 'neon');
  env.fire('DOMContentLoaded');
  assert.ok(env.buttons[5].classList.contains('active'));
  assert.ok(env.buttons.slice(0, 5).every(button => !button.classList.contains('active')));
});

test('auto mode follows the OS dark scheme for the meta theme-color', () => {
  const env = loadTheme({ dark: true });
  assert.equal(env.metaAttrs.content, '#e0603f');
  assert.equal(env.rootAttrs['data-theme'], undefined);
});

test('an invalid saved value falls back to auto and clears the attribute', () => {
  const env = loadTheme({ saved: 'regenboog' });
  assert.equal(env.rootAttrs['data-theme'], undefined);
  assert.equal(env.sandbox.window.scoreTheme.current(), 'auto');
});

test('clicking a picker button switches the theme, persists it and syncs active states', () => {
  const env = loadTheme();
  env.click(env.buttons[3]);
  assert.equal(env.rootAttrs['data-theme'], 'stage');
  assert.equal(env.storage.get('scorescan-theme'), 'stage');
  assert.equal(env.metaAttrs.content, '#e89b2e');
  assert.equal(env.sandbox.window.scoreTheme.current(), 'stage');
  assert.ok(env.buttons[3].classList.contains('active'));
  assert.ok(env.buttons.filter((_, index) => index !== 3).every(button => !button.classList.contains('active')));
  env.click(env.buttons[0]);
  assert.equal(env.rootAttrs['data-theme'], undefined);
  assert.equal(env.storage.get('scorescan-theme'), 'auto');
  assert.ok(env.buttons[0].classList.contains('active'));
});

test('apply() rejects unknown names and survives unavailable storage', () => {
  const env = loadTheme({ storageBroken: true });
  assert.equal(env.sandbox.window.scoreTheme.apply('krijt'), 'krijt');
  assert.equal(env.rootAttrs['data-theme'], 'krijt');
  assert.equal(env.sandbox.window.scoreTheme.apply('onzin'), 'auto');
  assert.equal(env.rootAttrs['data-theme'], undefined);
  assert.equal(env.sandbox.window.scoreTheme.themes.join(','), 'poster,inkt,stage,krijt,neon');
  assert.equal(env.sandbox.window.scoreTheme.storageKey, 'scorescan-theme');
});
