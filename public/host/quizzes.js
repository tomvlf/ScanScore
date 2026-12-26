'use strict';

/* P4-2 lane B: quiz list and quiz editor, moved out of public/app.js.
   Classic script loaded by index.html after host/session.js; top-level names
   are shared with every other page script, so do not redeclare names that
   live in app.js, public/scores.js or the other host/*.js files. */

let draftQuiz = null,
  quizSaving = false;

$('#stageImage').onerror = () => {
  $('#stageMedia').classList.add('hidden');
  $('#previewStage')?.classList.add('no-media');
};

/* ---------- Quiz list ---------- */

function renderQuizList() {
  const box = $('#quizList');
  if (!box) return;
  const quizzes = state?.quizzes || [];
  box.innerHTML = quizzes.length
    ? quizzes
        .map(quiz => {
          const questions = quiz.questions || [];
          const total = questions.reduce((sum, question) => sum + question.points, 0);
          const thumbs = questions
            .slice(0, 4)
            .map(question => {
              const src = question.thumbUrl || question.imageUrl;
              return src ? `<img src="${scoreEscape(src)}" alt="" loading="lazy" decoding="async">` : '';
            })
            .join('');
          const extra = questions.length > 4 ? `<span class="more-thumb">+${questions.length - 4}</span>` : '';
          const updated = quiz.updatedAt
            ? new Date(quiz.updatedAt).toLocaleDateString('nl-BE', { day: '2-digit', month: 'short' })
            : '';
          return `<article class="quiz-card">
          <div class="quiz-card-head">
            <div><h2>${scoreEscape(quiz.title)}</h2><p class="quiz-card-meta">${questions.length} ${questions.length === 1 ? 'vraag' : 'vragen'} · ${formatPoints(total)} punten · ${scoreEscape(quiz.languagePrimary || 'Nederlands')} + ${scoreEscape(quiz.languageSecondary || 'English')}${updated ? ` · ${scoreEscape(updated)}` : ''}</p></div>
          </div>
          <div class="quiz-thumbs">${thumbs}${extra}</div>
          <div class="quiz-actions">
            <button class="primary" type="button" data-start-quiz="${quiz.id}">${icon('play')}Start</button>
            <button class="secondary" type="button" data-edit-quiz="${quiz.id}">${icon('list')}Bewerken</button>
            <div class="quiz-card-tools"><button class="icon-button" type="button" data-export-quiz="${quiz.id}" aria-label="${scoreEscape(quiz.title)} exporteren" title="Quiz exporteren als bestand">${icon('download')}</button><button class="icon-button danger" type="button" data-delete-quiz="${quiz.id}" aria-label="${scoreEscape(quiz.title)} verwijderen" title="Quiz verwijderen">${icon('trash')}</button></div>
          </div>
        </article>`;
        })
        .join('')
    : `<div class="empty-state"><span class="icon-tile">${icon('list')}</span><strong>Nog geen quizzen</strong><small>Bouw je eerste quiz met vragen, afbeeldingen en punten per vraag.</small><button class="primary" type="button" data-new-quiz>${icon('plus')}Nieuwe quiz</button></div>`;
}

/* ---------- Quiz editor ---------- */

const questionLayoutLabels = {
  stacked: 'Standaard',
  split: 'Splitscreen',
  overlay: 'Tekst op beeld',
  text: 'Alleen tekst'
};

/* Seconds to answer a question; 0 is no timer. */
const DEFAULT_TIME_LIMIT = 60;
const TIME_LIMITS = [0, 15, 30, 45, 60, 90, 120, 180, 300];

/* A quiz can carry another limit, for example from an import: keep it. */
function timeLimitOptions(limit) {
  return [...new Set([...TIME_LIMITS, limit])]
    .sort((a, b) => a - b)
    .map(
      seconds =>
        `<option value="${seconds}"${seconds === limit ? ' selected' : ''}>${seconds ? formatTime(seconds) : 'Geen timer'}</option>`
    )
    .join('');
}

/* What a question that opens a round carries besides its title. */
const noRound = { roundTitle: null, roundTitleAlt: '', roundImageId: null, roundImageUrl: null, roundThumbUrl: null };
const roundOf = question => Object.fromEntries(Object.keys(noRound).map(key => [key, question[key]]));

