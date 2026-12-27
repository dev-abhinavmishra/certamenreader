function escapeHTML (unsafe) {
  return unsafe?.replaceAll('&', '&amp;')?.replaceAll('<', '&lt;')?.replaceAll('>', '&gt;')?.replaceAll('"', '&quot;')?.replaceAll('\'', '&#039;');
}

function removeParentheses (string) {
  const original = String(string ?? '').replace(/\s+/g, ' ').trim();
  const cleaned = original.replace(/\[.*/, '').replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
  return cleaned || original;
}

function titleCase (name) {
  return name.replace(/-/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
}

// Render a Science Bowl answerline so the reveal is readable instead of a wall of
// braces and slashes. The raw form
//   Patriam {(Prō)Tegere / Dēfendere / Cūstōdīre / Tuērī / Servāre} Melius (Est) {Quam (Ex)Fugere // (Ex)Fugiendō} [Accept Equivalents]
// becomes
//   Patriam <em>(prō)tegere / dēfendere / cūstōdīre / tuērī / servāre</em>
//   Melius <small>(est)</small> <em>quam (ex)fugere / (ex)fugiendō</em>
//   <small>[Accept Equivalents]</small>
// directives are pulled into a muted suffix, brace alternatives are
// italicized, and optional parens are kept but muted.
function formatAnswerline (answerline) {
  if (answerline == null) return '';
  let s = String(answerline);

  const directives = [];
  s = s.replace(/\[([^\]]+)\]/g, (_, d) => {
    directives.push(d.trim());
    return '';
  });

  s = s.replace(/\{([^{}]+)\}/g, (_, inner) => {
    const alts = inner.split(/\/+/).map(x => x.trim()).filter(Boolean);
    return `<em>${alts.join(' / ')}</em>`;
  });

  s = s.replace(/\(([^)]+)\)/g, (_, content) =>
    `<small class="text-muted">(${content.trim()})</small>`);

  s = s.replace(/\s+/g, ' ').trim();

  if (directives.length > 0) {
    s += ` <small class="text-muted">[${directives.join('; ')}]</small>`;
  }

  return s;
}

/**
 * The answer to show after a question. When the question's answers are split
 * into a list, show the one the player matched (or the first) and then the
 * rest as "Other acceptable answers", keeping any [directives] printed on the
 * answerline.
 * @param {string} answerline
 * @param {string[]} [acceptedAnswers]
 * @param {number} [matchedIndex] which listed answer the player's answer matched
 */
function formatAnswerList (answerline, acceptedAnswers, matchedIndex) {
  const answers = (Array.isArray(acceptedAnswers) ? acceptedAnswers : []).filter(a => typeof a === 'string' && a.trim());
  if (answers.length <= 1) return formatAnswerline(answerline);
  const shown = Number.isInteger(matchedIndex) && answers[matchedIndex] ? matchedIndex : 0;
  const others = answers.filter((_, i) => i !== shown);
  const directives = String(answerline ?? '').match(/\[[^\]]+\]/g) ?? [];
  return formatAnswerline(answers[shown] + directives.join(' ')) +
    `<div class="small text-muted fw-normal">Other acceptable answers: ${others.map(formatAnswerline).join('; ')}</div>`;
}

// Stored question HTML, reduced to bare formatting tags so it can't run script.
// Use it wherever question text goes into innerHTML on a page with elevated
// rights (the admin pages): uploaded questions are user-written. The markup is
// parsed inside a <template>, which never runs scripts or loads images.
const SAFE_TAGS = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'SUB', 'SUP', 'BR', 'SMALL', 'SPAN']);
const DROP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'IFRAME', 'OBJECT', 'EMBED', 'svg', 'math']);
const ELEMENT_NODE = 1;
const TEXT_NODE = 3;

