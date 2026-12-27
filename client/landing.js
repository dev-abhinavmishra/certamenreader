/* global IntersectionObserver */
import { setReveal } from './utilities/motion.js';
import { revealHTML, shouldAnimateText, TEXT_REVEAL_KINDS } from './utilities/text-reveal.js';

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
  const totalChars = DEMO_TEXT.length;
  const textNode = document.createTextNode('');
  textEl.replaceChildren(textNode);

  let frame = 0;
  let timer = null;
  let currentChars = 0;
  let shownChars = 0;
  let buzzed = false;
  let answerReveal = null;

  const paint = (count) => {
    const next = Math.max(0, Math.min(totalChars, count));
    if (next <= shownChars || shownChars === 0) textNode.data = DEMO_TEXT.slice(0, next);
    else textNode.appendData(DEMO_TEXT.slice(shownChars, next));
    shownChars = next;
    currentChars = next;
    const pct = Math.round((next / totalChars) * 100);
    pctEl.textContent = String(pct);
    fillEl.style.width = `${pct}%`;
  };

  const stop = () => {
    if (frame) { window.cancelAnimationFrame(frame); frame = 0; }
    if (timer) { clearTimeout(timer); timer = null; }
  };

  const resetBuzzUi = () => {
    buzzed = false;
    answerReveal?.cancel();
    answerReveal = null;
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
    // Only the toss-up question animates; reduced motion gets it finished, held.
    if (!shouldAnimateText(TEXT_REVEAL_KINDS.TOSSUP_QUESTION, { reducedMotion: reduced.matches })) {
      paint(totalChars);
      return;
    }

    paint(0);
    // Same start delay and finish time as the old 340 wpm word steps.
    const startAt = performance.now() + 700;
    const duration = Math.max(1, (words.length - 1) * MS_PER_WORD);
    const step = (now) => {
      frame = 0;
      if (buzzed) return;
      const elapsed = now - startAt;
      if (elapsed < 0) {
        frame = window.requestAnimationFrame(step);
        return;
      }
      const due = Math.min(totalChars, Math.max(1, Math.floor((elapsed / duration) * totalChars)));
      paint(due);
      if (due >= totalChars) {
        timer = setTimeout(run, HOLD_MS);
        return;
      }
      frame = window.requestAnimationFrame(step);
    };
    frame = window.requestAnimationFrame(step);
  };

  if (buzzBtn) {
    buzzBtn.addEventListener('click', () => {
      if (buzzed) {
        run();
        return;
      }
      stop();
      buzzed = true;
      const pctRead = Math.round((currentChars / totalChars) * 100);
      if (caretEl) caretEl.style.visibility = 'hidden';
      if (answerEl) {
        answerReveal?.cancel();
        answerReveal = revealHTML(answerEl, `<strong>Buzzed with ${Math.max(0, 100 - pctRead)}% left</strong> · Answer: <em>${DEMO_ANSWER}</em>`, { kind: TEXT_REVEAL_KINDS.ANSWER });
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
