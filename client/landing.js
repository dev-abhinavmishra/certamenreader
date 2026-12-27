/* global IntersectionObserver */
import { setReveal } from './utilities/motion.js';

// Signed-out landing page: the streaming reader demo, and the stat strip.

const DEMO_TEXT =
  'A sample of an ideal gas occupies 2.0 liters at 300 kelvin. The pressure is ' +
  'held constant while the temperature is raised to 600 kelvin. For 4 points, ' +
  'what is the new volume of the gas, in liters?';
const DEMO_ANSWER = '4.0 liters';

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
      if (caretEl) caretEl.style.visibility = 'hidden';
      if (answerEl) {
        answerEl.innerHTML = `<strong>Buzzed with ${Math.max(0, 100 - pctRead)}% left</strong> · Answer: <em>${DEMO_ANSWER}</em>`;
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
    else if (buzzed) timer = setTimeout(run, 3600);
    else run();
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
    hideSetsStat();
  }
} catch (_err) {
  hideSetsStat();
}

function hideSetsStat () {
  document.getElementById('land-stat-sets')?.setAttribute('hidden', '');
  document.getElementById('land-stats')?.classList.add('land-stats--two');
}

// ── Landing-only editorial reveal ───────────────────────────────────────────
// A small hand-written substitute for a scroll-linked library: sections below
// the fold fade up once, and only on the signed-out landing page. The reader
// never imports or runs this. Keyboard focus inside a section reveals it at
// once; reduced motion skips the effect entirely.
function initEditorialReveal () {
  const sections = Array.from(document.querySelectorAll('.land-section'));
  if (!sections.length || !('IntersectionObserver' in window)) return;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  if (reduced.matches) return;

  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.classList.add('is-revealed');
      observer.unobserve(entry.target);
    }
  }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });

  for (const section of sections) {
    if (section.getBoundingClientRect().top < window.innerHeight * 0.92) continue;
    section.classList.add('refine-reveal');
    observer.observe(section);
  }

  const revealAll = () => {
    for (const section of sections) {
      section.classList.remove('refine-reveal');
      section.classList.add('is-revealed');
    }
    observer.disconnect();
  };
  reduced.addEventListener?.('change', (event) => { if (event.matches) revealAll(); });
  window.addEventListener('beforeprint', revealAll);
}

initEditorialReveal();
