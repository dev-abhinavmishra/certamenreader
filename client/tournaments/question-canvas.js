// Draws a tournament question onto a <canvas>, character by character.
//
// Used by the individual round screen (play.js) and the team room (room.js).
//
// The question is drawn onto a <canvas> instead of being put in the DOM as
// text. Text nodes, even under user-select: none, are still reachable by
// "select all + copy" in some browsers, by copy-page-text / reader mode /
// translation features, by the find bar, and by any extension
// that reads the DOM. Pixels on a canvas are reachable by none of those
// without OCR. The costs, and why they are acceptable here:
//   - Screen readers cannot read it. That is inherent: any text exposed to
//     assistive technology is exposed to every extension as well. Phase,
//     timers and results are still announced through a live region; a player
//     who needs the question read aloud needs an organizer accommodation, or
//   - Sharpness: the backing store is sized by devicePixelRatio and the text
//     is re-laid out on resize, zoom and theme change, so it is as crisp as
//     DOM text on high-DPI screens. Font, size and colour come from the
//     canvas element's computed CSS.
//   - Layout: a greedy word wrap replaces the browser's line breaking, which
//     is fine for prose that arrives one word at a time. Wrapping always uses
//     each word's full width, so characters never re-wrap as they appear.
// The current question's words are kept in a closure (needed to redraw on
// resize) and dropped as soon as clear() is called, which the pages do when
// the question's result arrives.
//
// Mode seam: the pages talk to the question only through this presenter
// would supply a presenter that plays the server's audio instead.

import { prefersReducedMotion, wordDelayMs, shouldAnimateText, TEXT_REVEAL_KINDS } from '../utilities/text-reveal.js';

/**
 * @param {object} options
 * @param {HTMLCanvasElement} options.canvas
 * @param {HTMLElement} options.wrap element whose width the text wraps to
 * @param {HTMLElement} [options.progress] bar whose width shows words read / total
 */
