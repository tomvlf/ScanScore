# Fix: CI integration/browser jobs could never pass (internal network port publishing)

- The `integration` and `browser` CI jobs added in P0-3/P2-2 failed on every
  push: the app container was healthy, but `curl http://127.0.0.1:8088/readyz`
  from the runner got connection refused. Docker silently does not wire
  published ports for a container attached ONLY to an `internal: true`
  network (moby/moby#44986, #36174, #53960); the `app` service was attached
  only to the internal `backend` network.
- `compose.yml` now attaches the `app` service to a second, non-internal
  `edge` network, so the published port is actually exposed on the host. The
  `db` and `schema-upgrade` services stay exclusively on the internal
  `backend` network — the "backend must be internal" invariant enforced by
  `scripts/validate-compose-env.py` and `test/feature-contract.test.js` is
  unchanged, and the database still publishes no ports.
- Verified locally: full stack up, `GET /readyz` returns 200 on the published
  host port, `docker compose ps` shows the app as the only service with a
  host binding; `npm run format && npm run check && npm test` (201 tests) and
  `scripts/preflight.sh` all pass.
