// Smooth character-by-character text reveals.
//
// Every reveal uses one requestAnimationFrame loop. Each frame adds the number
// of characters that elapsed time allows, so speed stays steady on fast and
// slow machines. Text is changed through a text node (appendData) or existing
// text nodes; no per-character elements and no layout reads are needed.

export const TEXT_REVEAL_KINDS = Object.freeze({
  TOSSUP_QUESTION: 'tossup-question',
  BONUS_QUESTION: 'bonus-question',
  ANSWER: 'answer',
  REVEAL_ANSWER: 'reveal-answer',
  MCQ_ANSWER: 'mcq-answer',
  HISTORY: 'history'
});

/**
 * The one rule for the smooth letter-by-letter reveal: only toss-up question
 * text animates. Bonus text, answers, MCQ choices and history text render
 * instantly. Reduced motion always renders instantly.
 * @param {string} kind one of TEXT_REVEAL_KINDS
 * @param {{ reducedMotion?: boolean }} [options]
 * @returns {boolean}
 */
export function shouldAnimateText (kind, { reducedMotion = prefersReducedMotion() } = {}) {
  return !reducedMotion && kind === TEXT_REVEAL_KINDS.TOSSUP_QUESTION;
}

export function prefersReducedMotion () {
  return typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
}

/** A readable default pace for answer and one-shot text reveals. */
export function revealDurationMs (charCount, { min = 180, max = 1000, perChar = 12 } = {}) {
  return Math.min(max, Math.max(min, Math.round(Math.max(0, charCount) * perChar)));
}

/**
 * Delay between words in the room and tournament readers. This matches the
 * server formula so a smooth word reveal finishes on the server's schedule.
 */
export function wordDelayMs (word, readingSpeed = 50) {
  const text = String(word ?? '');
  const speed = Math.max(0, Math.min(100, Number(readingSpeed) || 0));
  let time = Math.log(Math.max(1, text.length)) + 1;
  if (
    (text.endsWith('.') && text.charCodeAt(text.length - 2) > 96 && text.charCodeAt(text.length - 2) < 123) ||
    text.slice(-2) === '.”' || text.slice(-2) === '!”' || text.slice(-2) === '?”'
  ) {
    time += 2;
  } else if (text.endsWith(',') || text.slice(-2) === ',”') {
    time += 0.75;
  }
  return time * 0.9 * (125 - speed);
}

const NOOP_CONTROLLER = { cancel () {}, finish () {} };

/**
 * Streaming character typer for text that arrives in pieces (room toss-ups).
 * Each piece gets its own duration; characters are added on the shared
 * requestAnimationFrame loop according to elapsed time.
 * @param {() => HTMLElement|null} getElement
 * @param {{ reducedMotion?: () => boolean }} [options]
 */
export function createStreamTyper (getElement, { reducedMotion = prefersReducedMotion } = {}) {
  let frame = 0;
  let node = null;
  let queue = [];
  let lastEnd = 0;

  function ensureNode () {
    const el = getElement?.();
    if (!el) return null;
    if (!node || node.parentNode !== el) {
      node = document.createTextNode('');
      el.appendChild(node);
    }
    return node;
  }

  function append (text) {
    if (!text) return;
    ensureNode()?.appendData(text);
  }

  function cancelFrame () {
    if (frame) window.cancelAnimationFrame(frame);
    frame = 0;
  }

  function flush () {
    cancelFrame();
    for (const segment of queue) {
      if (segment.shown < segment.text.length) {
        append(segment.text.slice(segment.shown));
        segment.shown = segment.text.length;
      }
    }
    queue = [];
    lastEnd = 0;
  }

  function tick (now) {
    frame = 0;
    let pending = false;
    while (queue.length > 0) {
      const segment = queue[0];
      const length = segment.text.length;
      let due = 0;
      if (now >= segment.end) due = length;
      else if (now > segment.start) due = Math.floor(((now - segment.start) / (segment.end - segment.start)) * length);
      if (due > segment.shown) {
        append(segment.text.slice(segment.shown, due));
        segment.shown = due;
      }
      if (segment.shown >= length) queue.shift();
      else {
        pending = true;
        break;
      }
    }
    if (pending) frame = window.requestAnimationFrame(tick);
    else lastEnd = 0;
  }

  function enqueue (text, { durationMs = 0, instant = false, kind = TEXT_REVEAL_KINDS.ANSWER } = {}) {
    const value = String(text ?? '');
    if (!value) return;
    if (instant || !(durationMs > 0) || !shouldAnimateText(kind, { reducedMotion: reducedMotion() })) {
      flush();
      append(value);
      return;
    }
    const now = performance.now();
    const start = Math.max(now, lastEnd);
    const end = start + durationMs;
    queue.push({ text: value, start, end, shown: 0 });
    lastEnd = end;
    if (!frame) frame = window.requestAnimationFrame(tick);
  }

  return {
    enqueue,
    reset () {
      cancelFrame();
      queue = [];
      lastEnd = 0;
      node = null;
    },
    flush,
    isActive: () => queue.length > 0 || Boolean(frame)
  };
}

