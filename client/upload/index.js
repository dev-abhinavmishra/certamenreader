import { clearLoadingTimer, renderLoadError, renderLoading, setReveal, showToast } from '../utilities/motion.js';

// Set default year to current year
document.getElementById('year').value = new Date().getFullYear();

const validationWrap = document.getElementById('upload-validation-wrap');
const validationBanner = document.getElementById('upload-validation-banner');
const confirmWrap = document.getElementById('upload-confirm-wrap');
const confirmText = document.getElementById('upload-confirm-text');
const confirmGoBtn = document.getElementById('upload-confirm-go');
const confirmCancelBtn = document.getElementById('upload-confirm-cancel');
const mySetsEl = document.getElementById('my-uploaded-sets');

setReveal(validationWrap, false);
setReveal(confirmWrap, false);

let pendingFormData = null;

function showValidation (message) {
  if (validationBanner) validationBanner.textContent = message;
  setReveal(validationWrap, true);
  showToast(message, { type: 'error' });
}

function clearValidation () {
  setReveal(validationWrap, false);
}

function closeConfirm () {
  pendingFormData = null;
  setReveal(confirmWrap, false);
}

function escapeHtml (str) {
  const div = document.createElement('div');
  div.textContent = str ?? '';
  return div.innerHTML;
}

// Wire dropzone to file input
(() => {
  const drop = document.getElementById('file-drop');
  const input = document.getElementById('file-input');
  const selected = document.getElementById('file-selected');
  if (!drop || !input) return;

  const showFile = (f) => {
    clearValidation();
    closeConfirm();
    if (f) {
      selected.innerHTML = `<b style="color: var(--accent);">${escapeHtml(f.name)}</b> · ${(f.size / 1024).toFixed(1)} KB`;
      drop.setAttribute('data-dragging', 'false');
    } else {
      selected.textContent = '';
    }
  };
  input.addEventListener('change', () => showFile(input.files[0]));
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.setAttribute('data-dragging', 'true'); });
  drop.addEventListener('dragleave', () => drop.setAttribute('data-dragging', 'false'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.setAttribute('data-dragging', 'false');
    if (e.dataTransfer.files?.[0]) {
      input.files = e.dataTransfer.files;
      showFile(input.files[0]);
    }
  });
})();

function getFormData () {
  const formData = new FormData();
  const fileInput = document.getElementById('file-input');
  const setName = document.getElementById('set-name').value.trim();
  const year = document.getElementById('year').value.trim();
  const difficulty = document.getElementById('difficulty').value;

  if (!fileInput.files[0]) {
    throw new Error('Please select a .pdf, .docx, or .txt packet file first.');
  }
  if (!setName) {
    throw new Error('Please enter a unique set name.');
  }
  if (!year || Number.isNaN(parseInt(year, 10))) {
    throw new Error('Please enter a valid 4-digit year.');
  }

  formData.append('file', fileInput.files[0]);
  formData.append('setName', setName);
  formData.append('year', year);
  formData.append('difficulty', difficulty);
  return { formData, setName, fileName: fileInput.files[0].name };
}

function setLoading (btn, loading) {
  btn.disabled = loading;
  if (loading) {
    btn.dataset.originalText = btn.textContent;
    btn.innerHTML = '<span class="spinner-border spinner-border-sm me-1" role="status" aria-hidden="true"></span>Processing…';
  } else {
    btn.textContent = btn.dataset.originalText || btn.textContent;
  }
}

