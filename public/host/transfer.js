'use strict';

/* P4-2 lane B: quiz export and import (backup files), moved out of
   public/app.js. Classic script loaded by index.html after host/quizzes.js;
   top-level names are shared with every other page script, so do not
   redeclare names that live in app.js or the other host/*.js files. */

/* ---------- Export and import ---------- */

const MAX_IMPORT_FILE_BYTES = 32 * 1024 * 1024;

function downloadText(filename, text, type = 'application/json') {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function dispositionFilename(response, fallback) {
  return (/filename="([^"]+)"/.exec(response.headers.get('content-disposition') || '') || [])[1] || fallback;
}

async function exportQuizzes() {
  try {
    const response = await fetch('/api/quizzes/export');
    if (!response.ok)
      throw Error(response.status === 401 ? 'Je aanmelding is verlopen. Meld je opnieuw aan.' : 'Exporteren mislukt.');
    downloadText(dispositionFilename(response, 'scanscore-quizzen.json'), await response.text());
    toast('Quizzen geëxporteerd.');
  } catch (error) {
    toast(error.message);
  }
}

async function exportQuiz(id) {
  const quiz = (state?.quizzes || []).find(entry => entry.id === id);
  if (!quiz) {
    toast('Deze quiz is niet meer beschikbaar.');
    return;
  }
  try {
    const response = await fetch(`/api/quizzes/${encodeURIComponent(id)}/export`);
    if (!response.ok)
      throw Error(
        response.status === 404
          ? 'Deze quiz is niet meer beschikbaar.'
          : response.status === 401
            ? 'Je aanmelding is verlopen. Meld je opnieuw aan.'
            : 'Exporteren mislukt.'
      );
    const slug =
      quiz.title
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40) || 'quiz';
    downloadText(`scanscore-quiz-${slug}.json`, await response.text());
    toast('Quiz geëxporteerd.');
  } catch (error) {
    toast(error.message);
  }
}

async function importQuizzesFile(file) {
  if (!file) return;
  if (file.size > MAX_IMPORT_FILE_BYTES) {
    toast('Het back-upbestand is groter dan 32 MB.');
    return;
  }
  if (
    !(await ask(
      'Quizzen importeren?',
      `Bestand “${file.name}”. Bestaande quizzen blijven ongewijzigd; een dubbele titel krijgt “ (kopie)” erachter.`,
      'Importeren'
    ))
  )
    return;
  try {
    const response = await fetch('/api/quizzes/import', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: await file.text()
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const message =
        data.error === 'quota_exceeded'
          ? 'De opslaglimiet van deze ruimte is bereikt. De import is niet uitgevoerd.'
          : response.status === 413
            ? 'Het back-upbestand is te groot (max. 32 MB).'
            : data.error === 'invalid_export'
              ? 'Dit bestand is geen geldige quizback-up.'
              : response.status === 401
                ? 'Je aanmelding is verlopen. Meld je opnieuw aan.'
                : response.status === 429
                  ? 'Te veel importpogingen. Probeer het later opnieuw.'
                  : 'Importeren mislukt. Controleer het bestand.';
      throw Error(message);
    }
    toast(
      data.imported
        ? `${data.imported} ${data.imported === 1 ? 'quiz' : 'quizzen'} geïmporteerd${data.skipped ? `, ${data.skipped} overgeslagen` : ''}.`
        : 'Geen quizzen gevonden om te importeren.'
    );
  } catch (error) {
    toast(error.message);
  }
}

/* ---------- Transfer events ---------- */

$('#exportQuizzes').onclick = exportQuizzes;
$('#importQuizzes').onclick = () => $('#importFile').click();
$('#importFile').onchange = event => {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (file) importQuizzesFile(file);
};
