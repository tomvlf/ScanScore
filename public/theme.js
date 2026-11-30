'use strict';

/* Shared color themes for the host UI (index.html) and the theme prototype.
   This file loads synchronously in <head> (CSP script-src 'self' allows no
   inline scripts), so the saved theme is set on <html data-theme="…"> before
   first paint and there is no flash of the wrong theme. The theme token
   overrides themselves live in app.css as html[data-theme='…'] blocks.
   The public display (scoreboard.html) does not load this file: it keeps its
   fixed "stage" look built on the --stage tokens. */

(function () {
  const THEMES = [
    { id: 'poster', color: '#c2402a' },
    { id: 'inkt', color: '#e0603f' },
    { id: 'stage', color: '#e89b2e' },
    { id: 'krijt', color: '#f2d16b' },
    { id: 'neon', color: '#8f7bff' }
  ];
  const AUTO = 'auto';
  const STORAGE_KEY = 'scorescan-theme';
  const root = document.documentElement;
  let current = AUTO;

  function isTheme(name) {
    return name === AUTO || THEMES.some(theme => theme.id === name);
  }

  function readSaved() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      return isTheme(saved) ? saved : AUTO;
    } catch (error) {
      return AUTO;
    }
  }

  function systemColor() {
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? '#e0603f' : '#c2402a';
  }

  function themeColor(name) {
    const theme = THEMES.find(entry => entry.id === name);
    return theme ? theme.color : systemColor();
  }

  function setMetaColor(color) {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', color);
  }

  function syncPickers(name) {
    for (const button of document.querySelectorAll('button[data-theme]'))
      button.classList.toggle('active', button.getAttribute('data-theme') === name);
  }

  function applyTheme(name, persist = true) {
    if (!isTheme(name)) name = AUTO;
    current = name;
    if (name === AUTO) root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', name);
    if (persist) {
      try {
        localStorage.setItem(STORAGE_KEY, name);
      } catch (error) {
        /* storage unavailable: keep the in-page choice only */
      }
    }
    setMetaColor(themeColor(name));
    syncPickers(name);
    return name;
  }

  /* Initial apply: no persist, the stored value is already on disk. */
  applyTheme(readSaved(), false);

  /* One delegated listener serves every theme picker on the page. */
  document.addEventListener('click', event => {
    const button = event.target && event.target.closest ? event.target.closest('button[data-theme]') : null;
    if (button) applyTheme(button.getAttribute('data-theme'));
  });

  /* The pickers are parsed after this head script runs; sync their state once
     the DOM is ready. */
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => syncPickers(current));

  /* In 'auto' the meta theme-color follows the OS color scheme. */
  if (window.matchMedia) {
    const dark = window.matchMedia('(prefers-color-scheme: dark)');
    if (dark.addEventListener)
      dark.addEventListener('change', () => {
        if (current === AUTO) setMetaColor(systemColor());
      });
  }

  window.scoreTheme = {
    themes: THEMES.map(theme => theme.id),
    auto: AUTO,
    storageKey: STORAGE_KEY,
    apply: applyTheme,
    current: () => current
  };
})();