function blankQuizQuestion(points = 50, roundTitle = null, timeLimit = DEFAULT_TIME_LIMIT) {
  return {
    // null: no new round. A text, also an empty one: a round starts here.
    ...noRound,
    roundTitle,
    prompt: '',
    promptAlt: '',
    answer: '',
    answerAlt: '',
    points,
    timeLimit,
    layout: 'stacked',
    imageId: null,
    imageUrl: null
  };
}

function newQuizEditor() {
  draftQuiz = {
    id: null,
    title: '',
    languagePrimary: 'Nederlands',
    languageSecondary: 'English',
    questions: [blankQuizQuestion()]
  };
  showQuizEditor();
}

function openQuizEditor(id) {
  const quiz = (state?.quizzes || []).find(entry => entry.id === id);
  if (!quiz) {
    toast('Deze quiz is niet meer beschikbaar.');
    return;
  }
  draftQuiz = {
    id: quiz.id,
    title: quiz.title,
    languagePrimary: quiz.languagePrimary || 'Nederlands',
    languageSecondary: quiz.languageSecondary || 'English',
    questions: quiz.questions.map(question => ({
      roundTitle: question.roundTitle || null,
      roundTitleAlt: question.roundTitleAlt || '',
      roundImageId: question.roundImageId || null,
      roundImageUrl: question.roundImageId ? `/api/images/${question.roundImageId}` : null,
      roundThumbUrl: question.roundImageId ? `/api/images/${question.roundImageId}?thumb=1` : null,
      prompt: question.prompt,
      promptAlt: question.promptAlt || '',
      answer: question.answer || '',
      answerAlt: question.answerAlt || '',
      points: question.points,
      timeLimit: question.timeLimit ?? DEFAULT_TIME_LIMIT,
      layout: scoreLayout(question.layout),
      imageId: question.imageId,
      imageUrl: question.imageUrl || (question.imageId ? `/api/images/${question.imageId}` : null),
      thumbUrl: question.thumbUrl || null
    }))
  };
  showQuizEditor();
}

function showQuizEditor() {
  if (!draftQuiz) return;
  $('#quizTitleInput').value = draftQuiz.title;
  $('#quizLanguagePrimary').value = draftQuiz.languagePrimary;
  $('#quizLanguageSecondary').value = draftQuiz.languageSecondary;
  $('#quizEditorTitle').textContent = draftQuiz.id ? 'Quiz bewerken' : 'Nieuwe quiz';
  $('#quizStatus').textContent =
    'Elke vraag heeft een tekst in de eerste taal en een puntenaantal nodig; de vertaling, het antwoord, de afbeelding en het sjabloon zijn optioneel.';
  $('#quizEditor').classList.remove('hidden');
  $('#quizDirty').classList.add('hidden');
  renderQuizEditor();
  $('#quizTitleInput').focus();
}

function closeQuizEditor() {
  draftQuiz = null;
  $('#quizEditor').classList.add('hidden');
  $('#quizDirty').classList.add('hidden');
  $('#quizStatus').textContent = '';
  renderQuizList();
}

/* The picture field of a question, or of the round that starts there. */
function imageDrop(index, imageUrl, name, kind = 'question') {
  const data = kind === 'round' ? 'data-round-image' : 'data-image';
  return `<label class="image-drop ${imageUrl ? 'has-image' : ''}" ${data}-drop="${index}">
        ${imageUrl ? `<img src="${scoreEscape(imageUrl)}" alt="Afbeelding voor ${name}" loading="lazy" decoding="async">` : `${icon('image')}<strong>Afbeelding</strong><small>optioneel · JPG, PNG of WebP<br>max. 5 MB</small>`}
        <span class="drop-overlay">${imageUrl ? 'Afbeelding vervangen' : 'Afbeelding kiezen'}</span>
        <input type="file" accept="image/jpeg,image/png,image/webp" ${data}-input="${index}" aria-label="Afbeelding voor ${name} kiezen">
      </label>`;
}

