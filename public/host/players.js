'use strict';

/* P4-2 lane C: player registration, search and the add-player dialog, moved
   out of public/app.js. Classic script loaded by index.html after host/game.js;
   top-level names are shared with every other page script, so do not redeclare
   names that live in app.js, public/scores.js or the other host/*.js files.
   Calls into other lanes (send, ask, cameraAction, stopCameras, ...) resolve at
   runtime, after every script has loaded. */

/* ---------- Player list ---------- */

function renderPlayers(query = '') {
  const players = (state?.players || []).filter(player => !player.deleted);
  const count = `${players.length} ${players.length === 1 ? 'speler' : 'spelers'}`;
  $('#playerCount').textContent = count;
  $('#startPlayers').textContent = players.length
    ? `${count} klaar`
    : 'Nog geen spelers. Toevoegen kan ook tijdens het spel.';
  $('#startPlayersRow').classList.toggle('ready', players.length > 0);
  const needle = String(query || '')
    .trim()
    .toLowerCase();
  const visible = needle ? players.filter(player => player.name.toLowerCase().includes(needle)) : players;
  $('#playerCards').innerHTML = visible.length
    ? visible
        .map(
          player => `<article class="playercard">
        <span class="avatar ${scoreAvatarClass(player.name)}" aria-hidden="true">${scoreEscape(scoreInitials(player.name))}</span>
        <div class="playercard-copy"><h3>${scoreEscape(player.name)}</h3><p>${player.kind === 'team' ? 'Ploeg' : 'Persoon'}</p></div>
        <span class="scoreline"><b>${formatPoints(player.score)}</b><small>pt</small></span>
        <button class="remove-player" type="button" data-remove-player="${player.id}" aria-label="${scoreEscape(player.name)} verwijderen" title="Speler verwijderen">${icon('trash')}</button>
      </article>`
        )
        .join('')
    : players.length
      ? `<div class="empty-state"><span class="icon-tile">${icon('search')}</span><strong>Geen spelers gevonden</strong><small>Pas je zoekopdracht aan.</small></div>`
      : `<div class="empty-state"><span class="icon-tile">${icon('users')}</span><strong>Nog geen spelers</strong><small>Voeg een persoon of ploeg toe en koppel meteen de QR-kaart.</small></div>`;
}

/* ---------- Add-player dialog and player list wiring ---------- */

/* Add-player dialog: explicit camera handoff, closed via the X button. */
$('#openPlayerDialog').onclick = () => {
  $('#playerDialog').showModal?.();
  $('#playerName').focus?.();
};
$('#startAddPlayer').onclick = () => $('#openPlayerDialog').onclick();
$('#closePlayerDialog').onclick = () => $('#playerDialog').close?.();
$('#playerDialog').addEventListener?.('close', () => {
  if (pairScanner) cameraAction(stopCameras).catch(() => {});
});
$('#playerSearch').oninput = () => renderPlayers($('#playerSearch').value || '');

$('#playerCards').onclick = async event => {
  const button = event.target.closest('[data-remove-player]');
  if (!button) return;
  const player = state?.players.find(candidate => candidate.id === button.dataset.removePlayer);
  const name = player?.name || 'Deze speler';
  if (
    await ask(
      'Speler verwijderen?',
      `${name} verdwijnt uit de lijst. Behaalde punten blijven bewaard en de QR-kaart kun je opnieuw gebruiken.`,
      'Verwijderen'
    )
  ) {
    send({ type: 'player.remove', playerId: button.dataset.removePlayer });
  }
};
