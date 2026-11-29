'use strict';

/* Combined server source (entrypoint + lib modules) for the static contract
   tests. Not a test file itself — node --test only runs test/*.test.js. */

const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');

function serverSource() {
  const files = [
    'server.js',
    ...fs
      .readdirSync(path.join(root, 'lib'))
      .filter(f => f.endsWith('.js'))
      .sort()
      .map(f => path.join('lib', f))
  ];
  return files.map(f => fs.readFileSync(path.join(root, f), 'utf8')).join('\n');
}

module.exports = { serverSource, root };