function renderQuizEditor() {
  if (!draftQuiz) return;
  let round = 0;
  $('#quizQuestions').innerHTML = draftQuiz.questions
    .map((question, index) => {
      const imageUrl =
        question.thumbUrl || question.imageUrl || (question.imageId ? `/api/images/${question.imageId}?thumb=1` : null);
      const startsRound = question.roundTitle !== null;
      if (startsRound) round++;
      return `<article class="editor-question${startsRound ? ' starts-round' : ''}" data-question-row="${index}">
      ${
        startsRound
          ? `<div class="editor-round">
        <strong>Ronde ${round}</strong>
        ${imageDrop(index, question.roundThumbUrl || question.roundImageUrl, `ronde ${round}`, 'round')}
        <label class="field"><span>Thema (${scoreEscape(draftQuiz.languagePrimary || 'hoofdtaal')})</span><input data-round-title="${index}" maxlength="80" autocomplete="off" placeholder="Bijv. Film en televisie" value="${scoreEscape(question.roundTitle)}"></label>
        <label class="field"><span>Thema (${scoreEscape(draftQuiz.languageSecondary || 'tweede taal')}, optioneel)</span><input data-round-title-alt="${index}" maxlength="80" autocomplete="off" placeholder="Optional translation" value="${scoreEscape(question.roundTitleAlt)}"></label>
        <button type="button" class="ghost" data-remove-round="${index}" aria-label="Ronde ${round} opheffen, de vragen blijven staan">Ronde opheffen</button>
      </div>`
          : ''
      }
      <span class="editor-number">Vraag ${index + 1}</span>
      ${imageDrop(index, imageUrl, `vraag ${index + 1}`)}
      <div class="editor-fields">
        <label class="field"><span>Vraag (${scoreEscape(draftQuiz.languagePrimary || 'hoofdtaal')})</span><textarea data-prompt="${index}" maxlength="500" placeholder="Bijv. Welke film won de Oscar voor beste film in 2024?">${scoreEscape(question.prompt)}</textarea></label>
        <label class="field"><span>Vraag (${scoreEscape(draftQuiz.languageSecondary || 'tweede taal')}, optioneel)</span><textarea data-prompt-alt="${index}" maxlength="500" placeholder="Optional translation">${scoreEscape(question.promptAlt || '')}</textarea></label>
        <label class="field"><span>Antwoord (${scoreEscape(draftQuiz.languagePrimary || 'hoofdtaal')}, optioneel)</span><textarea data-answer="${index}" maxlength="500" placeholder="Bijv. Oppenheimer">${scoreEscape(question.answer || '')}</textarea></label>
        <label class="field"><span>Antwoord (${scoreEscape(draftQuiz.languageSecondary || 'tweede taal')}, optioneel)</span><textarea data-answer-alt="${index}" maxlength="500" placeholder="Optional answer translation">${scoreEscape(question.answerAlt || '')}</textarea></label>
      </div>
      <div class="editor-side">
        <label class="field"><span>Punten</span><input data-points="${index}" type="number" min="1" max="1000000" step="1" value="${question.points}"></label>
        <label class="field"><span>Tijd</span><select data-time-limit="${index}" aria-label="Tijd voor vraag ${index + 1}, in minuten en seconden">${timeLimitOptions(question.timeLimit)}</select></label>
        <label class="field"><span>Sjabloon</span><select data-layout="${index}" title="Hoe deze vraag op het grote scherm verschijnt" aria-label="Sjabloon voor vraag ${index + 1} op het grote scherm">${QUESTION_LAYOUTS.map(
          layout =>
            `<option value="${layout}"${layout === scoreLayout(question.layout) ? ' selected' : ''}>${questionLayoutLabels[layout]}</option>`
        ).join('')}</select></label>
        <button type="button" class="preview-toggle" data-preview-question="${index}" title="Bekijk hoe deze vraag met het gekozen sjabloon op het grote scherm staat" aria-label="Voorbeeld van vraag ${index + 1} op het grote scherm">${icon('eye')}Voorbeeld</button>
        ${startsRound ? '' : `<button type="button" class="preview-toggle" data-start-round="${index}" title="Toon een tussenscherm met een thema vóór deze vraag" aria-label="Nieuwe ronde starten vanaf vraag ${index + 1}">${icon('plus')}Ronde hier</button>`}
        <div class="editor-question-actions">
          <button type="button" data-move-up="${index}" aria-label="Vraag ${index + 1} omhoog verplaatsen"${index === 0 ? ' disabled' : ''}>↑</button>
          <button type="button" data-move-down="${index}" aria-label="Vraag ${index + 1} omlaag verplaatsen"${index === draftQuiz.questions.length - 1 ? ' disabled' : ''}>↓</button>
          <button class="danger" type="button" data-remove-question="${index}" aria-label="Vraag ${index + 1} verwijderen">${icon('trash')}</button>
        </div>
      </div>
    </article>`;
    })
    .join('');
}

