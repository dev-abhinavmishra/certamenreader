import { setReveal } from './utilities/motion.js';

// Signed-out landing page: the streaming reader demo, and the stat strip.

const DEMO_TEXT =
  'This god was born after his mother Semele was destroyed by the sight of ' +
  'Zeus in his full glory, and was subsequently sewn into his father\'s thigh ' +
  'until ready to be born. His attendants the maenads tore Pentheus to pieces ' +
  'at his urging. The satyr Silenus served as his tutor. For 10 points, name ' +
  'this Greek god of wine and theater.';
const DEMO_ANSWER = 'Dionysus';

// Matches the 340 wpm shown in the card header.
const WPM = 340;
const MS_PER_WORD = Math.round(60000 / WPM);
// How long the finished question sits before the demo loops.
const HOLD_MS = 2600;

const textEl = document.getElementById('land-demo-text');
const pctEl = document.getElementById('land-demo-pct');
const fillEl = document.getElementById('land-demo-fill');
const buzzBtn = document.getElementById('land-demo-buzz');
const caretEl = document.getElementById('land-demo-caret');
const answerWrap = document.getElementById('land-demo-answer-wrap');
const answerEl = document.getElementById('land-demo-answer');

if (textEl && pctEl && fillEl) {
  const words = DEMO_TEXT.split(' ');
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');

  let timer = null;
  let currentWordIndex = 0;
  let buzzed = false;

  const paint = (count) => {
    currentWordIndex = count;
    const pct = Math.round((count / words.length) * 100);
    textEl.textContent = words.slice(0, count).join(' ');
    pctEl.textContent = String(pct);
    fillEl.style.width = `${pct}%`;
  };

  const stop = () => {
    if (timer) { clearTimeout(timer); timer = null; }
  };

  const resetBuzzUi = () => {
    buzzed = false;
    if (caretEl) caretEl.style.visibility = '';
    if (answerWrap) setReveal(answerWrap, false);
    if (buzzBtn) {
      buzzBtn.textContent = 'Buzz in';
      buzzBtn.classList.remove('is-buzzed');
    }
  };

  const run = () => {
    stop();
    resetBuzzUi();
    // Someone who asked for reduced motion gets the finished question, held.
    if (reduced.matches) { paint(words.length); return; }

    let i = 0;
    const step = () => {
      i += 1;
      paint(i);
      timer = i >= words.length
        ? setTimeout(run, HOLD_MS)
        : setTimeout(step, MS_PER_WORD);
    };
    paint(0);
    timer = setTimeout(step, 700);
  };

  if (buzzBtn) {
    buzzBtn.addEventListener('click', () => {
      if (buzzed) {
        run();
        return;
      }
      stop();
      buzzed = true;
      const pctRead = Math.round((currentWordIndex / words.length) * 100);
      const cel = Math.max(0, 100 - pctRead);
      if (caretEl) caretEl.style.visibility = 'hidden';
      if (answerEl) {
        answerEl.innerHTML = `<strong>Buzzed at ${cel}% celerity</strong> · Answer: <em>${DEMO_ANSWER}</em>`;
      }
      if (answerWrap) setReveal(answerWrap, true);
      buzzBtn.textContent = 'Replay demo';
      buzzBtn.classList.add('is-buzzed');
      timer = setTimeout(run, 3600);
    });
  }

  // A timer that keeps firing in a background tab is wasted work, and the
  // demo would be mid-question on return either way.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stop();
    else if (!buzzed) run();
  });

  reduced.addEventListener('change', run);
  run();
}

// ── Stat strip ────────────────────────────────────────────────────────────
// /api/set-list is exempt from the global auth gate, so we populate the live
// set count directly and replace the unauthenticated stat slots with honest
// factual product copy instead of permanently broken em-dashes.
const setText = (id, value) => {
  const el = document.getElementById(id);
  if (el) el.textContent = value;
};

try {
  const { setList = [] } = await fetch('/api/set-list').then(r => {
    if (!r.ok) throw new Error(`set-list ${r.status}`);
    return r.json();
  });

  if (setList.length > 0) {
    setText('land-tournaments', setList.length.toLocaleString());
  } else {
    document.getElementById('land-stat-sets')?.setAttribute('hidden', '');
  }
} catch (_err) {
  document.getElementById('land-stat-sets')?.setAttribute('hidden', '');
}

// Render clean, accurate product facts rather than empty em-dashes for slots
// whose live totals sit behind the auth gate.
setText('land-questions', '5 areas');
setText('land-questions-label', 'Myth · Hist · Lit · Lang · Cult');
setText('land-players', 'Solo & 4v4');
setText('land-players-label', 'Live buzzer rooms');
