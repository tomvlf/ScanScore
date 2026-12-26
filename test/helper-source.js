'use strict';

/* Combined server source (entrypoint + all lib modules, any depth) for the
   static contract tests. Not a test file itself — node --test only runs
   test/*.test.js. */

const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');

function listLibFiles(dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listLibFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.js')) files.push(full);
  }
  return files;
}

function serverSource() {
  const files = ['server.js', ...listLibFiles(path.join(root, 'lib'))].map(f => path.relative(root, f)).sort();
  return files.map(f => fs.readFileSync(path.join(root, f), 'utf8')).join('\n');
}

module.exports = { serverSource, root };
