import { applyColorTheme, preferredColorTheme } from '../apply-theme.js';
import { profile } from './profile.js';
import { READER_TOGGLES, getToggle, setToggle, getSettings, setSetting, onSettingsChange } from '../utilities/reader-settings.js';
import { DEFAULT_TIMINGS, TIMING_LIMITS, resolveTimings } from '../utilities/science-bowl-rules.js';

if (window.localStorage.getItem('font-size')) {
  document.getElementById('font-size').value = window.localStorage.getItem('font-size');
  document.getElementById('font-size-display').textContent = window.localStorage.getItem('font-size');
}

if (window.localStorage.getItem('database-font-size') === 'true') {
  document.getElementById('toggle-database-font-size').checked = true;
}

if (window.localStorage.getItem('high-contrast-question-text') === 'true') {
  document.getElementById('toggle-high-contrast-question-text').checked = true;
}

if (window.localStorage.getItem('sound-effects') === 'true') {
  document.getElementById('toggle-sound-effects').checked = true;
}

const toggleColorTheme = document.getElementById('toggle-color-theme');

function setColorThemeButtonText () {
  const activeTheme = document.documentElement.dataset.colorTheme === 'light' ? 'light' : 'dark';
  toggleColorTheme.textContent = activeTheme === 'light' ? 'Switch to dark' : 'Switch to light';
}

setColorThemeButtonText();

toggleColorTheme.addEventListener('click', function (event) {
  event.preventDefault();
  const nextTheme = preferredColorTheme() === 'light' ? 'dark' : 'light';
  window.localStorage.setItem('color-theme', nextTheme);
  applyColorTheme(nextTheme);
  setColorThemeButtonText();
});

document.getElementById('reset-color-theme').addEventListener('click', function (event) {
  event.preventDefault();
  window.localStorage.removeItem('color-theme');
  applyColorTheme();
  setColorThemeButtonText();
});

document.getElementById('font-size').addEventListener('input', function () {
  window.localStorage.setItem('font-size', this.value);
  document.getElementById('font-size-display').textContent = this.value;
});

document.getElementById('toggle-database-font-size').addEventListener('click', function () {
  this.blur();
  if (this.checked) {
    window.localStorage.setItem('database-font-size', 'true');
  } else {
    window.localStorage.removeItem('database-font-size');
  }
});

document.getElementById('toggle-high-contrast-question-text').addEventListener('click', function () {
  this.blur();
  if (this.checked) {
    window.localStorage.setItem('high-contrast-question-text', 'true');
  } else {
    window.localStorage.removeItem('high-contrast-question-text');
  }
});

document.getElementById('toggle-sound-effects').addEventListener('click', function () {
  this.blur();
  if (this.checked) {
    window.localStorage.setItem('sound-effects', 'true');
  } else {
    window.localStorage.removeItem('sound-effects');
  }
});

// ── Reading section ──────────────────────────────────────────────────────
// The reader's gameplay settings were only reachable from the reader's own
// sidebar, so this page claimed to be "site preferences" while omitting most
// of them. Rendered from the shared descriptor list so the home card and this
// page can't drift apart.
const readerSettingsEl = document.getElementById('reader-settings');
if (readerSettingsEl) {
  const render = () => {
    const typeToAnswer = getToggle(READER_TOGGLES.find(t => t.key === 'typeToAnswer'));
    readerSettingsEl.innerHTML = READER_TOGGLES.map((t, i) => {
      const on = getToggle(t);
      const disabled = Boolean(t.requires && !typeToAnswer);
      const hint = disabled ? 'Requires “Type to answer”.' : t.hint;
      return `
        <button type="button" class="toggle-row reader-toggle" data-i="${i}"
                role="switch" aria-checked="${on}" ${disabled ? 'disabled aria-disabled="true"' : ''}>
          <div>
            <span class="settings-label">${t.label}</span>
            ${hint ? `<div class="settings-hint">${hint}</div>` : ''}
          </div>
          <span class="toggle-switch" aria-hidden="true"></span>
        </button>`;
    }).join('');
  };

  readerSettingsEl.addEventListener('click', (event) => {
    const btn = event.target.closest('.reader-toggle');
    if (!btn || btn.disabled) return;
    const toggle = READER_TOGGLES[Number(btn.dataset.i)];
    setToggle(toggle, !getToggle(toggle));
    render();
  });

  onSettingsChange(render);
  render();
}

// ── Science Bowl timer lengths ──────────────────────────────────────────
// Stored in the same reader-settings object the Singleplayer sidebar edits, so
// a change here shows up in the reader on the next question.
const timerFields = {
  lockoutSeconds: document.getElementById('setting-lockout'),
  answerSeconds: document.getElementById('setting-answer'),
  bonusSeconds: document.getElementById('setting-bonus')
};
const timingModeSelect = document.getElementById('setting-answer-timing');
const gradingModeSelect = document.getElementById('setting-grading-mode');
const timerSavedEl = document.getElementById('timer-saved');
let timerSavedTimeout = null;
function flashTimerSaved () {
  if (!timerSavedEl) return;
  timerSavedEl.textContent = 'Saved';
  window.clearTimeout(timerSavedTimeout);
  timerSavedTimeout = window.setTimeout(() => { timerSavedEl.textContent = ''; }, 1800);
}
function syncTimerFields () {
  const saved = getSettings();
  const t = resolveTimings(saved);
  for (const [key, input] of Object.entries(timerFields)) {
    if (input) input.value = String(t[key]);
  }
  if (timingModeSelect) timingModeSelect.value = saved.answerTimingMode === 'fixed' ? 'fixed' : 'auto';
  if (gradingModeSelect) gradingModeSelect.value = saved.gradingMode === 'strict' ? 'strict' : 'regular';
}
if (timerFields.lockoutSeconds) {
  syncTimerFields();
  for (const [key, input] of Object.entries(timerFields)) {
    input.addEventListener('change', () => {
      const limits = TIMING_LIMITS[key];
      let value = Number(input.value);
      if (!Number.isFinite(value)) value = DEFAULT_TIMINGS[key];
      value = Math.min(limits.max, Math.max(limits.min, Math.round(value)));
      input.value = String(value);
      setSetting(key, value);
      flashTimerSaved();
    });
  }
  document.getElementById('setting-timer-reset')?.addEventListener('click', () => {
    for (const [key, value] of Object.entries(DEFAULT_TIMINGS)) setSetting(key, value);
    syncTimerFields();
    flashTimerSaved();
  });
  timingModeSelect?.addEventListener('change', () => {
    setSetting('answerTimingMode', timingModeSelect.value === 'fixed' ? 'fixed' : 'auto');
    flashTimerSaved();
  });
  gradingModeSelect?.addEventListener('change', () => {
    setSetting('gradingMode', gradingModeSelect.value === 'strict' ? 'strict' : 'regular');
    flashTimerSaved();
  });
  onSettingsChange(syncTimerFields);
}

profile.then(() => {
  document.getElementById('settings-loading').remove();
  document.getElementById('settings-cards').classList.remove('d-none');
});