function readQuizInputs() {
  if (!draftQuiz) return;
  draftQuiz.title = $('#quizTitleInput').value.trim();
  draftQuiz.languagePrimary = $('#quizLanguagePrimary').value.trim();
  draftQuiz.languageSecondary = $('#quizLanguageSecondary').value.trim();
  for (const row of document.querySelectorAll('[data-question-row]')) {
    const index = Number(row.dataset.questionRow);
    const question = draftQuiz.questions[index];
    if (!question) continue;
    question.prompt = row.querySelector('[data-prompt]').value;
    if (question.roundTitle !== null) {
      question.roundTitle = row.querySelector('[data-round-title]').value;
      question.roundTitleAlt = row.querySelector('[data-round-title-alt]').value;
    }
    question.promptAlt = row.querySelector('[data-prompt-alt]').value;
    question.answer = row.querySelector('[data-answer]').value;
    question.answerAlt = row.querySelector('[data-answer-alt]').value;
    question.points = Number(row.querySelector('[data-points]').value);
    question.timeLimit = Number(row.querySelector('[data-time-limit]').value);
    const layoutSelect = row.querySelector('[data-layout]');
    if (layoutSelect) question.layout = scoreLayout(layoutSelect.value);
  }
}

function markQuizDirty() {
  if (draftQuiz) $('#quizDirty').classList.remove('hidden');
}

/* ---------- Question preview ---------- */

/* Template preview: renders the draft question exactly like the public
   display's question stage (same .question-stage markup and data-layout). */
let previewQuestionIndex = null;

function openQuestionPreview(index) {
  if (!draftQuiz) return;
  readQuizInputs();
  const question = draftQuiz.questions[index];
  if (!question) return;
  previewQuestionIndex = index;
  $('#questionPreviewLayout').value = scoreLayout(question.layout);
  // Open first: the stage has no size to fit the text to while hidden.
  $('#questionPreview').showModal?.();
  renderQuestionPreview();
  $('#closeQuestionPreview').focus?.();
}

function renderQuestionPreview() {
  const stage = $('#previewStage');
  if (!stage || previewQuestionIndex === null || !draftQuiz) return;
  const question = draftQuiz.questions[previewQuestionIndex];
  if (!question) return;
  const count = draftQuiz.questions.length;
  const ordinal = previewQuestionIndex + 1;
  $('#questionPreviewTitle').textContent = `Vraag ${ordinal}${count > 1 ? ` van ${count}` : ''}`;
  renderStage(
    stage,
    {
      prompt: question.prompt.trim() || 'Deze vraag heeft nog geen tekst.',
      promptAlt: (question.promptAlt || '').trim(),
      layout: $('#questionPreviewLayout').value || question.layout,
      imageUrl: question.imageUrl || (question.imageId ? `/api/images/${question.imageId}` : null)
    },
    'both',
    `${ordinal}${count > 1 ? ` van ${count}` : ''}`
  );
}

$('#questionPreviewLayout').onchange = () => renderQuestionPreview();
$('#closeQuestionPreview').onclick = () => $('#questionPreview').close?.();
$('#questionPreview').addEventListener?.('click', event => {
  if (event.target === event.currentTarget) event.currentTarget.close?.();
});
$('#questionPreview').addEventListener?.('close', () => {
  previewQuestionIndex = null;
});

/* ---------- Save and delete ---------- */

