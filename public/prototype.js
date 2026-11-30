'use strict';

/* Theme prototype (/prototype.html): theme picker + demo rendering via scores.js. */

(function () {
  var THEMES = ['poster', 'inkt', 'stage', 'krijt', 'neon'];
  var STORAGE_KEY = 'scorescan-prototype-theme';
  var root = document.documentElement;
  var picker = document.getElementById('themePicker');

  function applyTheme(name) {
    if (THEMES.indexOf(name) === -1) name = 'poster';
    root.setAttribute('data-theme', name);
    var buttons = picker.querySelectorAll('button[data-theme]');
    for (var i = 0; i < buttons.length; i++)
      buttons[i].classList.toggle('active', buttons[i].getAttribute('data-theme') === name);
    try {
      localStorage.setItem(STORAGE_KEY, name);
    } catch (error) {
      /* storage unavailable: keep the in-page choice only */
    }
  }

  picker.addEventListener('click', function (event) {
    var button = event.target.closest('button[data-theme]');
    if (button) applyTheme(button.getAttribute('data-theme'));
  });

  var saved = '';
  try {
    saved = localStorage.getItem(STORAGE_KEY) || '';
  } catch (error) {
    saved = '';
  }
  applyTheme(saved);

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