async function loadMyUploadedSets () {
  if (!mySetsEl) return;
  renderLoading(mySetsEl, 'rows', 3, { slowText: 'Still loading your uploaded sets…' });
  try {
    const resp = await fetch('/api/set-list');
    if (!resp.ok) throw new Error(`set-list ${resp.status}`);
    const { setList = [], setMeta = {} } = await resp.json();
    clearLoadingTimer(mySetsEl);

    const mine = setList
      .filter(name => setMeta[name]?.private === true)
      .map(name => ({ name, createdAt: setMeta[name]?.createdAt || null }));

    if (mine.length === 0) {
      mySetsEl.innerHTML = '<div class="c-empty">You have not uploaded any private sets yet. Sets you upload above will appear here immediately.</div>';
      return;
    }

    mySetsEl.innerHTML = `<div class="up-mysets-list">${mine.map(s => {
      const dateStr = s.createdAt
        ? new Date(s.createdAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
        : '';
      return `
        <div class="c-row up-myset-row">
          <div class="c-row__label">
            <strong>${escapeHtml(s.name)}</strong>
            ${dateStr ? `<span class="c-row__hint">Uploaded ${escapeHtml(dateStr)}</span>` : ''}
          </div>
          <div class="up-myset-actions">
            <span class="up-visibility__pill up-visibility__pill--private">Private</span>
            <a class="btn btn-sm btn-outline-secondary" href="/db?setName=${encodeURIComponent(s.name)}">View in DB</a>
          </div>
        </div>
      `;
    }).join('')}</div>`;
  } catch (_err) {
    renderLoadError(mySetsEl, {
      title: 'Could not load your uploaded sets',
      message: 'Check your connection and try again.',
      onRetry: loadMyUploadedSets
    });
  }
}

// Preview button
document.getElementById('preview-btn').addEventListener('click', async () => {
  const btn = document.getElementById('preview-btn');
  const previewSection = document.getElementById('preview-section');
  const previewContent = document.getElementById('preview-content');
  const resultSection = document.getElementById('result-section');
  resultSection.classList.add('d-none');
  clearValidation();
  closeConfirm();

  let parsed;
  try {
    parsed = getFormData();
  } catch (err) {
    showValidation(err.message);
    return;
  }

  setLoading(btn, true);
  previewSection.classList.remove('d-none');
  renderLoading(previewContent, 'table', 4, { slowText: 'Parsing packet…' });

  try {
    const response = await fetch('/upload/api/preview', {
      method: 'POST',
      body: parsed.formData
    });

    const data = await response.json();
    clearLoadingTimer(previewContent);

    if (!response.ok) {
      previewContent.innerHTML = '<div class="up-preview-empty">Preview failed — check the error notice above.</div>';
      showValidation(data.error || 'Preview failed.');
      return;
    }

    const bonusLabel = data.bonusCount ? `, ${data.bonusCount} bonus set${data.bonusCount !== 1 ? 's' : ''}` : '';
    document.getElementById('preview-count').textContent = `${data.questionCount} tossup${data.questionCount !== 1 ? 's' : ''}${bonusLabel} found`;

    let html = '';

    if (data.questions && data.questions.length > 0) {
      html += '<div class="table-responsive"><table class="table table-sm table-striped">';
      html += '<thead><tr><th>#</th><th>Round</th><th>Question</th><th>Answer</th><th>Category</th><th>Boni</th></tr></thead><tbody>';
      for (const q of data.questions) {
        const truncQ = q.question.length > 200
          ? q.question.substring(0, 200) + '...'
          : q.question;
        html += `<tr>
          <td>${q.questionNumber}</td>
          <td>${escapeHtml(q.packetName)}</td>
          <td>${escapeHtml(truncQ)}</td>
          <td><strong>${escapeHtml(q.answer)}</strong></td>
          <td><span class="badge bg-secondary">${escapeHtml(q.category)}</span></td>
          <td>${q.bonusParts ? `${q.bonusParts} parts` : '<span class="text-muted">-</span>'}</td>
        </tr>`;
      }
      html += '</tbody></table></div>';

      if (data.questionCount > data.questions.length) {
        html += `<p class="text-muted">Showing first ${data.questions.length} of ${data.questionCount} questions.</p>`;
      }
      showToast(`Parsed ${data.questionCount} tossup${data.questionCount !== 1 ? 's' : ''}${bonusLabel}.`, { type: 'success' });
    } else {
      html += '<p class="text-warning">No questions could be parsed. The file may not follow the expected format.</p>';
      showValidation('No questions could be parsed from this file. Check the expected format guide.');
    }

    if (data.extractedTextPreview) {
      html += '<details class="mt-3"><summary class="text-muted">Extracted text preview</summary>';
      html += `<pre class="mt-2 p-2 bg-dark text-light rounded" style="max-height:300px;overflow:auto;white-space:pre-wrap">${escapeHtml(data.extractedTextPreview)}</pre>`;
      html += '</details>';
    }

    previewContent.innerHTML = html;
  } catch (err) {
    clearLoadingTimer(previewContent);
    previewContent.innerHTML = '<div class="up-preview-empty">Could not preview this file.</div>';
    showValidation('An error occurred while previewing: ' + err.message);
  } finally {
    setLoading(btn, false);
  }
});

