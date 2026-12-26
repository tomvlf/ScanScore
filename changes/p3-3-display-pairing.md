# P3-3: display pairing codes

- New `display_pairings` table storing only the HMAC of a code, with the
  fresh-install schema in `postgres-init/003-schema.sql` and an idempotent
  upgrade migration `scripts/schema-upgrades/202612260622-display-pairings.sql`.
- New host route `POST /api/display/pairing` issues an 8-character one-time
  code (10 minutes valid, no look-alike characters, `crypto.randomInt`).
- New public route `POST /api/display/pair` exchanges a code exactly once for
  a normal display session (session + socket ticket + cookie, same response
  shape as login). Wrong, used, expired and malformed codes all answer 403
  `{"error":"pair_invalid"}`; the claim is a single `DELETE ... RETURNING`, so
  parallel exchanges yield one success. Guesses are rate-limited per client
  (route bucket `pair`) and globally (handler).
- Password rotation and "log out everywhere" invalidate every open pairing
  code; expired codes are cleaned up by the hourly cleanup.
- The public scoreboard asks for the pairing code instead of the room name and
  password; the host Meer page gets a "Scherm koppelen" button that shows the
  code. User docs (README, handleiding) describe the new flow.
