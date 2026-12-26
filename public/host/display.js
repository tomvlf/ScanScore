'use strict';

/* P4-2 lane D: host-side public display controls, moved out of public/app.js.
   Classic script loaded by index.html after host/camera.js; top-level names
   are shared with every other page script, so do not redeclare names that live
   in app.js, public/scores.js or the other host/*.js files. The mode/language
   button state itself is rendered by render() in app.js. Calls into other
   lanes (send, toast, displayUrl, ...) resolve at runtime, after every script
   has loaded. */

/* Public screen mode switch: klassement or vraag + beeld. */
$$('[data-display-mode]').forEach(button => {
  button.onclick = () => {
    if (!state || state.displayMode === button.dataset.displayMode) return;
    send({ type: 'display.mode', mode: button.dataset.displayMode });
  };
});

/* Public screen language switch: primary, secondary or both. */
$$('[data-display-language]').forEach(button => {
  button.onclick = () => {
    if (!state || state.displayLanguage === button.dataset.displayLanguage) return;
    send({ type: 'display.language', language: button.dataset.displayLanguage });
  };
});

/* Meer page: copy the link to the public scoreboard. */
$('#copyDisplay').onclick = () => {
  const url = displayUrl();
  if (navigator.clipboard?.writeText) {
    navigator.clipboard
      .writeText(url)
      .then(() => toast('Link naar het scorebord gekopieerd.'))
      .catch(() => toast(url));
  } else {
    toast(url);
  }
};

/* Meer page (P3-3): pair a public screen with a one-time code instead of the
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
    hint.textContent = `De code is ${Math.round(expiresIn / 60)} minuten geldig en werkt één keer. Voer hem in op het scorescherm.`;
    hint.classList.remove('hidden');
  } catch (error) {
    toast(error.message);
  }
};