export function createCanvasPresenter ({ canvas, wrap, progress = null }) {
  const ctx = canvas.getContext('2d');
  let words = []; // { word, start, end, shown, instant }
  let expected = 0;
  let total = 0;
  let reading = false;
  let hidden = false;
  let frame = 0;
  let fontRequested = '';
  let readingSpeed = 50;
  let reduced = prefersReducedMotion();
  let kind = TEXT_REVEAL_KINDS.ANSWER;

  function readStyle () {
    const cs = window.getComputedStyle(canvas);
    const size = parseFloat(cs.fontSize) || 22;
    const lineHeight = parseFloat(cs.lineHeight) || size * 1.6;
    return {
      font: `${cs.fontStyle} ${cs.fontWeight} ${size}px ${cs.fontFamily}`,
      size,
      lineHeight,
      color: cs.color,
      accent: cs.getPropertyValue('--accent').trim() || cs.color,
      minLines: parseInt(cs.getPropertyValue('--min-lines'), 10) || 4
    };
  }

  function schedule () {
    if (!frame) frame = window.requestAnimationFrame(draw);
  }

  function updateShown (now) {
    let pending = false;
    for (const entry of words) {
      const length = entry.word.length;
      if (entry.instant || entry.shown >= length) continue;
      if (now >= entry.end) {
        entry.shown = length;
      } else if (now > entry.start && entry.end > entry.start) {
        const due = Math.floor(((now - entry.start) / (entry.end - entry.start)) * length);
        if (due > entry.shown) entry.shown = Math.min(length, due);
      }
      if (entry.shown < length) pending = true;
    }
    return pending;
  }

  function flushPending () {
    for (const entry of words) entry.shown = entry.word.length;
  }

  function draw () {
    if (frame) window.cancelAnimationFrame(frame);
    frame = 0;
    const now = performance.now();
    const pending = updateShown(now);
    const st = readStyle();
    if (document.fonts && fontRequested !== st.font) {
      fontRequested = st.font;
      document.fonts.load(st.font).then(schedule, () => {});
    }
    const width = Math.max(160, Math.floor(wrap.clientWidth));
    const dpr = window.devicePixelRatio || 1;

    ctx.font = st.font;
    const space = ctx.measureText(' ').width;
    const lines = [[]];
    let x = 0;
    // Wrap using full words so the line breaks stay fixed while text reveals.
    for (const entry of words) {
      const w = ctx.measureText(entry.word).width;
      if (x > 0 && x + w > width) {
        lines.push([]);
        x = 0;
      }
      lines[lines.length - 1].push({ entry, x });
      x += w + space;
    }

    const height = Math.ceil(Math.max(st.minLines, lines.length) * st.lineHeight + st.lineHeight * 0.25);
    const bw = Math.round(width * dpr);
    const bh = Math.round(height * dpr);
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
    }
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    if (progress) progress.style.width = total ? `${Math.min(100, (expected / total) * 100)}%` : '0%';
    if (hidden) return;

    ctx.font = st.font;
    ctx.textBaseline = 'middle';
    ctx.fillStyle = st.color;
    lines.forEach((line, i) => {
      const y = i * st.lineHeight + st.lineHeight / 2;
      for (const item of line) {
        const visible = reduced ? item.entry.word : item.entry.word.slice(0, item.entry.shown);
        ctx.fillText(visible, item.x, y);
      }
    });

    if (reading) {
      const lastLine = lines[lines.length - 1];
      const lastItem = lastLine[lastLine.length - 1];
      const lastVisible = lastItem ? (reduced ? lastItem.entry.word : lastItem.entry.word.slice(0, lastItem.entry.shown)) : '';
      const caretX = lastItem ? lastItem.x + ctx.measureText(lastVisible).width : 0;
      const y = (lines.length - 1) * st.lineHeight + st.lineHeight / 2;
      ctx.fillStyle = st.accent;
      ctx.fillRect(Math.min(caretX, width - 3), y - st.size * 0.55, 3, st.size * 1.1);
    }

    if (pending && !hidden) schedule();
  }

  return {
    begin (totalWords, speed, nextKind = TEXT_REVEAL_KINDS.ANSWER) {
      if (frame) window.cancelAnimationFrame(frame);
      frame = 0;
      words = [];
      expected = 0;
      total = Number(totalWords) || 0;
      reading = true;
      kind = nextKind;
      reduced = prefersReducedMotion();
      if (speed !== undefined && speed !== null && Number.isFinite(Number(speed))) {
        readingSpeed = Math.max(0, Math.min(100, Number(speed)));
      }
      schedule();
    },
    addWord (word, index, instant = false) {
      if (Number.isInteger(index)) {
        if (index < expected) return; // already have it (resent after a reconnect)
        if (index > expected) words.push({ word: '…', start: 0, end: 0, shown: 1, instant: true }); // missed some while disconnected
        expected = index + 1;
      } else {
        expected += 1;
      }
      const text = String(word ?? '');
      if (instant || !shouldAnimateText(kind, { reducedMotion: reduced })) {
        words.push({ word: text, start: 0, end: 0, shown: text.length, instant: true });
      } else {
        const now = performance.now();
        const last = words[words.length - 1];
        const start = Math.max(now, last && !last.instant ? last.end : now);
        const end = start + Math.max(1, wordDelayMs(text, readingSpeed));
        words.push({ word: text, start, end, shown: 0, instant: false });
      }
      schedule();
    },
    stopReading () {
      reading = false;
      flushPending();
      schedule();
    },
    /** Show the reading cursor again (team rooms: reading resumes after a wrong buzz). */
    resume () {
      if (!words.length && !total) return;
      reading = true;
      schedule();
    },
    clear () {
      if (frame) window.cancelAnimationFrame(frame);
      frame = 0;
      words = [];
      expected = 0;
      total = 0;
      reading = false;
      draw(); // synchronous: animation frames do not run in hidden tabs
    },
    setHidden (on) {
      hidden = on;
      if (on) draw();
      else schedule();
    },
    hasWords: () => words.length > 0,
    redraw: schedule
  };
}

/**
 * Redraw the presenter whenever its size, the theme or the fonts change.
 * @param {ReturnType<typeof createCanvasPresenter>} presenter
 * @param {HTMLElement} wrap
 */
export function keepPresenterFresh (presenter, wrap) {
  new window.ResizeObserver(() => presenter.redraw()).observe(wrap);
  window.addEventListener('resize', () => presenter.redraw());
  new window.MutationObserver(() => presenter.redraw())
    .observe(document.documentElement, { attributes: true, attributeFilter: ['data-color-theme'] });
  document.getElementById('custom-css')?.addEventListener('load', () => presenter.redraw());
  document.fonts?.addEventListener?.('loadingdone', () => presenter.redraw());
}
