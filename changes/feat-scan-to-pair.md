# Connect the big screen by scanning it

- A big screen that is not connected shows a QR code. The host scans it from the "Groot
  scherm" dialog, or with the scoring camera, and confirms. The screen connects within
  seconds. Typing a pairing code still works and is folded away on both sides.
- Seeing the QR code gives no access. The screen keeps a separate claim secret, a
  signed-in host has to confirm, and the resulting session is read-only. Codes live 10
  minutes, work once and are stored as HMACs. Changing the password or signing out
  everywhere cancels approvals that were not claimed yet.
- New table `display_requests`, with upgrade
  `scripts/schema-upgrades/202612262010-display-requests.sql`.
- New routes `POST /api/display/requests`, `/approve` and `/claim`, each with its own
  rate limit.
- New dependency `qrcode-generator` 2.0.4 (MIT, no dependencies of its own). It draws the
  QR code in the browser of the big screen, served from this app at `/vendor/qrcode.js`,
  so no code goes to an outside service. `html5-qrcode` only reads codes.
- Confirmation dialogs have a background again, and their main button is readable.
