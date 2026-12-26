'use strict';

/* Module-boundary rules for lib/ (hardening plan section 8, task P2-3).

   Today lib/ is flat, so this test enforces the analogous layering:
   - the pure core helpers (util, constants, config, security) never require
     the store, HTTP, WS, feature or app modules;
   - a feature never requires a different feature (modules inside one feature
     directory may import each other);
   - the whole lib/ require graph is acyclic.

   When P4-1 creates lib/core, lib/http, lib/ws and lib/features, the target
   layout is detected automatically and the section-8 rules switch on:
   features may use core, http and ws but not each other, and core uses no
   feature. Every lib/ module must map to a layer; an unmapped module fails
   the test so new files are classified deliberately. */

const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path');

const LIB_DIR = path.join(__dirname, '..', 'lib');

/* Flat layout (pre-P4-1): layer of each current lib/ module, relative to lib/. */
const FLAT_LAYERS = {
  'util.js': 'core',
  'constants.js': 'core',
  'config.js': 'core',
  'security.js': 'core',
  'store.js': 'store',
  'httpApi.js': 'http',
  'ws.js': 'ws',
  'quizTransfer.js': 'feature',
  'app.js': 'app'
};

/* Forbidden layer pairs for the flat layout: core helpers stay pure, and
   features never import each other (vacuous today, but structural). */
const FLAT_FORBIDDEN = [
  ['core', 'store'],
  ['core', 'http'],
  ['core', 'ws'],
  ['core', 'feature'],
  ['core', 'app'],
  ['feature', 'feature']
];

/* Target layout (plan section 8, active once lib/core exists):
   features may use core, http and ws but not each other; core uses no feature.
   Modules inside one feature directory may import each other (for example
   features/quizzes/quizzes.js next to quizTransfer.js); only cross-feature
   imports are forbidden, so ['feature', 'feature'] is checked per feature
   directory below instead of as a layer pair. */
const TARGET_FORBIDDEN = [['core', 'feature']];

function listLibFiles(dir = LIB_DIR) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listLibFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.js')) files.push(full);
  }
  return files;
}

/* Relative require() targets of one file that resolve inside lib/. */
function localRequires(file) {
  const source = fs.readFileSync(file, 'utf8');
  const targets = [];
  for (const match of source.matchAll(/\brequire\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    if (!/^\.{1,2}\//.test(match[1])) continue;
    const resolved = path.resolve(path.dirname(file), match[1]);
    if (resolved.startsWith(LIB_DIR + path.sep) && fs.existsSync(resolved)) targets.push(resolved);
  }
  return targets;
}

function buildGraph() {
  const graph = new Map();
  for (const file of listLibFiles()) graph.set(file, new Set(localRequires(file)));
  return graph;
}

function findCycles(graph) {
  const cycles = [];
  const state = new Map(); // 1 = on the DFS stack, 2 = done
  const stack = [];
  function visit(node) {
    const s = state.get(node) || 0;
    if (s === 2) return;
    if (s === 1) {
      cycles.push([...stack.slice(stack.indexOf(node)), node].map(f => path.relative(LIB_DIR, f)));
      return;
    }
    state.set(node, 1);
    stack.push(node);
    for (const next of graph.get(node) || []) visit(next);
    stack.pop();
    state.set(node, 2);
  }
  for (const node of graph.keys()) visit(node);
  return cycles;
}

/* The active layout: the section-8 target structure once P4-1 lands, the flat
   layout with its analogous rules before that. */
function activeLayout() {
  const target = ['core', 'http', 'ws', 'features'].some(dir => fs.existsSync(path.join(LIB_DIR, dir)));
  if (!target)
    return {
      name: 'flat lib/ (pre-P4-1)',
      layerOf: rel => FLAT_LAYERS[rel] || null,
      forbidden: FLAT_FORBIDDEN
    };
  return {
    name: 'section 8 target (lib/core, lib/http, lib/ws, lib/features)',
    layerOf: rel => {
      if (rel === 'app.js') return 'app';
      const [top] = rel.split(path.sep);
      if (top === 'core' || top === 'http' || top === 'ws') return top;
      if (top === 'features') return 'feature';
      return null;
    },
    forbidden: TARGET_FORBIDDEN
  };
}

const rel = file => path.relative(LIB_DIR, file);

/* The feature directory of a lib/features/<name>/... module, or null for any
   other lib/ module. */
function featureDir(file) {
  const parts = rel(file).split(path.sep);
  return parts[0] === 'features' && parts.length > 2 ? parts[1] : null;
}

test('lib/ modules map to a layer', () => {
  const layout = activeLayout();
  const unmapped = listLibFiles()
    .map(rel)
    .filter(file => !layout.layerOf(file));
  assert.deepEqual(unmapped, [], `lib/ modules without a layer in the ${layout.name} layout: ${unmapped.join(', ')}`);
});

test('lib/ has no import cycles', () => {
  assert.deepEqual(findCycles(buildGraph()), []);
});

test('layer import rules', () => {
  const layout = activeLayout();
  const graph = buildGraph();
  const layers = new Map();
  for (const file of graph.keys()) {
    const layer = layout.layerOf(rel(file));
    if (layer) layers.set(file, layer);
  }
  const violations = [];
  for (const [from, targets] of graph) {
    for (const to of targets) {
      const fromLayer = layers.get(from),
        toLayer = layers.get(to);
      if (!fromLayer || !toLayer) continue;
      if (layout.forbidden.some(([a, b]) => a === fromLayer && b === toLayer))
        violations.push(`${rel(from)} (${fromLayer}) must not require ${rel(to)} (${toLayer})`);
      // A feature may not require a different feature; modules inside one
      // feature directory may import each other.
      if (fromLayer === 'feature' && toLayer === 'feature') {
        const fromFeature = featureDir(from),
          toFeature = featureDir(to);
        if (fromFeature && toFeature && fromFeature !== toFeature)
          violations.push(`${rel(from)} (feature ${fromFeature}) must not require ${rel(to)} (feature ${toFeature})`);
      }
    }
  }
  assert.deepEqual(violations, [], `layer rules of the ${layout.name} layout violated:\n${violations.join('\n')}`);
});
