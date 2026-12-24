import { applyColorTheme, preferredColorTheme } from '../apply-theme.js';
import { profile } from './profile.js';
import { READER_TOGGLES, getToggle, setToggle, onSettingsChange } from '../utilities/reader-settings.js';
import { mountVoiceControls } from '../utilities/voice-controls.js';
import { speechSupported, recognitionSupported } from '../utilities/speech.js';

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
    const speechOk = speechSupported();
    const recognitionOk = recognitionSupported();
    readerSettingsEl.innerHTML = READER_TOGGLES.map((t, i) => {
      const voiceToggle = t.key === 'voiceMode' || t.key === 'readAnswerAloud';
      const unavailable = (voiceToggle && !speechOk) || (t.key === 'voiceInput' && !recognitionOk);
      const on = !unavailable && getToggle(t);
      const disabled = unavailable || (t.requires && !typeToAnswer);
      const hint = unavailable
        ? (t.key === 'voiceInput' ? 'Speech recognition is not available in this browser.' : 'Speech synthesis is not available in this browser.')
        : (disabled ? 'Requires “Type to answer”.' : t.hint);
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

const voiceSettingsEl = document.getElementById('voice-settings');
if (voiceSettingsEl) mountVoiceControls(voiceSettingsEl);

profile.then(() => {
  document.getElementById('settings-loading').remove();
  document.getElementById('settings-cards').classList.remove('d-none');
});
