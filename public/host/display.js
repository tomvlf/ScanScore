'use strict';

/* P4-2 lane D: host-side public display controls, moved out of public/app.js.
   Classic script loaded by index.html after host/camera.js; top-level names
   are shared with every other page script, so do not redeclare names that live
   in app.js, public/scores.js or the other host/*.js files. The mode/language
   button state itself is rendered by render() in app.js. Calls into other
   lanes (send, toast, displayUrl, ...) resolve at runtime, after every script
   has loaded. */

/* Big screen mode switch: the standings or the question. */
$$('[data-display-mode]').forEach(button => {
  button.onclick = () => {
    if (!state || state.displayMode === button.dataset.displayMode) return;
    send({ type: 'display.mode', mode: button.dataset.displayMode });
  };
});

/* Big screen language switch: primary, secondary or both. */
$$('[data-display-language]').forEach(button => {
  button.onclick = () => {
    if (!state || state.displayLanguage === button.dataset.displayLanguage) return;
    send({ type: 'display.language', language: button.dataset.displayLanguage });
  };
});

/* ---------- Connecting a big screen ---------- */

function screenState() {
  if (bigScreens === null) return '';
  if (!bigScreens) return 'Nog niet verbonden';
  return bigScreens === 1 ? 'Verbonden' : `${bigScreens} schermen verbonden`;
}

function renderScreens() {
  const connected = bigScreens > 0;
  $$('[data-screen-state]').forEach(element => (element.textContent = screenState()));
  $('#startScreenRow').classList.toggle('ready', connected);
  $('#startScreen').textContent = connected ? 'Nog een' : 'Verbinden';
}

/* The server tells how many big screens are connected. When one arrives while
   its dialog is open, the job is done: close it. */
function screensChanged(connected) {
  const arrived = bigScreens !== null && connected > bigScreens;
  bigScreens = connected;
  render();
  if (!arrived || !(screenExpected || $('#screenDialog').open)) return;
  screenExpected = false;
  if ($('#screenDialog').open) $('#screenDialog').close();
  toast('Het grote scherm is verbonden.');
}

/* A big screen that wants to be paired shows a link to this app with its code
   after the #. The host scans it here, or with the camera app of the phone. */
let screenExpected = false,
  linkedScreen = null;

function screenCodeIn(text) {
  return /\/#koppel=([A-HJKMNP-Z2-9]{8})$/.exec(String(text))?.[1] || null;
}

/* Never without asking: a link or a photo of a code could come from anyone. */
async function approveScreen(code) {
  if ($('#confirmDialog').open) return;
  const sure = await ask(
    'Dit scherm koppelen?',
    `Staat de code ${code.slice(0, 4)} ${code.slice(4)} op je grote scherm? Dan toont het de vragen en de stand van “${state?.title || 'deze ruimte'}”.`,
    'Koppelen',
    true
  );
  if (!sure) return;
  try {
    await roomSession.approveScreen(code);
    screenExpected = true;
    toast('Gelukt. Het scherm wordt verbonden…');
  } catch (error) {
    toast(error.message);
  }
}

/* The link was opened in this browser: ask as soon as a host is signed in. */
function takeScreenLink() {
  const code = screenCodeIn('/' + ((typeof location !== 'undefined' && location.hash) || ''));
  if (!code) return;
  history.replaceState(null, '', location.pathname);
  linkedScreen = code;
  if (state) offerScreen();
  else loginMessage('Meld je aan om het grote scherm te koppelen.');
}

function offerScreen() {
  const code = linkedScreen;
  linkedScreen = null;
  if (code) return approveScreen(code);
}

function openScreens() {
  for (const id of ['gameMenu', 'roomMenu']) $('#' + id).close?.();
  // A code works once, so an old one must not wait here.
  $('#pairCodeBox').classList.add('hidden');
  $('#pairScreenHint').classList.add('hidden');
  $('#typeScreenCode').open = false;
  $('#scanScreenStatus').classList.add('hidden');
  $('#screenDialog').showModal?.();
}
$$('[data-open-screens]').forEach(button => (button.onclick = openScreens));

/* Copy the address of the big screen. */
$('#copyDisplay').onclick = () => {
  const url = displayUrl();
  if (navigator.clipboard?.writeText) {
    navigator.clipboard
      .writeText(url)
      .then(() => toast('Adres gekopieerd.'))
      .catch(() => toast(url));
  } else {
    toast(url);
  }
};

/* P3-3: pair a big screen with a one-time code instead of the
   room password. The code expires after 10 minutes and works once; a password
   rotation or "log out everywhere" invalidates open codes. */
$('#pairScreen').onclick = async () => {
  const box = $('#pairCodeBox'),
    hint = $('#pairScreenHint');
  try {
    const response = await fetch('/api/display/pairing', { method: 'POST', credentials: 'same-origin' });
    if (response.status === 401) throw Error('Meld je opnieuw aan bij de bediening.');
    if (!response.ok) throw Error('Koppelen mislukt. Probeer opnieuw.');
    const { code, expiresIn } = await response.json();
    $('#pairCodeValue').textContent = code;
    box.classList.remove('hidden');
    hint.textContent = `De code is ${Math.round(expiresIn / 60)} minuten geldig en werkt één keer. Vul hem in op het andere toestel.`;
    hint.classList.remove('hidden');
  } catch (error) {
    toast(error.message);
  }
};