function sanitizeHTML (html) {
  const template = document.createElement('template');
  template.innerHTML = String(html ?? '');
  const clean = (parent) => {
    for (const node of [...parent.childNodes]) {
      if (node.nodeType === TEXT_NODE) continue;
      if (node.nodeType !== ELEMENT_NODE || DROP_TAGS.has(node.tagName)) {
        node.remove();
        continue;
      }
      clean(node);
      if (SAFE_TAGS.has(node.tagName)) {
        for (const attr of [...node.attributes]) node.removeAttribute(attr.name);
      } else {
        node.replaceWith(...node.childNodes); // keep the text, drop the tag
      }
    }
  };
  clean(template.content);
  return template.innerHTML;
}

// Split an official answerline into the main answer and the forms after
// ALSO ACCEPT / ACCEPT directives. The alternates are part of the official
// answer, but they are not part of the main answer shown in gameplay.
function splitOfficialAnswerline (answerline) {
  const raw = String(answerline ?? '');
  const alternates = [];
  const addForms = (text) => {
    for (const piece of String(text ?? '').split(/\s*;\s*|\s+or\s+|\s*\/\s*/i)) {
      const cleaned = piece.trim().replace(/^[:\s]+/, '').replace(/\s+/g, ' ');
      if (cleaned && !alternates.includes(cleaned)) alternates.push(cleaned);
    }
  };
  let main = raw.replace(/[\[(]\s*(?:also\s+accept|accept)\b[^\])]*[\])]/gi, (_, offset, whole) => {
    const inner = whole.slice(offset, offset + _?.length);
    const body = inner.replace(/^[\[(]\s*(?:also\s+accept|accept)\b\s*:?\s*/i, '').replace(/[\])]\s*$/, '');
    addForms(body);
    return ' ';
  });
  // A bare trailing "ALSO ACCEPT: …" / "ACCEPT: …" outside brackets.
  const tail = main.match(/(?:^|[;\s])(?:also\s+accept|accept)\s*:?\s+([\s\S]+)$/i);
  if (tail) {
    addForms(tail[1]);
    main = main.slice(0, tail.index);
  }
  main = main.replace(/\s+/g, ' ').trim();
  return { main: main || raw.trim(), alternates };
}

/** Format a gameplay reveal: main answer first, accepted alternates separately. */
function formatAnswerReveal (answerline, acceptedAnswers, matchedIndex) {
  const official = splitOfficialAnswerline(answerline);
  const answers = (Array.isArray(acceptedAnswers) ? acceptedAnswers : []).filter(a => typeof a === 'string' && a.trim());
  const extra = [];
  const addExtra = (value) => {
    const cleaned = String(value ?? '').trim();
    if (cleaned && !extra.includes(cleaned)) extra.push(cleaned);
  };
  for (const alt of official.alternates) addExtra(alt);

  let mainHtml;
  if (answers.length > 1) {
    const shown = Number.isInteger(matchedIndex) && answers[matchedIndex] ? matchedIndex : 0;
    const chosen = splitOfficialAnswerline(answers[shown]);
    for (const alt of chosen.alternates) addExtra(alt);
    const others = answers.filter((_, i) => i !== shown).map(splitOfficialAnswerline);
    for (const other of others) {
      for (const alt of other.alternates) addExtra(alt);
      addExtra(other.main);
    }
    mainHtml = formatAnswerline(chosen.main);
    if (extra.length > 0) {
      mainHtml += `<div class="answer-also-accepted small text-muted fw-normal">Other acceptable answers: ${extra.map(formatAnswerline).join('; ')}</div>`;
    }
    return mainHtml;
  }

  mainHtml = formatAnswerline(official.main);
  if (extra.length > 0) {
    mainHtml += `<div class="answer-also-accepted small text-muted fw-normal">Also accepted: ${extra.map(formatAnswerline).join('; ')}</div>`;
  }
  return mainHtml;
}

export {
  escapeHTML,
  formatAnswerline,
  formatAnswerList,
  formatAnswerReveal,
  splitOfficialAnswerline,
  removeParentheses,
  sanitizeHTML,
  titleCase
};
