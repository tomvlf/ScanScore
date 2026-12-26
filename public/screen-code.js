'use strict';

/* The big screen while it is not paired: it shows a QR code that the host scans.
   The server gives the screen a code (in the QR code) and a secret (kept here).
   The screen asks every few seconds whether a host approved the code; the
   secret then buys its session. A code is renewed before it expires.
   Classic script loaded by scoreboard.html before scoreboard.js, which calls
   startScreenCode() and stopScreenCode(). */

const SCREEN_POLL_MS = 3000;
const SCREEN_RETRY_MS = 15000;

let screenCodeRun = 0,
  screenCodeTimer;

function stopScreenCode() {
  screenCodeRun++;
  clearTimeout(screenCodeTimer);
}

async function startScreenCode() {
  stopScreenCode();
  const run = screenCodeRun;
  const later = (action, ms) => {
    screenCodeTimer = setTimeout(() => {
      if (run === screenCodeRun) action();
    }, ms);
  };

  let request;
  try {
    request = await roomSession.screenRequest();
  } catch {
    // Typing a code still works; try again for a QR code in a moment.
    if (run !== screenCodeRun) return;
    showScreenCode(null);
    return later(startScreenCode, SCREEN_RETRY_MS);
  }
  if (run !== screenCodeRun) return;
  showScreenCode(request.code);
  const renewAt = Date.now() + (request.expiresIn - 30) * 1000;

  const poll = async () => {
    let answer;
    try {
      answer = await roomSession.screenClaim(request.secret);
    } catch {
      return later(poll, SCREEN_POLL_MS); // the network or the server hiccuped
    }
    if (run !== screenCodeRun) return;
    if (answer?.socketTicket) return connect(answer);
    if (!answer || Date.now() > renewAt) return startScreenCode();
    later(poll, SCREEN_POLL_MS);
  };
  later(poll, SCREEN_POLL_MS);
}

/* The QR code is a link, so the camera app of a phone can open it as well. */
function showScreenCode(code) {
  const usable = !!code && typeof qrcode === 'function';
  $('#screenCode').classList.toggle('hidden', !usable);
  if (!usable) $('#typeCode').open = true;
  $('#screenQr').innerHTML = usable ? qrSvg(`${location.origin}/#koppel=${code}`) : '';
  $('#screenCodeText').textContent = usable ? `${code.slice(0, 4)} ${code.slice(4)}` : '';
}

/* Dark on white with a margin of four modules, as scanners expect. */
function qrSvg(text) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const count = qr.getModuleCount(),
    size = count + 8;
  let path = '';
  for (let row = 0; row < count; row++)
    for (let column = 0; column < count; column++)
      if (qr.isDark(row, column)) path += `M${column + 4} ${row + 4}h1v1h-1z`;
  return `<svg viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><path fill="#fff" d="M0 0h${size}v${size}h-${size}z"/><path fill="#000" d="${path}"/></svg>`;
}
