// Splits a question into its clues, so each can be given a source. Same rules as
// the clue splitter behind PP difficulty (lib/clue-text.js on
// feature/pp-clue-difficulty); once both are on master, keep one copy.

import { createHash } from 'crypto';
import { stemmer } from 'stemmer';

const STOP = new Set((
  'a an the and or nor but if of in on at by to from for with without into onto upon over under between among against during after before ' +
  'about as than then so such that this these those there here it its he him his she her hers they them their theirs we us our you your i me my ' +
  'who whom whose what which when where why how whether while because although though until since once also only just both either neither not no ' +
  'is are was were be been being am do does did done have has had having can could may might must shall should will would ' +
  'one two three first second other another same own each every all any some many most more much very too ' +
  'name give identify tell please according known called named said say says described describe mentioned following answer question word words ' +
  'man woman person figure character people work author poet writer emperor king queen god goddess hero roman greek latin english mean means meaning ' +
  'translate translation sentence listen carefully passage read twice will shall using use used term phrase refer refers derived derive derivative ' +
  'st nd rd th bc ad bce ce'
).split(' '));

/** Lowercase, no macrons or accents, i for j and u for v, so spellings of one word agree. */
export function normalizeWord (word) {
  return String(word ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/æ/g, 'ae').replace(/œ/g, 'oe').replace(/j/g, 'i').replace(/v/g, 'u')
    .replace(/[^\p{L}\p{N}]/gu, '');
}

const NORMAL_STOP = new Set([...STOP].map(normalizeWord));

/** Words of a text with their character positions: { raw, norm, stem, start, end, stop }. */
export function wordsOf (text) {
  const out = [];
  for (const m of String(text ?? '').matchAll(/[\p{L}\p{M}\p{N}]+(?:['’](?!s\b)[\p{L}\p{M}]+)*/gu)) {
    const norm = normalizeWord(m[0]);
    if (!norm) continue;
    out.push({
      raw: m[0],
      norm,
      stem: stemmer(norm),
      start: m.index,
      end: m.index + m[0].length,
      stop: NORMAL_STOP.has(norm) || (norm.length === 1 && !/\d/.test(norm))
    });
  }
  return out;
}

/** The distinct content-word stems of a text. */
export function termsOf (text) {
  return new Set(wordsOf(text).filter(w => !w.stop).map(w => w.stem));
}

// A new clue starts after a sentence end or a comma-like break, or at a word
// that opens a new statement about the answer.
const HARD_BREAK = /[.?!;:](?=["”’')\]]*\s)|\n|--|—/g;
const SOFT_BREAK = /,(?=["”’']?\s)|\s(?=(?:who|whom|whose|which|when|where|after|before|because|while|although|though|until|and|but|by whom|in which|for whom)\s)/gi;
const ABBREVIATION = /(?:^|[\s(])(?:[A-Z]|[A-Z][a-z]{0,2}|b\.c|a\.d|etc|cf|i\.e|e\.g)\.$/;

/**
 * Split a question into clues: [{ start, end, terms }] in reading order.
 * Breaks that would leave a clue carrying little information are ignored:
 * the pieces are joined until each holds at least `minWeight`.
 */
export function splitClues (text, weightOf, minWeight = 7) {
  const s = String(text ?? '');
  const cuts = new Set();
  for (const m of s.matchAll(HARD_BREAK)) {
    if (m[0] === '.' && ABBREVIATION.test(s.slice(Math.max(0, m.index - 6), m.index + 1))) continue;
    cuts.add(m.index + 1);
  }
  for (const m of s.matchAll(SOFT_BREAK)) cuts.add(m.index + 1);
  const edges = [...cuts].filter(c => c < s.length).sort((a, b) => a - b).concat(s.length);

  const words = wordsOf(s);
  const clues = [];
  let start = 0;
  let w = 0;
  let terms = new Set();
  let weight = 0;
  for (const edge of edges) {
    for (; w < words.length && words[w].start < edge; w++) {
      if (words[w].stop || terms.has(words[w].stem)) continue;
      terms.add(words[w].stem);
      weight += weightOf(words[w].stem);
    }
    if (weight >= minWeight) {
      clues.push({ start, end: edge, terms });
      start = edge;
      terms = new Set();
      weight = 0;
    }
  }
  if (start < s.length) {
    if (clues.length && terms.size === 0) clues[clues.length - 1].end = s.length;
    else if (clues.length && weight < minWeight / 2) {
      const last = clues[clues.length - 1];
      last.end = s.length;
      for (const t of terms) last.terms.add(t);
    } else clues.push({ start, end: s.length, terms });
  }
  return clues;
}

/** Short fingerprint of a question's text, to tell when it was corrected since. */
export function textHash (text) {
  return createHash('sha1').update(String(text ?? '')).digest('base64url').slice(0, 12);
}
