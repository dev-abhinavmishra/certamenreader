// Draws a tournament question onto a <canvas>, one word at a time.
//
// Used by the individual round screen (play.js) and the team room (room.js).
//
// The question is drawn onto a <canvas> instead of being put in the DOM as
// text. Text nodes, even under user-select: none, are still reachable by
// "select all + copy" in some browsers, by copy-page-text / reader mode /
// translation / read-aloud features, by the find bar, and by any extension
// that reads the DOM. Pixels on a canvas are reachable by none of those
// without OCR. The costs, and why they are acceptable here:
//   - Screen readers cannot read it. That is inherent: any text exposed to
//     assistive technology is exposed to every extension as well. Phase,
//     timers and results are still announced through a live region; a player
//     who needs the question read aloud needs an organizer accommodation, or
//     the voice mode once it exists.
//   - Sharpness: the backing store is sized by devicePixelRatio and the text
//     is re-laid out on resize, zoom and theme change, so it is as crisp as
//     DOM text on high-DPI screens. Font, size and colour come from the
//     canvas element's computed CSS.
//   - Layout: a greedy word wrap replaces the browser's line breaking, which
//     is fine for prose that arrives one word at a time.
// The current question's words are kept in a closure (needed to redraw on
// resize) and dropped as soon as clear() is called, which the pages do when
// the question's result arrives.
//
// Mode seam: the pages talk to the question only through this presenter
// (begin / addWord / stopReading / resume / clear / setHidden). A voice round
// would supply a presenter that plays the server's audio instead.

/**
 * @param {object} options
 * @param {HTMLCanvasElement} options.canvas
 * @param {HTMLElement} options.wrap element whose width the text wraps to
 * @param {HTMLElement} [options.progress] bar whose width shows words read / total
 */
export function createCanvasPresenter ({ canvas, wrap, progress = null }) {
  const ctx = canvas.getContext('2d');
  let words = [];
  let expected = 0;
  let total = 0;
  let reading = false;
  let hidden = false;
  let frame = 0;
  let fontRequested = '';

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

  function draw () {
    if (frame) window.cancelAnimationFrame(frame);
    frame = 0;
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
    for (const word of words) {
      const w = ctx.measureText(word).width;
      if (x > 0 && x + w > width) {
        lines.push([]);
        x = 0;
      }
      lines[lines.length - 1].push({ word, x });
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
      for (const item of line) ctx.fillText(item.word, item.x, y);
    });

    if (reading) {
      const y = (lines.length - 1) * st.lineHeight + st.lineHeight / 2;
      ctx.fillStyle = st.accent;
      ctx.fillRect(Math.min(x, width - 3), y - st.size * 0.55, 3, st.size * 1.1);
    }
  }

  return {
    begin (totalWords) {
      words = [];
      expected = 0;
      total = Number(totalWords) || 0;
      reading = true;
      schedule();
    },
    addWord (word, index) {
      if (Number.isInteger(index)) {
        if (index < expected) return; // already have it (resent after a reconnect)
        if (index > expected) words.push('…'); // missed some while disconnected
        expected = index + 1;
      } else {
        expected += 1;
      }
      words.push(word);
      schedule();
    },
    stopReading () {
      reading = false;
      schedule();
    },
    /** Show the reading cursor again (team rooms: reading resumes after a wrong buzz). */
    resume () {
      if (!words.length && !total) return;
      reading = true;
      schedule();
    },
    clear () {
      words = [];
      expected = 0;
      total = 0;
      reading = false;
      draw(); // synchronous: animation frames do not run in hidden tabs
    },
    setHidden (on) {
      hidden = on;
      draw();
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
