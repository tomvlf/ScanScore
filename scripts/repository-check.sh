#!/bin/sh
set -eu
npm ci --ignore-scripts
npm run check
npm test
for f in README.md LICENSE SECURITY.md CONTRIBUTING.md CHANGELOG.md Dockerfile compose.yml package-lock.json .gitignore .dockerignore .github/workflows/ci.yml .github/workflows/container.yml test/feature-contract.test.js test/http-structure.test.js test/functional-e2e.js test/runtime-privileges.js; do [ -s "$f" ] || { echo "Missing $f" >&2; exit 1; }; done
# The feature matrix is one JSON file per feature in test/features/.
set -- test/features/*.json
[ -e "$1" ] || { echo 'Missing test/features/*.json' >&2; exit 1; }
# Only tracked files matter: an ignored .env stays local and is fine.
# A tracked .env, dump or file under a secrets/ directory must fail.
if git ls-files | grep -Eq '(^|/)\.env$|(^|/)secrets/|\.dump(\.enc)?$'; then echo 'Repository contains tracked secrets or dumps' >&2; exit 1; fi
printf '%s\n' 'Repository checks passed'
