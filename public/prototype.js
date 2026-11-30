'use strict';

/* Theme prototype (/prototype.html): demo rendering via scores.js.
   Theme switching itself is shared with the host app and lives in
   /theme.js (loaded in <head>): it applies the saved data-theme, wires every
   button[data-theme] picker and persists the choice. */

(function () {
  var state = {
    players: [
      { name: 'Team Ananas', score: 42, scores: { q1: 14, q2: 14, q3: 14 } },
      { name: 'De Quizanten', score: 36, scores: { q1: 12, q2: 10, q3: 14 } },
      { name: 'Bier & Brein', score: 21, scores: { q1: 7, q2: 8, q3: 6 } },
      { name: 'De Laatste Ronde', score: 12, scores: { q1: 4, q2: 5, q3: 3 } }
    ],
    game: {
      question: 3,
      questions: [
        { id: 'q1', ordinal: 1, label: 'Ronde 1' },
        { id: 'q2', ordinal: 2, label: 'Ronde 2' },
        { id: 'q3', ordinal: 3, label: 'Ronde 3' }
      ]
    }
  };

  var list = document.getElementById('protoScores');
  var table = document.getElementById('protoTable');
  var viewPicker = document.getElementById('viewPicker');

  function renderView(view) {
    renderScores(state, view, list, table);
    var buttons = viewPicker.querySelectorAll('button[data-view]');
    for (var i = 0; i < buttons.length; i++)
      buttons[i].classList.toggle('active', buttons[i].getAttribute('data-view') === view);
  }

  viewPicker.addEventListener('click', function (event) {
    var button = event.target.closest('button[data-view]');
    if (button) renderView(button.getAttribute('data-view'));
  });
  renderView('total');
  renderPodium(state, document.getElementById('protoPodium'));

  var toast = document.getElementById('toast');
  var toastButton = document.getElementById('protoToast');
  var toastTimer = 0;
  toastButton.addEventListener('click', function () {
    toast.textContent = 'Scan gelukt — 10 punten verdeeld over 2 winnaars.';
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toast.classList.remove('show');
    }, 2400);
  });
})();
