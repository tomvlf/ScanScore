'use strict';

/* P4-2 lane A: host login and room creation, moved out of public/app.js.
   Classic script loaded by index.html after app.js; top-level names are
   shared with every other page script, so do not redeclare names that live
   in app.js, public/session.js or the other host/*.js files. */

/* Login: explicit choice between creating a room and signing in to one. */
$$('[data-auth-mode]').forEach(button => {
  button.onclick = () => {
    const create = button.dataset.authMode === 'create';
    $$('[data-auth-mode]').forEach(other => {
      const on = other === button;
      other.classList.toggle('on', on);
      other.setAttribute?.('aria-selected', on ? 'true' : 'false');
    });
    $('#create').classList.toggle('primary', create);
    $('#create').classList.toggle('secondary', !create);
    $('#connect').classList.toggle('primary', !create);
    $('#connect').classList.toggle('secondary', create);
    $('#authHelp').innerHTML = create
      ? '<strong>Voor het eerst?</strong> Kies "Nieuwe ruimte": je kiest een naam en wachtwoord en bent meteen aangemeld. Bestaat de naam al? Meld je aan met het wachtwoord van die ruimte.'
      : '<strong>Bestaande ruimte?</strong> Vul de ruimtenaam en het wachtwoord van de ruimte in en klik op <strong>Aanmelden</strong>.';
  };
});

let inviteRequired = false;

function loginMessage(message) {
  $('#loginMessage').classList.remove('hidden');
  $('#loginMessage').textContent = message;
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

$('#loginForm').onsubmit = event => {
  event.preventDefault();
  return connect();
};

$('#toggleSecret').onclick = () => {
  const field = $('#secret');
  const hidden = field.type === 'password';
  field.type = hidden ? 'text' : 'password';
  $('#toggleSecret').setAttribute?.('aria-pressed', hidden ? 'true' : 'false');
  $('#toggleSecret').setAttribute?.('aria-label', hidden ? 'Wachtwoord verbergen' : 'Wachtwoord tonen');
};

$('#create').onclick = async () => {
  if (!$('#loginForm').reportValidity()) return;
  const name = $('#roomName').value.trim();
  const password = $('#secret').value;
  if (password.length < 16 || password.length > 128) {
    const message = 'Gebruik een wachtzin van minstens 16 tekens.';
    $('#secret').setCustomValidity?.(message);
    $('#secret').reportValidity?.();
    loginMessage(message);
    toast(message);
    return;
  }
  $('#secret').setCustomValidity?.('');
  if (inviteRequired && !$('#inviteCode').value) {
    const message = 'Vul de uitnodigingscode in om een nieuwe ruimte te maken.';
    loginMessage(message);
    toast(message);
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
        'Deze ruimtenaam bestaat al. Kies een andere naam of klik op Aanmelden met het bestaande wachtwoord.';
      loginMessage(message);
      toast(message);
      $('#roomName').focus();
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
      toast(message);
      return;
    }
    loginMessage('Ruimte aangemaakt. Je wordt aangemeld.');
    await connect(name, password);
  } catch {
    const message = 'Ruimte kon niet worden aangemaakt. Controleer de velden en je verbinding.';
    loginMessage(message);
    toast(message);
  } finally {
    $('#create').disabled = false;
  }
};
