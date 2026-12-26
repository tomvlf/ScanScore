'use strict';

/* P4-2 lane A: host login and room creation, moved out of public/app.js.
   Classic script loaded by index.html after app.js; top-level names are
   shared with every other page script, so do not redeclare names that live
   in app.js, public/session.js or the other host/*.js files. */

/* Two screens with one button each: signing in, and creating a room. */
function showAuthView(view) {
  const create = view === 'create';
  $('#loginForm').classList.toggle('hidden', create);
  $('#createForm').classList.toggle('hidden', !create);
  $('#loginMessage').classList.add('hidden');
  if (create && !$('#newSecret').value) newSuggestion();
}

$('#showCreate').onclick = () => {
  showAuthView('create');
  $('#newRoomName').focus();
};

$('#showLogin').onclick = () => {
  const name = $('#newRoomName').value.trim();
  if (name) $('#roomName').value = name;
  showAuthView('login');
  $(name ? '#secret' : '#roomName').focus();
};

/* The last room name used on this device; never the password. */
const ROOM_NAME_KEY = 'scorescan-room';

function rememberRoom(name) {
  try {
    if (name) localStorage.setItem(ROOM_NAME_KEY, name);
  } catch {
    /* storage is blocked: the field simply stays empty next time */
  }
}

try {
  const name = localStorage.getItem(ROOM_NAME_KEY);
  if (name) $('#roomName').value = name;
} catch {
  /* storage is blocked */
}

/* The suggested password of a new room. A password the host typed stays. */
let suggestion = '';

function newSuggestion() {
  suggestion = suggestPassphrase($('#newRoomName').value);
  $('#newSecret').value = suggestion;
}

$('#suggestSecret').onclick = newSuggestion;

$('#newRoomName').onchange = () => {
  const untouched = $('#newSecret').value === suggestion;
  if (untouched && containsRoomName(suggestion, $('#newRoomName').value)) newSuggestion();
};

$('#copySecret').onclick = async () => {
  try {
    await navigator.clipboard.writeText($('#newSecret').value);
    toast('Wachtwoord gekopieerd.');
  } catch {
    $('#newSecret').select?.();
    toast('Kopiëren lukt niet in deze browser. Het wachtwoord is geselecteerd.');
  }
};

let inviteRequired = false;

function loginMessage(message) {
  $('#loginMessage').classList.remove('hidden');
  $('#loginMessage').textContent = message;
  $('#loginMessage').scrollIntoView?.({ block: 'nearest' });
}

/* The host form only shows the invite field when the server requires a code.
   Without this signal the form keeps working without an invite field. */
async function loadInviteRequirement() {
  try {
    const response = await fetch('/api/rooms/invite');
    const data = await response.json();
    inviteRequired = Boolean(data && data.required);
    $('#inviteField').classList.toggle('hidden', !inviteRequired);
  } catch {
    /* keep the field hidden */
  }
}
loadInviteRequirement();

$('#loginForm').onsubmit = async event => {
  event.preventDefault();
  $('#connect').disabled = true;
  try {
    await connect();
  } finally {
    $('#connect').disabled = false;
  }
};

$('#toggleSecret').onclick = () => {
  const field = $('#secret');
  const hidden = field.type === 'password';
  field.type = hidden ? 'text' : 'password';
  $('#toggleSecret').setAttribute?.('aria-pressed', hidden ? 'true' : 'false');
  $('#toggleSecret').setAttribute?.('aria-label', hidden ? 'Wachtwoord verbergen' : 'Wachtwoord tonen');
};

$('#createForm').onsubmit = async event => {
  event.preventDefault();
  if (!$('#createForm').reportValidity()) return;
  const name = $('#newRoomName').value.trim();
  const password = $('#newSecret').value;
  if (password.length < 16 || password.length > 128) {
    const message = 'Gebruik een wachtzin van minstens 16 tekens.';
    loginMessage(message);
    $('#newSecret').focus();
    return;
  }
  if (inviteRequired && !$('#inviteCode').value) {
    const message = 'Vul de uitnodigingscode in om een nieuwe ruimte te maken.';
    loginMessage(message);
    $('#inviteCode').focus();
    return;
  }
  $('#create').disabled = true;
  try {
    const body = { roomName: name, hostSecret: password };
    if (inviteRequired) body.inviteCode = $('#inviteCode').value;
    const response = await fetch('/api/rooms', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (response.status === 409) {
      const message =
        'Deze ruimtenaam bestaat al. Kies een andere naam, of ga naar Aanmelden en gebruik het bestaande wachtwoord.';
      loginMessage(message);
      $('#newRoomName').focus();
      return;
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const message =
        data.error === 'invite_required'
          ? 'De uitnodigingscode is onjuist of ontbreekt. Vraag de code aan de beheerder van deze server.'
          : response.status === 429
            ? 'Te veel ruimtecreatiepogingen. Wacht 15 seconden of meld je aan als de ruimte al bestaat.'
            : response.status === 503
              ? 'De server of database is nog niet gereed. Probeer over enkele ogenblikken opnieuw.'
              : response.status === 403
                ? 'Aanmelding geweigerd door de originbeveiliging. Controleer of je het juiste HTTPS-adres gebruikt.'
                : data.error === 'invalid_input'
                  ? 'Vul een ruimtenaam van maximaal 80 tekens en een wachtwoord of wachtzin van minstens 16 tekens in.'
                  : data.error === 'weak_password'
                    ? 'Kies een onvoorspelbare wachtzin: geen cijferreeksen, herhaling of de ruimtenaam. Gebruik minstens 16 tekens met letters en cijfers of symbolen.'
                    : 'Ruimte kon niet worden aangemaakt. Probeer het later opnieuw.';
      loginMessage(message);
      return;
    }
    // From here on this is a normal sign-in: when it fails, the host can retry
    // on the sign-in screen with everything filled in.
    $('#roomName').value = name;
    $('#secret').value = password;
    $('#newSecret').value = '';
    showAuthView('login');
    loginMessage('Ruimte aangemaakt. Je wordt aangemeld.');
    await connect(name, password);
  } catch {
    const message = 'Ruimte kon niet worden aangemaakt. Controleer de velden en je verbinding.';
    loginMessage(message);
  } finally {
    $('#create').disabled = false;
  }
};
