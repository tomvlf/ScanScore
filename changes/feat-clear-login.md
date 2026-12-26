# Aanmelden zonder verwarring

- Signing in and creating a room are two separate screens, each with one form
  and one button. Enter always presses that button; before, Enter in "Nieuwe
  ruimte" tried to sign in. The marketing text is gone.
- The last used room name is filled in (stored per device, never the password).
- A new room gets a suggested password of four Dutch words and two digits.
- "Groot scherm openen" on the host's device works without a code. The public
  screen has its own cookie (`scorescan_display`), so it no longer signs the host
  out. Screens paired before this change stay connected.
- `DELETE /api/session?role=host|display` ends only that session; without a role
  it ends both sessions of the browser. A display session or cookie never opens a
  host route.
- "Any" routes accept `?role=display`, which the public screen uses for images, so
  it never looks in the room of a host session in the same browser.
