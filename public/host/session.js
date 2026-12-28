'use strict';

/* P4-2 lane A: host session socket, password rotation, logout-all and session
   restore, moved out of public/app.js. Classic script loaded by index.html
   after host/login.js; top-level names are shared with every other page
   script, so do not redeclare names that live in app.js or the other
   host/*.js files. */

/* ---------- Session / socket ---------- */

roomSession.role = 'host';

const hostReconnect = roomSession.reconnector('host', {
  connect: session => connect(undefined, undefined, session),
  expired: () => showLogin('Aanmelding verlopen', 'Je aanmelding is verlopen. Meld je opnieuw aan.')
});

function showLogin(label, message) {
  state = null;
  bigScreens = null;
  status(label);
  $('#status').classList.add('hidden');
  $('#login').classList.remove('hidden');
  $('#app').classList.add('hidden');
  $('#mobileNav').classList.add('hidden');
  $('#openRoomMenu').classList.add('hidden');
  $$('dialog').forEach(dialog => dialog.close?.());
  if (scanner || pairScanner || screenScanner)
    cameraAction(stopCameras).catch(error => feedback('error', 'Camera kon niet stoppen', cameraError(error)));
  showAuthView('login');
  loginMessage(message);
}

async function connect(name = $('#roomName').value.trim(), password = $('#secret').value, resume = false) {
  try {
    let socketTicket;
    if (!resume) {
      hostReconnect.cancel();
      const session = await roomSession.login(name, password, 'host');
      hostReconnect.cancel();
      socketTicket = session.socketTicket;
      $('#secret').value = '';
    } else if (typeof resume === 'object') socketTicket = resume.socketTicket;
    status('Verbinden…');
    ws?.close();
    const socket = (ws = new WebSocket(wsUrl()));

    socket.onopen = () => socket.send(JSON.stringify(roomSession.authentication('host', socketTicket)));

    socket.onmessage = event => {
      if (ws !== socket) return;
      const message = JSON.parse(event.data);
      if (message.type === 'auth.ok') {
        state = message.state;
        hostReconnect.live();
        $('#secret').value = '';
        $('#login').classList.add('hidden');
        $('#app').classList.remove('hidden');
        $('#mobileNav').classList.remove('hidden');
        $('#openRoomMenu').classList.remove('hidden');
        $('#status').classList.remove('hidden');
        status('Live', true);
        rememberRoom(state.title);
        render();
        offerScreen();
        feedback(
          'ready',
          canScore() ? 'Klaar om winnaars te scannen' : 'Start eerst een spel',
          canScore()
            ? scanner
              ? 'Scan een persoonlijke QR-code.'
              : 'Start de camera en scan een persoonlijke QR-code.'
            : 'Spelers kun je op elk moment toevoegen.'
        );
      } else if (message.type === 'state') {
        if (message.state.revision < state.revision) return;
        state = message.state;
        render();
      } else if (message.type === 'screens') {
        screensChanged(message.connected);
      } else if (message.type === 'scan.result') {
        if (message.ok) {
          const reverse = message.mode === 'reverse';
          const recipients = message.recipientCount ?? message.winnerCount;
          feedback(
            'success',
            reverse ? `${message.name} is uitgesloten` : message.name,
            reverse
              ? `${recipients} ${recipients === 1 ? 'ontvanger' : 'ontvangers'} · ${formatPoints(message.points)} punten${recipients === 1 ? '' : ' elk'}.`
              : `${formatPoints(message.points)} punten elk · ${message.winnerCount} ${message.winnerCount === 1 ? 'winnaar' : 'winnaars'}.`
          );
          navigator.vibrate?.([55, 35, 80]);
          confetti();
        } else {
          feedback(
            'error',
            'Niet toegevoegd',
            {
              duplicate: 'Deze speler is al winnaar van deze vraag.',
              duplicate_exclusion: 'Deze speler is al uitgesloten van deze vraag.',
              unknown: 'Deze QR-code is nog niet gekoppeld aan een speler.'
            }[message.code] || 'De scan kon niet verwerkt worden.'
          );
          navigator.vibrate?.(180);
        }
      } else if (message.type === 'error') {
        const text =
          {
            input: 'Controleer je invoer.',
            duplicate_qr: 'Deze QR-code is al gekoppeld aan een speler.',
            game_running: 'Er loopt al een spel in deze ruimte.',
            no_active_game: 'Dit spel loopt niet meer. Open het lopende spel of start een nieuw spel.',
            stale_question: 'De vraag is gewijzigd. Controleer de huidige vraag en scan opnieuw.',
            question_limit: 'Het maximum van 10.000 vragen is bereikt.',
            duplicate_request: 'Deze scan is al verwerkt.',
            question: 'Die vraag hoort niet bij dit spel.',
            quiz: 'Deze quiz bestaat niet meer.',
            quiz_empty: 'Deze quiz heeft nog geen vragen.',
            quiz_finished: 'Dit was de laatste vraag. Rond de quiz af.',
            duplicate_quiz: 'Er bestaat al een quiz met deze titel.',
            invalid_image: 'De afbeelding kon niet worden gebruikt. Upload ze opnieuw.',
            mode: 'Kies een geldige weergave voor het grote scherm.',
            scan_mode_locked: 'De scanmodus van deze vraag is al vastgelegd.',
            no_recipients: 'Er is geen andere actieve speler om punten te geven.',
            request_failed: 'De actie kon niet worden verwerkt. Probeer opnieuw.',
            nothing: 'Er is geen scan om ongedaan te maken.'
          }[message.reason] || 'Actie geweigerd. Vernieuw de pagina en probeer opnieuw.';
        toast(text);
        feedback('error', 'Actie niet uitgevoerd', text);
        $('#pairStatus').textContent = text;
      }
    };

    socket.onclose = event => {
      if (ws !== socket) return;
      if (event.code === 4401)
        return showLogin('Aanmelding verlopen', 'Je aanmelding is verlopen. Meld je opnieuw aan.');
      if (event.code === 4403)
        return showLogin('Aanmelding mislukt', 'Je aanmelding kon niet worden bevestigd. Probeer opnieuw.');
      // Any other close is a dropped connection: the session is still valid, so
      // keep the game (and the camera) on screen and reconnect.
      status('Opnieuw verbinden…');
      if (state) toast('Verbinding verbroken. Er wordt automatisch opnieuw verbonden.');
      else loginMessage('Geen verbinding met de server. Er wordt automatisch opnieuw geprobeerd.');
      hostReconnect.lost();
    };
  } catch (error) {
    status('Niet aangemeld');
    loginMessage(error.message);
  }
}