async function executeUpload (formData) {
  const btn = document.getElementById('upload-btn');
  const resultSection = document.getElementById('result-section');
  const resultAlert = document.getElementById('result-alert');

  closeConfirm();
  setLoading(btn, true);

  try {
    const response = await fetch('/upload/api/upload', {
      method: 'POST',
      body: formData
    });

    const data = await response.json();

    if (!response.ok) {
      resultAlert.className = 'alert alert-danger';
      resultAlert.innerHTML = `<strong>Upload failed:</strong> ${escapeHtml(data.error || 'Unknown error.')}`;
      if (data.extractedTextPreview) {
        resultAlert.innerHTML += `<details class="mt-2"><summary>Extracted text preview</summary><pre class="mt-1" style="white-space:pre-wrap">${escapeHtml(data.extractedTextPreview)}</pre></details>`;
      }
      resultSection.classList.remove('d-none');
      showToast(data.error || 'Upload failed.', { type: 'error' });
      return;
    }

    resultAlert.className = 'alert alert-success';
    const bonusMsg = data.bonusCount ? ` and <strong>${data.bonusCount}</strong> bonus set${data.bonusCount !== 1 ? 's' : ''}` : '';
    let html = `<strong>Private set uploaded!</strong> Added <strong>${data.questionCount}</strong> tossup${data.questionCount !== 1 ? 's' : ''}${bonusMsg} to private set "<strong>${escapeHtml(data.setName)}</strong>".`;

    if (data.sampleQuestions && data.sampleQuestions.length > 0) {
      html += '<div class="mt-2"><small class="text-muted">Sample questions:</small><ul class="mt-1">';
      for (const sq of data.sampleQuestions) {
        html += `<li><em>${escapeHtml(sq.question)}</em> &mdash; <strong>${escapeHtml(sq.answer)}</strong> [${escapeHtml(sq.category)}]</li>`;
      }
      html += '</ul></div>';
    }

    resultAlert.innerHTML = html;
    resultSection.classList.remove('d-none');
    showToast(`Uploaded "${data.setName}" (${data.questionCount} tossups).`, { type: 'success', duration: 4000 });

    // Reset form & refresh uploaded sets list
    document.getElementById('upload-form').reset();
    document.getElementById('year').value = new Date().getFullYear();
    document.getElementById('file-selected').textContent = '';
    document.getElementById('preview-count').textContent = 'waiting for file';
    document.getElementById('preview-content').innerHTML = 'A sample of your parsed questions will show here once you click Preview.';
    loadMyUploadedSets();
  } catch (err) {
    resultAlert.className = 'alert alert-danger';
    resultAlert.innerHTML = `<strong>Error:</strong> ${escapeHtml(err.message)}`;
    resultSection.classList.remove('d-none');
    showToast('Upload failed: ' + err.message, { type: 'error' });
  } finally {
    setLoading(btn, false);
  }
}

// Upload form submit — opens inline non-blocking confirmation bar
document.getElementById('upload-form').addEventListener('submit', (e) => {
  e.preventDefault();
  clearValidation();

  let parsed;
  try {
    parsed = getFormData();
  } catch (err) {
    showValidation(err.message);
    return;
  }

  pendingFormData = parsed.formData;
  confirmText.textContent = `Ready to save "${parsed.fileName}" as private set "${parsed.setName}"? Only your account will be able to access it.`;
  setReveal(confirmWrap, true);
  confirmGoBtn?.focus({ preventScroll: false });
});

confirmCancelBtn?.addEventListener('click', closeConfirm);
confirmGoBtn?.addEventListener('click', () => {
  if (pendingFormData) executeUpload(pendingFormData);
});

loadMyUploadedSets();