function startSingleReveal (total, durationMs, onFrame, onDone) {
  let frame = 0;
  let done = false;
  let cancelled = false;
  let shown = 0;
  const ms = Math.max(1, durationMs);
  const start = performance.now();

  const finish = () => {
    if (cancelled || done) return;
    if (frame) window.cancelAnimationFrame(frame);
    frame = 0;
    if (shown < total) onFrame(shown, total);
    shown = total;
    done = true;
    onDone?.();
  };

  function tick (now) {
    frame = 0;
    if (cancelled || done) return;
    const due = Math.min(total, Math.max(0, Math.floor(((now - start) / ms) * total)));
    if (due > shown) {
      onFrame(shown, due);
      shown = due;
    }
    if (shown >= total) {
      done = true;
      onDone?.();
    } else {
      frame = window.requestAnimationFrame(tick);
    }
  }

  frame = window.requestAnimationFrame(tick);
  return {
    cancel () {
      if (frame) window.cancelAnimationFrame(frame);
      frame = 0;
      cancelled = true;
    },
    finish
  };
}

/**
 * Reveal plain text in one element. Animates only when the shared helper
 * allows it for this kind of text; otherwise the full text appears at once.
 * @param {HTMLElement|null} element
 * @param {string} text
 * @param {{ durationMs?: number, reducedMotion?: boolean, kind?: string, onDone?: () => void }} [options]
 */
export function revealPlainText (element, text, { durationMs, reducedMotion = prefersReducedMotion(), kind = TEXT_REVEAL_KINDS.ANSWER, onDone } = {}) {
  if (!element) return NOOP_CONTROLLER;
  const value = String(text ?? '');
  const total = value.length;
  const ms = durationMs ?? revealDurationMs(total);
  if (!shouldAnimateText(kind, { reducedMotion }) || !(ms > 0) || total === 0) {
    element.textContent = value;
    onDone?.();
    return NOOP_CONTROLLER;
  }
  const node = document.createTextNode('');
  element.replaceChildren(node);
  return startSingleReveal(
    total,
    ms,
    (from, to) => node.appendData(value.slice(from, to)),
    onDone
  );
}

/**
 * Reveal already-formatted HTML in one element. Animates only when the shared
 * helper allows it for this kind of text; otherwise the markup appears at once.
 * @param {HTMLElement|null} element
 * @param {string} html
 * @param {{ durationMs?: number, reducedMotion?: boolean, kind?: string, onDone?: () => void }} [options]
 */
export function revealHTML (element, html, { durationMs, reducedMotion = prefersReducedMotion(), kind = TEXT_REVEAL_KINDS.ANSWER, onDone } = {}) {
  if (!element) return NOOP_CONTROLLER;
  const value = String(html ?? '');
  element.innerHTML = value;
  if (!shouldAnimateText(kind, { reducedMotion })) {
    onDone?.();
    return NOOP_CONTROLLER;
  }
  const walker = document.createTreeWalker(element, 4); // NodeFilter.SHOW_TEXT
  const parts = [];
  let total = 0;
  let current = walker.nextNode();
  while (current) {
    const full = current.data;
    if (full.length > 0) {
      parts.push({ node: current, full, shown: 0 });
      total += full.length;
      current.data = '';
    }
    current = walker.nextNode();
  }
  if (total === 0) {
    onDone?.();
    return NOOP_CONTROLLER;
  }
  const ms = durationMs ?? revealDurationMs(total);

  function showThrough (due) {
    let remaining = due;
    for (const part of parts) {
      if (remaining <= part.shown) break;
      const upTo = Math.min(part.full.length, remaining);
      if (upTo > part.shown) {
        part.node.appendData(part.full.slice(part.shown, upTo));
        part.shown = upTo;
      }
      remaining -= upTo;
    }
  }

  return startSingleReveal(total, ms, (from, to) => showThrough(to), onDone);
}