/* ---------- Password rotation and logout ---------- */

$('#passwordForm').onsubmit = async event => {
  event.preventDefault();
  const current = $('#currentPassword').value;
  const next = $('#newPassword').value;
  $('#passwordMessage').classList.add('hidden');
  try {
    if (!event.target.reportValidity()) return;
    await roomSession.rotatePassword($('#roomName').value.trim(), current, next);
    $('#currentPassword').value = '';
    $('#newPassword').value = '';
    $('#passwordMessage').textContent = 'Wachtwoord gewijzigd. Alle andere toestellen zijn afgemeld.';
    $('#passwordMessage').classList.remove('hidden');
    location.reload();
  } catch (error) {
    $('#passwordMessage').textContent = error.message;
    $('#passwordMessage').classList.remove('hidden');
  }
};

$('#logoutAll').onclick = async () => {
  if (
    !(await ask(
      'Overal afmelden?',
      'Elk toestel in deze ruimte wordt meteen afgemeld, ook dit toestel en het grote scherm.',
      'Afmelden'
    ))
  )
    return;
  try {
    await roomSession.logoutAll();
    location.href = '/';
  } catch (error) {
    toast(error.message);
  }
};

/* ---------- Boot: restore a saved session ---------- */

roomSession
  .restore('host')
  .then(session => {
    if (session) {
      $('#roomName').value = session.roomName;
      return connect(undefined, undefined, session);
    }
  })
  .catch(error => {
    loginMessage('Je aanmelding wordt automatisch opnieuw geprobeerd. ' + error.message);
    hostReconnect.lost();
  });