async function saveQuiz() {
  if (!draftQuiz || quizSaving) return;
  readQuizInputs();
  const errors = [];
  if (!draftQuiz.title) errors.push('Geef de quiz eerst een titel.');
  if (
    !draftQuiz.languagePrimary ||
    !draftQuiz.languageSecondary ||
    draftQuiz.languagePrimary.length > 40 ||
    draftQuiz.languageSecondary.length > 40
  )
    errors.push('Geef beide talen een naam van maximaal 40 tekens.');
  if (!draftQuiz.questions.length) errors.push('Voeg minstens één vraag toe.');
  draftQuiz.questions.forEach((question, i) => {
    if (question.roundTitle !== null && !question.roundTitle.trim())
      errors.push(`Vraag ${i + 1}: geef de nieuwe ronde een thema, of hef de ronde op.`);
    if (!question.prompt.trim()) errors.push(`Vraag ${i + 1}: vul de tekst in.`);
    if (!Number.isInteger(question.points) || question.points < 1 || question.points > 1000000)
      errors.push(`Vraag ${i + 1}: geef een geldig puntenaantal (1–1.000.000).`);
  });
  if ($('.image-drop.uploading')) errors.push('Wacht tot de afbeeldingen klaar zijn met uploaden.');
  if (errors.length) {
    $('#quizStatus').innerHTML = errors.map(error => scoreEscape(error)).join('<br>');
    if (!draftQuiz.title) $('#quizTitleInput').focus();
    else if (errors.some(error => error.startsWith('Geef beide talen'))) $('#quizLanguagePrimary').focus();
    return;
  }
  quizSaving = true;
  $('#saveQuiz').disabled = true;
  $('#quizStatus').textContent = 'Quiz opslaan…';
  try {
    const body = {
      title: draftQuiz.title,
      languagePrimary: draftQuiz.languagePrimary,
      languageSecondary: draftQuiz.languageSecondary,
      questions: draftQuiz.questions.map(question => ({
        prompt: question.prompt.trim(),
        promptAlt: question.promptAlt.trim() || null,
        answer: question.answer.trim() || null,
        answerAlt: question.answerAlt.trim() || null,
        points: question.points,
        timeLimit: question.timeLimit,
        layout: scoreLayout(question.layout),
        imageId: question.imageId,
        roundTitle: question.roundTitle?.trim() || null,
        roundTitleAlt: (question.roundTitle && question.roundTitleAlt.trim()) || null,
        roundImageId: (question.roundTitle && question.roundImageId) || null
      }))
    };
    if (draftQuiz.id) body.quizId = draftQuiz.id;
    const response = await fetch('/api/quizzes', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const message =
        response.status === 409
          ? 'Er bestaat al een quiz met deze titel.'
          : data.error === 'invalid_image'
            ? 'Een afbeelding is niet meer beschikbaar. Upload ze opnieuw.'
            : response.status === 401
              ? 'Je aanmelding is verlopen. Meld je opnieuw aan.'
              : 'De quiz kon niet worden opgeslagen. Controleer de velden.';
      throw Error(message);
    }
    toast(draftQuiz.id ? 'Quiz bijgewerkt.' : 'Quiz aangemaakt.');
    closeQuizEditor();
  } catch (error) {
    $('#quizStatus').textContent = error.message;
    toast(error.message);
  } finally {
    quizSaving = false;
    $('#saveQuiz').disabled = false;
  }
}

