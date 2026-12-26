'use strict';

/* HTML-driven asset lists for the browser tests (P4-3). Tests read the
   ordered <script src> and <link rel="stylesheet"> lists from the real HTML
   pages instead of hard-coding file names, so they follow the real load
   order when the pages are restructured. Not a test file itself:
   node --test only runs test/*.test.js. */

const fs = require('node:fs'),
  path = require('node:path'),
  vm = require('node:vm');

const root = path.join(__dirname, '..');

function pageHtml(page) {
  return fs.readFileSync(path.join(root, 'public', page), 'utf8');
}

/* Ordered local scripts of a page, in document order. The synchronous
   /theme.js bootstrap and the third-party /vendor/ scripts are skipped:
   tests fake the vendor globals (for example Html5Qrcode) and build their
   own theme environment. */
function pageScripts(page) {
  return [...pageHtml(page).matchAll(/<script\b[^>]*?\bsrc="\/([^"]+)"/g)]
    .map(match => match[1])
    .filter(src => src !== 'theme.js' && !src.startsWith('vendor/'));
}

/* Runs a page's scripts in a vm context, in the real HTML order. */
function loadPageScripts(context, page) {
  for (const src of pageScripts(page))
    vm.runInContext(fs.readFileSync(path.join(root, 'public', src), 'utf8'), context, { filename: src });
}

/* Concatenated stylesheets a page loads, in document order. */
function pageStyles(page) {
  const sources = [];
  for (const tag of pageHtml(page).match(/<link\b[^>]*>/g) || []) {
    if (!/\brel="stylesheet"/.test(tag)) continue;
    const href = tag.match(/\bhref="\/([^"]+)"/);
    if (href) sources.push(href[1]);
  }
  return sources.map(src => fs.readFileSync(path.join(root, 'public', src), 'utf8')).join('\n');
}

module.exports = { pageScripts, loadPageScripts, pageStyles };
