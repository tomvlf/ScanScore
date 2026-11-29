# ScanScore Security Remediation Plan

- Upgrade session: `c9f35cbb-a67b-43d8-aff6-1ba88d95c71c`
- Created: 2026-11-20 23:07
- Package manager: npm
- Project language: JavaScript (Node.js); this package workflow supports JavaScript-only projects through advisory compile checks.
- Scope: the explicitly requested security remediation.

## Dependency group

1. `ws`: `8.18.3` -> latest patched `8.x` (currently `8.23.0`)

`ws` is the only package in its detected group and has no peer upgrades.

## Execution order

1. Create the dedicated upgrade branch.
2. Capture install, compile, unit-test, and runtime baselines.
3. Upgrade only `ws`.
4. Harden forwarded-header trust and rate-limit identity.
5. Limit room-creation abuse without changing valid product behavior.
6. Run post-upgrade compile, runtime, unit, and dependency-audit validation.
7. Commit and summarize the completed remediation.

## Non-goals

- No unrelated npm package upgrades.
- No database or scoring behavior redesign.
- No production deployment.

Progress: [progress.md](./progress.md)