async function deleteQuiz(id) {
  const quiz = (state?.quizzes || []).find(entry => entry.id === id);
  if (!quiz) return;
  if (
    !(await ask(
      'Quiz verwijderen?',
      `“${quiz.title}” verdwijnt uit de lijst. Lopende en eerdere spellen blijven werken.`,
      'Verwijderen'
    ))
  )
    return;
  try {
    const response = await fetch(`/api/quizzes/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!response.ok) throw Error('De quiz kon niet worden verwijderd.');
    toast('Quiz verwijderd.');
  } catch (error) {
    toast(error.message);
  }
}

/* ---------- Start a quiz as a game ---------- */

function startQuizSession(id) {
  if (!(state?.quizzes || []).some(quiz => quiz.id === id)) {
    toast('Deze quiz is niet meer beschikbaar.');
    return;
  }
  if (state.activeGameId) {
    toast('Rond eerst het lopende spel af.');
    page('play');
    return;
  }
  if (send({ type: 'game.start', quizId: id })) {
    toast('Quiz gestart.');
    page('play');
  }
}

/* ---------- Question images ---------- */

function makeQuizThumbnail(file) {
  return new Promise(resolve => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      try {
        const scale = Math.min(1, 480 / Math.max(image.naturalWidth, image.naturalHeight));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
        canvas.toBlob(
          blob => {
            URL.revokeObjectURL(url);
            resolve(blob);
          },
          'image/jpeg',
          0.82
        );
      } catch {
        URL.revokeObjectURL(url);
        resolve(null);
      }
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    image.src = url;
  });
}

async function uploadQuizImage(index, file, kind = 'question') {
  if (!draftQuiz) return;
  const question = draftQuiz.questions[index];
  if (!question) return;
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    toast('Gebruik een JPG-, PNG- of WebP-afbeelding.');
    return;
  }
  if (file.size > 5 * 1024 * 1024) {
    toast('De afbeelding is groter dan 5 MB.');
    return;
  }
  const row = document.querySelector(`[data-question-row="${index}"]`);
  row?.classList.add('uploading');
  const drop = row?.querySelector(kind === 'round' ? '[data-round-image-drop]' : '[data-image-drop]');
  drop?.classList.add('uploading');
  const overlay = drop?.querySelector('.drop-overlay');
  if (overlay) overlay.textContent = 'Uploaden…';
  try {
    const response = await fetch('/api/images', {
      method: 'POST',
      headers: { 'content-type': file.type },
      body: file
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw Error(
        data.error === 'quota_exceeded'
          ? 'De opslaglimiet van deze ruimte is bereikt. Verwijder eerst afbeeldingen of quizzen.'
          : response.status === 401
            ? 'Je aanmelding is verlopen. Meld je opnieuw aan.'
            : 'De afbeelding kon niet worden geüpload.'
      );
    }
    const [idKey, urlKey, thumbKey] =
      kind === 'round' ? ['roundImageId', 'roundImageUrl', 'roundThumbUrl'] : ['imageId', 'imageUrl', 'thumbUrl'];
    Object.assign(question, { [idKey]: data.id, [urlKey]: `/api/images/${data.id}`, [thumbKey]: null });
    const thumbnail = await makeQuizThumbnail(file);
    if (thumbnail) {
      const thumbResponse = await fetch(`/api/images/${data.id}/thumbnail`, {
        method: 'POST',
        headers: { 'content-type': thumbnail.type || 'image/jpeg' },
        body: thumbnail
      });
      if (thumbResponse.ok) question[thumbKey] = `/api/images/${data.id}?thumb=1`;
    }
    renderQuizEditor();
    $('#quizStatus').textContent = 'Afbeelding klaar.';
  } catch (error) {
    row?.classList.remove('uploading');
    drop?.classList.remove('uploading');
    if (overlay) overlay.textContent = 'Afbeelding kiezen';
    $('#quizStatus').textContent = error.message;
    toast(error.message);
  }
}

/* ---------- Editor events ---------- */

$('#newQuiz').onclick = newQuizEditor;
$('#closeQuizEditor').onclick = closeQuizEditor;
$('#saveQuiz').onclick = saveQuiz;
$('#addQuestion').onclick = () => addQuizQuestion();
$('#addRound').onclick = () => {
  addQuizQuestion('');
  const titles = document.querySelectorAll('[data-round-title]');
  titles[titles.length - 1]?.focus();
};
function addQuizQuestion(roundTitle = null) {
  if (!draftQuiz) return;
  if (draftQuiz.questions.length >= 100) {
    toast('Een quiz kan maximaal 100 vragen bevatten.');
    return;
  }
  const last = draftQuiz.questions[draftQuiz.questions.length - 1];
  draftQuiz.questions.push(blankQuizQuestion(last?.points || 50, roundTitle, last?.timeLimit));
  renderQuizEditor();
}

/* A round stays where it starts: moving or removing a question changes which
   question is the first of the round, not where the round begins. */
function moveRound(from, to) {
  if (!from || !to || from.roundTitle === null) return;
  Object.assign(to, roundOf(from));
  Object.assign(from, noRound);
}

function swapQuizQuestions(index) {
  const { questions } = draftQuiz;
  const [first, second] = [questions[index], questions[index + 1]];
  const [firstRound, secondRound] = [roundOf(first), roundOf(second)];
  questions[index] = Object.assign(second, firstRound);
  questions[index + 1] = Object.assign(first, secondRound);
}
$('#quizList').onclick = event => {
  const start = event.target.closest('[data-start-quiz]');
  if (start) return startQuizSession(start.dataset.startQuiz);
  const edit = event.target.closest('[data-edit-quiz]');
  if (edit) return openQuizEditor(edit.dataset.editQuiz);
  const exp = event.target.closest('[data-export-quiz]');
  if (exp) return exportQuiz(exp.dataset.exportQuiz);
  const remove = event.target.closest('[data-delete-quiz]');
  if (remove) return deleteQuiz(remove.dataset.deleteQuiz);
  if (event.target.closest('[data-new-quiz]')) return newQuizEditor();
};
for (const id of ['quizTitleInput', 'quizLanguagePrimary', 'quizLanguageSecondary'])
  $('#' + id).oninput = markQuizDirty;
$('#quizQuestions').oninput = event => {
  const row = event.target.closest('[data-question-row]');
  if (!row || !draftQuiz) return;
  const question = draftQuiz.questions[Number(row.dataset.questionRow)];
  if (!question) return;
  if (event.target.matches('[data-prompt]')) question.prompt = event.target.value;
  if (event.target.matches('[data-round-title]')) question.roundTitle = event.target.value;
  if (event.target.matches('[data-round-title-alt]')) question.roundTitleAlt = event.target.value;
  if (event.target.matches('[data-prompt-alt]')) question.promptAlt = event.target.value;
  if (event.target.matches('[data-answer]')) question.answer = event.target.value;
  if (event.target.matches('[data-answer-alt]')) question.answerAlt = event.target.value;
  if (event.target.matches('[data-points]')) question.points = Number(event.target.value);
  if (event.target.matches('[data-time-limit]')) question.timeLimit = Number(event.target.value);
  if (event.target.matches('[data-layout]')) question.layout = scoreLayout(event.target.value);
  markQuizDirty();
};
$('#quizQuestions').onchange = event => {
  const input = event.target.closest('[data-image-input]');
  if (input && input.files?.[0]) uploadQuizImage(Number(input.dataset.imageInput), input.files[0]);
  const round = event.target.closest('[data-round-image-input]');
  if (round && round.files?.[0]) uploadQuizImage(Number(round.dataset.roundImageInput), round.files[0], 'round');
};
$('#quizQuestions').onclick = event => {
  if (!draftQuiz) return;
  markQuizDirty();
  const row = event.target.closest('[data-question-row]');
  if (!row) return;
  const index = Number(row.dataset.questionRow);
  const preview = event.target.closest('[data-preview-question]');
  const up = event.target.closest('[data-move-up]');
  const down = event.target.closest('[data-move-down]');
  const remove = event.target.closest('[data-remove-question]');
  if (preview) return openQuestionPreview(index);
  const startRound = event.target.closest('[data-start-round]');
  const removeRound = event.target.closest('[data-remove-round]');
  if (startRound || removeRound) {
    Object.assign(draftQuiz.questions[index], noRound, { roundTitle: startRound ? '' : null });
    renderQuizEditor();
    if (startRound) $(`[data-round-title="${index}"]`)?.focus();
  } else if (up && index > 0) {
    swapQuizQuestions(index - 1);
    renderQuizEditor();
  } else if (down && index < draftQuiz.questions.length - 1) {
    swapQuizQuestions(index);
    renderQuizEditor();
  } else if (remove) {
    if (draftQuiz.questions.length === 1) draftQuiz.questions[0] = blankQuizQuestion();
    else {
      const following = draftQuiz.questions[index + 1];
      if (following?.roundTitle === null) moveRound(draftQuiz.questions[index], following);
      draftQuiz.questions.splice(index, 1);
    }
    renderQuizEditor();
  }
};
