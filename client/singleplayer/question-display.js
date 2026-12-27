// Presentation helpers for the reader. Multiple-choice questions keep their
// full text in the database (for search, the bank and answer checking); the
// reader shows only the stem and puts the choices in a separate pickable list.

import { splitMultipleChoice } from '../utilities/science-bowl-rules.js';

/**
 * Work out what the reader should display for one question.
 * @param {string} question   raw question (may contain HTML)
 * @param {string} [sanitized] plain-text version used for reading aloud
 * @returns {{stem: string, stemText: string, choices: {letter: string, text: string}[]}}
 */
export function presentQuestion (question, sanitized) {
  const raw = String(question ?? '');
  const plain = String(sanitized ?? '');
  const rawParts = splitMultipleChoice(raw);
  if (rawParts.choices.length === 0) {
    return { stem: raw, stemText: plain || raw, choices: [] };
  }
  const plainParts = splitMultipleChoice(plain || raw);
  return {
    stem: rawParts.stem || raw,
    stemText: plainParts.choices.length > 0 ? plainParts.stem : rawParts.stem,
    choices: rawParts.choices
  };
}

/**
 * Number of words from the full question that belong to its displayed stem.
 * The reader still paces itself through the whole question (choices included)
 * so lockout timing is unchanged, but only these leading words are typed out.
 * Falls back to the whole text if the stem is not a word prefix of the full
 * question, so no content is ever lost.
 * @param {string} fullText
 * @param {string} stemText
 * @returns {number}
 */
export function stemWordCount (fullText, stemText) {
  const words = String(fullText ?? '').split(' ').filter(Boolean);
  const stemWords = String(stemText ?? '').split(' ').filter(Boolean);
  let count = 0;
  while (count < stemWords.length && words[count] === stemWords[count]) count++;
  return count === stemWords.length ? count : words.length;
}

/**
 * Fill a container with pickable choice buttons. Hides the container when
 * there are no choices.
 * @param {HTMLElement|null} container
 * @param {{letter: string, text: string}[]} choices
 * @param {{enabled?: boolean, onPick?: (letter: string, choice: object) => void, charsShown?: (number|null)[]}} [options]
 */
export function renderChoiceButtons (container, choices, { enabled = true, onPick, visibleCount, charsShown } = {}) {
  if (!container) return;
  container.replaceChildren();
  const list = Array.isArray(choices) ? choices : [];
  const visible = Number.isInteger(visibleCount)
    ? Math.max(0, Math.min(visibleCount, list.length))
    : list.length;
  container.hidden = visible === 0;
  list.slice(0, visible).forEach((choice, index) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'buzz-choice mc-choice';
    btn.dataset.letter = choice.letter;
    btn.disabled = !enabled;
    btn.setAttribute('aria-label', `Choice ${choice.letter}: ${choice.text}`);
    const letter = document.createElement('b');
    letter.textContent = choice.letter;
    const text = document.createElement('span');
    const shown = charsShown?.[index];
    text.textContent = Number.isInteger(shown) ? choice.text.slice(0, shown) : choice.text;
    btn.append(letter, text);
    btn.addEventListener('click', () => {
      if (!btn.disabled) onPick?.(choice.letter, choice);
    });
    container.appendChild(btn);
  });
}

/** Enable or disable every choice button in a list without rebuilding it. */
export function setChoiceButtonsEnabled (container, enabled) {
  if (!container) return;
  for (const btn of container.querySelectorAll('.mc-choice')) btn.disabled = !enabled;
}

/**
 * Own the state of one choice list: which choices are showing and whether
 * they can be picked right now. The reader uses one for toss-ups and one for
 * bonuses, so the answer buttons and their state have a single owner.
 * @param {HTMLElement|null} container
 * @param {{onPick?: (letter: string, choice: object) => void}} [options]
 */
export function createChoiceList (container, { onPick } = {}) {
  let choices = [];
  let enabled = false;
  let visibleCount = 0;
  let charsShown = [];

  function render () {
    renderChoiceButtons(container, choices, {
      enabled: enabled && choices.length > 0,
      visibleCount,
      charsShown,
      onPick: (letter, choice) => {
        if (enabled) onPick?.(letter, choice);
      }
    });
  }

  return {
    set (nextChoices, nextEnabled = enabled, { visibleCount: nextVisible } = {}) {
      choices = Array.isArray(nextChoices) ? nextChoices : [];
      enabled = Boolean(nextEnabled);
      visibleCount = Number.isInteger(nextVisible)
        ? Math.max(0, Math.min(nextVisible, choices.length))
        : choices.length;
      charsShown = choices.map(choice => choice.text.length);
      render();
    },
    setEnabled (value) {
      enabled = Boolean(value);
      setChoiceButtonsEnabled(container, enabled && visibleCount > 0);
    },
    setVisibleCount (value) {
      const next = Number.isInteger(value)
        ? Math.max(0, Math.min(value, choices.length))
        : choices.length;
      if (next === visibleCount) return;
      visibleCount = next;
      render();
    },
    /** Show only part of one choice's text. Pass its full length to finish. */
    setChoiceChars (index, count) {
      const choice = choices[index];
      if (!choice) return;
      const next = Math.max(0, Math.min(Number.isFinite(count) ? Math.floor(count) : choice.text.length, choice.text.length));
      if (charsShown[index] === next) return;
      charsShown[index] = next;
      const span = container?.querySelector(`.mc-choice[data-letter="${choice.letter}"] span`);
      if (span) span.textContent = choice.text.slice(0, next);
    },
    isChoiceShown (index) {
      const choice = choices[index];
      if (!choice) return false;
      return (charsShown[index] ?? choice.text.length) >= choice.text.length;
    },
    clear () {
      choices = [];
      enabled = false;
      visibleCount = 0;
      charsShown = [];
      render();
    },
    get choices () {
      return choices.slice();
    },
    get visibleCount () {
      return visibleCount;
    }
  };
}

/**
 * Word counts (out of the full question) at which each choice finishes being
 * read. The reader uses these to reveal W/X/Y/Z one by one as it reads, so a
 * choice is not visible or pickable before its words have been read.
 * @param {string} fullText
 * @param {{letter: string, text: string}[]} choices
 * @returns {number[]}
 */
export function choiceRevealWordCounts (fullText, choices) {
  const text = String(fullText ?? '');
  const list = Array.isArray(choices) ? choices : [];
  if (list.length === 0) return [];
  const markers = [];
  for (const letter of ['W', 'X', 'Y', 'Z']) {
    const re = new RegExp(`\\(\\s*${letter}\\.?\\s*\\)|(?<![A-Za-z0-9])${letter}\\)`);
    const match = re.exec(text);
    if (match) markers.push({ letter, start: match.index });
  }
  markers.sort((a, b) => a.start - b.start);
  if (markers.length < list.length) return list.map(() => text.split(' ').filter(Boolean).length);
  // Reveal each choice when its letter marker is read, not before it.
  const wordCounts = markers.map(marker =>
    text.slice(0, marker.start).split(' ').filter(Boolean).length + 1
  );
  const total = text.split(' ').filter(Boolean).length;
  return list.map((_, i) => i < wordCounts.length ? Math.min(wordCounts[i], total) : total);
}
