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
  if (arrived && $('#screenDialog').open) {
    $('#screenDialog').close();
    toast('Het grote scherm is verbonden.');
  }
}

function openScreens() {
  for (const id of ['gameMenu', 'roomMenu']) $('#' + id).close?.();
  // A code works once, so an old one must not wait here.
  $('#pairCodeBox').classList.add('hidden');
  $('#pairScreenHint').classList.add('hidden');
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
