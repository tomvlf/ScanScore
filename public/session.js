'use strict';
const roomSession = {
  /* 'host' or 'display': set by the script of the page. */
  role: undefined,
  async request(method, body, role) {
    let response;
    try {
      response = await fetch(role ? `/api/session?role=${encodeURIComponent(role)}` : '/api/session', {
        method,
        credentials: 'same-origin',
        headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined
      });
    } catch {
      throw Error('Geen verbinding met de server. Controleer je internetverbinding en probeer opnieuw.');
    }
    if (response.status === 401) return null;
    if (!response.ok) throw Error(await this.failure(response));
    return response.json();
  },
  async failure(response) {
    if (response.status === 429) return 'Te veel aanmeldpogingen. Probeer het later opnieuw.';
    if (response.status >= 500) return 'De server is tijdelijk niet beschikbaar. Wacht even en probeer opnieuw.';
    if (response.status === 403)
      return 'Aanmelding geweigerd door de originbeveiliging. Controleer of je het juiste HTTPS-adres gebruikt.';
    const data = await response.json().catch(() => ({}));
    if (data.error === 'weak_password')
      return 'Ruimtenaam of wachtwoord is onjuist. Een wachtwoord heeft minstens 16 tekens.';
    return 'Aanmelden kon niet worden verwerkt. Probeer opnieuw.';
  },
  authentication(role, socketTicket) {
    const message = { type: 'auth', role };
    if (socketTicket) message.socketTicket = socketTicket;
    return message;
  },
  async login(roomName, secret, role) {
    const session = await this.request('POST', { roomName, secret }, role);
    if (!session) throw Error('Ruimtenaam of wachtwoord is onjuist.');
    return session;
  },
  /* Public scoreboard (P3-3): exchange the one-time pairing code the host
     shows with "Scherm koppelen" for a display session. */
  async pair(code) {
    const response = await fetch('/api/display/pair', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code })
    });
    if (response.status === 403)
      throw Error('De koppelcode is ongeldig, verlopen of al gebruikt. Vraag de quizmaster om een nieuwe code.');
    if (response.status === 429) throw Error('Te veel pogingen. Probeer het later opnieuw.');
    if (!response.ok) throw Error('Koppelen kon niet worden verwerkt. Probeer opnieuw.');
    return response.json();
  },
  /* Pairing by scanning the screen, see public/screen-code.js. */
  post(url, body) {
    return fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
  },
  async screenRequest() {
    const response = await this.post('/api/display/requests', {});
    if (!response.ok) throw Error('screen_request_failed');
    return response.json();
  },
  /* A session once approved, { waiting: true } before that, and null when the
     request no longer exists. */
  async screenClaim(secret) {
    const response = await this.post('/api/display/requests/claim', { secret });
    if (response.status === 403) return null;
    if (!response.ok) throw Error('screen_claim_failed');
    return response.json();
  },
  async approveScreen(code) {
    const response = await this.post('/api/display/requests/approve', { code });
    if (response.ok) return;
    throw Error(
      {
        401: 'Je aanmelding is verlopen. Meld je opnieuw aan.',
        403: 'Deze code is verlopen of al gebruikt. Scan de code die nu op het scherm staat.',
        429: 'Te veel pogingen. Probeer het later opnieuw.'
      }[response.status] || 'Koppelen kon niet worden verwerkt. Probeer opnieuw.'
    );
  },
  /* The big screen on the host's own device: the host session of this browser
     issues a code and the screen uses it at once. Null when no host is signed
     in here. */
  async pairHere() {
    try {
      const response = await fetch('/api/display/pairing', { method: 'POST', credentials: 'same-origin' });
      if (!response.ok) return null;
      return await this.pair((await response.json()).code);
    } catch {
      return null;
    }
  },
  restore(role) {
    return this.request('GET', undefined, role);
  },
  /* Reconnects a page after a dropped connection. The saved session gives a new
     socket ticket, so nobody signs in again. The waits grow per attempt and only
     start over after a connection that lasted, which keeps a flapping
     connection below the server's limit of 8 sockets per minute.
     connect(session) opens the socket; expired() runs when the session ended. */
  reconnector(role, { connect, expired }) {
    const waits = [1000, 2000, 4000, 8000, 15000, 30000];
    let timer,
      waiting = false,
      attempt = 0,
      run = 0,
      liveSince = 0;
    const cancel = () => {
      run++;
      waiting = false;
      clearTimeout(timer);
    };
    const retry = async () => {
      cancel();
      const current = run;
      let session;
      try {
        session = await roomSession.restore(role);
      } catch {
        if (current === run) lost();
        return;
      }
      if (current !== run) return;
      if (session) connect(session);
      else expired();
    };
    const lost = () => {
      cancel();
      if (liveSince && Date.now() - liveSince > 30000) attempt = 0;
      liveSince = 0;
      const wait = waits[Math.min(attempt++, waits.length - 1)];
      waiting = true;
      timer = setTimeout(retry, wait * (1 + Math.random() * 0.3));
    };
    const live = () => {
      liveSince = Date.now();
    };
    /* A phone that wakes up or finds its network again does not have to wait. */
    const wake = () => {
      if (waiting && document.visibilityState !== 'hidden') retry();
    };
    document.addEventListener?.('visibilitychange', wake);
    globalThis.addEventListener?.('online', wake);
    return { lost, live, cancel };
  },
  async rotatePassword(roomName, currentPassword, newPassword) {
    const response = await fetch('/api/session/password', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ roomName, currentPassword, newPassword })
    });
    if (!response.ok)
      throw Error(
        response.status === 401
          ? 'Huidig wachtwoord is onjuist.'
          : response.status === 429
            ? 'Te veel pogingen. Probeer later opnieuw.'
            : 'Wachtwoord kan niet worden gewijzigd.'
      );
  },
  async logoutAll() {
    const response = await fetch('/api/session/all', { method: 'DELETE', credentials: 'same-origin' });
    if (!response.ok) throw Error('Afmelden is niet gelukt. Probeer opnieuw.');
  },
  /* Ends only the session of this page: signing out the host controls leaves a
     big screen in the same browser connected, and the other way round. */
  async logout() {
    await this.request('DELETE', undefined, this.role);
    location.href = '/';
  }
};
document.querySelector('#logout').onclick = () =>
  roomSession.logout().catch(error => {
    const status = document.querySelector('#status');
    status.textContent = error.message;
    status.classList?.remove('hidden');
  });
