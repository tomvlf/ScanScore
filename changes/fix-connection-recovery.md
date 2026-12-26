# Verbinding herstelt zichzelf tijdens het spel

- The server pings every WebSocket each 25 seconds, so a reverse proxy with an
  idle timeout no longer drops the host or the scoreboard between questions.
- Both pages reconnect on their own with the saved session after a dropped
  connection. The game, the last scores and the scoring camera stay on screen;
  only an ended session returns to the sign-in form.
- A database connection that drops while a request uses it no longer ends the
  server process.
- An unreachable database now answers `503 temporarily_unavailable` instead of
  `400`, and an action during an outage reports an error without closing the
  socket. The sign-in form says what is wrong instead of one generic message.
- A socket that does not authenticate within 5 seconds closes with `4408`
  instead of `4401`, so a slow server is not shown as an expired session.
