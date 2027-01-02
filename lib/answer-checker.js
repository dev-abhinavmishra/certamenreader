import qbCheckAnswer from 'qb-answer-checker';
import { distance } from 'damerau-levenshtein-js';
import numberToWords from 'number-to-words';

const { toWords } = numberToWords;

// Strip combining marks (including macrons), lowercase, drop HTML, normalize
// quotes/dashes. Mirrors the prefix of qb-answer-checker's normalize so macron
// handling stays identical between the two paths.
function stripDiacritics (s) {
  return s
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/<\/?[^>]+>/g, '')
    .replace(/[“”„‟❝❞"]/g, '"')
    .replace(/[‘’‚‛]/g, '\'')
    .replace(/\p{Pd}/gu, '-');
}

// Canonicalize numbers so "25", "twenty-five", and "twenty five" all compare
// equal. Strip diacritics/HTML, then turn every standalone integer into its
// word form and flatten hyphens + commas to spaces — so the digit form, the
// hyphenated word form ("twenty-five"), and the spaced word form ("twenty
// five") collapse to the same token sequence. qb-answer-checker only emits the
// hyphenated form, which silently fails when a user types the words separated
// by a space; this closes that gap. Used purely as an additive accept path, so
// it can only turn a number-spelling mismatch into an accept — never a reject.
function numericKey (s) {
  return stripDiacritics(s)
    .replace(/-/g, ' ')
    .split(/\s+/)
    .map(t => (/^\d{1,7}$/.test(t) ? toWords(parseInt(t, 10)) : t))
    .join(' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Fold Latin/Greek transliteration variants of a name onto one spelling so the
// equivalent forms classicists accept interchangeably compare equal:
//   k↔c (Herakles/Heracles), ae/oe↔e (Caesar/Cesar, Phoebe/Phebe), y↔i
//   (Dionysus/Dionisus), j↔i & v↔u (Julius/Iulius, Verus/Uerus), ph↔f, Greek
//   -os↔Latin -us (Cronos/Cronus), and doubled↔single consonants
//   (Hippolytus/Hipolytus). Operates on the already-lowercased, diacritic- and
//   punctuation-stripped output of numericKey. Like numericKey it is only used
//   on an additive whole-string accept path, so collapsing these distinctions
//   cannot conflate genuinely different answers (e.g. Marius vs Marcus stay
//   distinct) into a false accept.
function translitNormalize (s) {
  return s
    .replace(/ph/g, 'f')
    .replace(/ae/g, 'e')
    .replace(/oe/g, 'e')
    .replace(/j/g, 'i')
    .replace(/v/g, 'u')
    .replace(/k/g, 'c')
    .replace(/y/g, 'i')
    .replace(/os\b/g, 'us')
    .replace(/(\p{L})\1/gu, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

// Combined equivalence key: number canonicalization + transliteration folding.
const equivalenceKey = s => translitNormalize(numericKey(s));

// Tokenize for sentence matching: keep order (no sort), drop punctuation.
function sentenceTokens (s) {
  return stripDiacritics(s)
    .replace(/[^\p{L}\p{N}\s']/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function wordCount (s) {
  return s.split(/\s+/).filter(Boolean).length;
}

// Drop [directives] but keep everything else for downstream brace/paren passes.
function mainSection (answerline) {
  return answerline
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// {A / B // C} encodes inline alternatives in Certamen-style translation
// answerlines. Expand each brace block by emitting every alternative; if the
// answerline contains multiple braces, take the cartesian product so all
// combinations are produced as separate candidate sentences. Both '/' and '//'
// are treated as alternative separators inside braces.
function expandBraces (s) {
  const m = s.match(/\{([^{}]+)\}/);
  if (!m) return [s];
  const before = s.slice(0, m.index);
  const after = s.slice(m.index + m[0].length);
  const alts = m[1].split(/\/+/).map(x => x.trim()).filter(Boolean);
  const tails = expandBraces(after);
  const out = [];
  for (const alt of alts) {
    for (const tail of tails) {
      out.push(before + alt + tail);
    }
  }
  return out;
}

// Expand every (Optional) chunk into both "included" and "excluded" variants.
// Directive parens (prompt/reject/accept/etc.) are stripped, not optionalized.
// Handles both standalone "(Battle Of) Caudine Forks" and prefix-attached
// "(Prō)Tegere" — the regex match preserves whitespace either way.
function expandParens (s) {
  const m = s.match(/\(([^)]+)\)/);
  if (!m) return [s];
  const content = m[1].trim();
  const before = s.slice(0, m.index);
  const after = s.slice(m.index + m[0].length);
  if (/^(prompt|reject|accept|anti-?prompt|on)\b/i.test(content)) {
    return expandParens((before + after).replace(/\s+/g, ' '));
  }
  const withSrc = (before + content + after).replace(/\s+/g, ' ');
  const withoutSrc = (before + after).replace(/\s+/g, ' ');
  return [...expandParens(withSrc), ...expandParens(withoutSrc)];
}

// "Sentence-shape" = 4+ words that aren't dominated by commas. We use this to
// decide whether to take the strict ordered-token path. Comma-dominated lines
// like "Calliope, Clio, Euterpe, ..." are lists, not prose.
function isSentenceShape (alt) {
  const words = wordCount(alt);
  if (words < 4) return false;
  const commas = (alt.match(/,/g) || []).length;
  if (commas * 2 >= words) return false;
  return true;
}

// The answerline read as whole answers in which each single slash chooses
// between neighbouring words: "Māter verētur/timet/metuit nē fīlius dē/ex
// arbore ceciderit" becomes "Māter {verētur / timet / metuit} nē fīlius
// {dē / ex} arbore ceciderit", which expandBraces substitutes in place.
// Splitting on every '/' (the legacy reading) instead yields fragments like
// "Māter verētur". A double slash separates whole answers, or sometimes
// parts that must all be given ("Constantine // Constantius II // Constans"),
// so the line with every '//' piece included is a reading too.
function wordSlashReadings (main) {
  // Brace groups already mark their choices (and may hold a '//' of their
  // own), so set them aside while the slashes outside them are read.
  const groups = [];
  const masked = main.replace(/\{[^{}]*\}/g, group => `\uE000${groups.push(group) - 1}\uE000`);
  if (/[{}]/.test(masked)) return [];
  const pieces = masked.split(/\s*\/\/\s*/);
  if (pieces.length > 1) pieces.push(pieces.join(' '));
  return pieces.map(bindPiece).filter(Boolean)
    .map(reading => reading.replace(/\uE000(\d+)\uE000/g, (_, i) => groups[i]));
}

function bindPiece (main) {
  // Leave slashes inside parentheses ("multa (/multās rēs)") as they are.
  if (!main.includes('/') || /\([^)]*\/[^)]*\)/.test(main)) return main;
  const tokens = main.replace(/\s*\/+\s*/g, ' / ').split(/\s+/).filter(Boolean);
  const out = [];
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i] === '/' && out.length && i + 1 < tokens.length) {
      const prev = out.pop();
      const choices = prev.startsWith('{') ? prev.slice(1, -1).split(' / ') : [prev];
      choices.push(tokens[++i]);
      out.push(`{${choices.join(' / ')}}`);
    } else if (tokens[i] !== '/') {
      out.push(tokens[i]);
    }
  }
  // Too many combinations to expand: no whole-answer reading.
  const combinations = out.reduce((n, t) => n * (t.startsWith('{') ? t.split(' / ').length : 1), 1);
  return combinations > 256 ? null : out.join(' ');
}

// Split the main section into the candidate alternatives the user could type.
//
// Three transformations, in order:
//   1. '/' always means "or" in this corpus (Latin/English equivalents, verb
//      endings, alternate titles). Split it.
//   2. ',' splits to alternatives ONLY when every comma-piece is short. Long
//      pieces signal real sentence punctuation ("Sī mīlitēs ..., vīcissēmus").
//   3. Last-word substitution: a sentence alt followed by a bare 1-word alt
//      almost always means "same sentence, alternate final word" (Latin verb
//      endings). Synthesize the expanded sentence so both forms are matched
//      via the sentence path.
function expandAlternatives (main) {
  const slashParts = main.split('/').map(s => s.trim()).filter(Boolean);

  const afterCommas = [];
  for (const part of slashParts) {
    const pieces = part.split(',').map(s => s.trim()).filter(Boolean);
    const hasLongPiece = pieces.some(p => wordCount(p) >= 4);
    if (pieces.length > 1 && !hasLongPiece) {
      afterCommas.push(...pieces);
    } else {
      afterCommas.push(part);
    }
  }

  const sentenceAlt = afterCommas.find(isSentenceShape);
  if (!sentenceAlt) return afterCommas;

  const sentenceWords = sentenceAlt.split(/\s+/).filter(Boolean);
  return afterCommas.map(alt => {
    if (alt === sentenceAlt) return alt;
    if (wordCount(alt) !== 1) return alt;
    return [...sentenceWords.slice(0, -1), alt.trim()].join(' ');
  });
}

// Strict per-token match: macron-stripped, no stemming, ≤1 edit only for long
// tokens (≥7 chars). Short Latin words like "vir", "amat", "amant" must match
// exactly so we don't conflate forms across conjugation.
function tokenMatches (ansTok, userTok) {
  if (ansTok === userTok) return true;
  if (ansTok.length < 7) return false;
  return distance(ansTok, userTok) <= 1;
}

// Set-cover match: every answer token must appear somewhere in the user
// input, but order is not enforced. Latin word order is grammatically free —
// case morphology carries the role English would carry with position — so a
// translation like "melius est patriam defendere quam fugere" must match
// "patriam defendere melius est quam fugere". Strict per-token equality
// (preserving case endings) still prevents word-salad false positives: hitting
// 5+ exact Latin tokens by accident is vanishingly rare.
function sentenceMatch (ansTokens, userTokens) {
  if (ansTokens.length === 0) return false;
  const used = new Array(userTokens.length).fill(false);
  for (const ansTok of ansTokens) {
    let found = false;
    for (let i = 0; i < userTokens.length; i++) {
      if (used[i]) continue;
      if (tokenMatches(ansTok, userTokens[i])) {
        used[i] = true;
        found = true;
        break;
      }
    }
    if (!found) return false;
  }
  return true;
}

// Words that open a new Latin clause, besides punctuation.
const CLAUSE_OPENERS = new Set(['ut', 'ne', 'cum', 'si', 'nisi', 'quod', 'quia', 'dum', 'postquam',
  'antequam', 'priusquam', 'quamquam', 'etsi', 'ubi', 'quam']);

// A candidate's tokens grouped by clause: split at , ; : and before a
// subordinating conjunction.
function clauseTokens (candidate) {
  const clauses = [];
  for (const part of candidate.split(/[,;:]/)) {
    let current = [];
    for (const tok of sentenceTokens(part)) {
      if (CLAUSE_OPENERS.has(tok) && current.length) {
        clauses.push(current);
        current = [];
      }
      current.push(tok);
    }
    if (current.length) clauses.push(current);
  }
  return clauses;
}

function permutations (items) {
  if (items.length <= 1) return [items];
  return items.flatMap((item, i) =>
    permutations([...items.slice(0, i), ...items.slice(i + 1)]).map(rest => [item, ...rest]));
}

// Word order is free within a clause, but a clause's words must stay together:
// the user's tokens split into consecutive runs, one per clause (clauses in any
// order), each run holding all of its clause's words plus at most one extra.
function clauseMatch (candidate, userTokens) {
  const clauses = clauseTokens(candidate);
  if (clauses.length <= 1 || clauses.length > 5) {
    return sentenceMatch(clauses.flat(), userTokens);
  }
  const fits = (order, pos) => {
    if (order.length === 0) return pos === userTokens.length;
    const [clause, ...rest] = order;
    for (const len of [clause.length, clause.length + 1]) {
      if (pos + len > userTokens.length) break;
      if (sentenceMatch(clause, userTokens.slice(pos, pos + len)) && fits(rest, pos + len)) return true;
    }
    return false;
  };
  return permutations(clauses).some(order => fits(order, 0));
}

// English words a Language answer can leave out ("to hate" / "hate").
const OPTIONAL_WORDS = new Set(['to', 'the', 'a', 'an']);

// Language questions ask for exact forms, so a short answer ("Ablative of
// Separation", "Vestrārum Celerium Bovum") needs every word, in any order,
// with at most one extra. Returns 'accept', 'partial' (some words of the
// answer and nothing else), or null.
function shortFormMatch (candidate, userTokens) {
  const required = sentenceTokens(candidate).filter(t => !OPTIONAL_WORDS.has(t));
  if (required.length === 0) return null;
  const typed = userTokens.filter(t => !OPTIONAL_WORDS.has(t));
  if (sentenceMatch(required, typed) && typed.length <= required.length + 1) return 'accept';
  if (typed.length > 0 && sentenceMatch(typed, required)) return 'partial';
  return null;
}

// The mark between a word and its meaning in "Tollo – Lift; Tolero – Endure":
// a dash, '=', ':', or 'means'. A hyphen counts only with a space after it,
// so "sister-in-law" and "(she-)wolf" stay whole. 'means' after 'of' or 'by'
// is the grammar term ("Ablative of Means"), not the mark.
const PAIR_MARK = /\s*(?:-{2,}|[–—=:]|-(?=\s)|(?<!\b(?:of|by))\s+means(?=\s))\s*/iu;

// Words that only join the parts of a pair answer ("volo to fly and volo to want").
const PAIR_FILLER = new Set(['to', 'the', 'a', 'an', 'and', 'or', 'i', 'is', 'means', 'meaning', 'vs', 'versus', 'respectively']);

const pairTokens = s => sentenceTokens(s).filter(t => !PAIR_FILLER.has(t));

// A word or phrase that isn't a word from the question: "Ans", "Note", "Do not accept", "Two of".
const NOT_A_HEAD = /\b(?:ans|answer|note|accept|prompt|reject|read|reveal|do not|must|any|(?:one|two|three|four) of)\b/i;

// Questions that pair words with meanings: "Differentiate in meaning between…",
// "From what Latin word, with what meaning, do we derive…".
const PAIR_QUESTION = /differentiat|distinguish|deriv|\broot|\bmean|\bcom(?:e|es|ing) from|\borigin/i;
const DERIVATION = /deriv|\broot|\bcom(?:e|es|ing) from|\borigin/i;

// "Give the Latin and English for the motto of Kansas", "What Latin phrase
// with what English meaning describes…": both halves are asked for. (A
// derivation question asks "with what meaning" too, but either half counts there.)
const WITH_WHAT_MEANING = /\bwith what (?:English )?meaning/i;
const BOTH_ASKED = /\bLatin\b(?:\s+\S+){0,6}?\s+and\s+(?:the\s+|its\s+|an?\s+)?English\b|\bEnglish\b(?:\s+\S+){0,6}?\s+and\s+(?:the\s+|its\s+)?Latin\b/i;

// Read a Language answerline that pairs each Latin word with its meaning, or
// each English derivative with its Latin root: "Tollo – Lift; Tolero –
// Endure", "Ars = art, skill artus = joint", "volo, volare: to fly, volo,
// velle: to want", "Vestigium, Footstep; Vestimentum, Clothing". Returns the
// [word, meaning] pairs, or null when the answerline isn't shaped that way.
//
// The text between two marks holds one meaning and the next word. Words are
// short, and later ones have as many words as the first ("volo, velle" after
// "volo, volare"), so the next word is that many words from the end, cut back
// to whatever follows a ';', '/', '|', '&' or 'and' among them.
function answerPairs (answerline) {
  const groups = [];
  const masked = answerline
    .replace(/<br\s*\/?>/gi, ' ; ')
    .replace(/<\/?[^>]+>/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/[\r\n]+/g, ' ; ')
    .replace(/\{[^{}]*\}|\([^()]*\)/g, group => `${groups.push(group) - 1}`)
    .replace(/\s+/g, ' ')
    .trim();
  if (/[{}()]/.test(masked)) return null;
  const unmask = s => s.replace(/(\d+)/g, (_, i) => groups[i]);
  const clean = s => s.replace(/^(?:[\s;,|&/.]|and\b)+|(?:[\s;,|&/.]|\band)+$/gi, '');

  let pairs;
  const segments = masked.split(PAIR_MARK);
  if (segments.length >= 2) {
    if (segments.length > 7) return null;
    const headWords = wordCount(segments[0]);
    if (headWords > 4) return null;
    pairs = [];
    let head = segments[0];
    for (let i = 1; i < segments.length; i++) {
      let meaning = segments[i];
      let next = null;
      if (i < segments.length - 1) {
        const words = meaning.split(' ');
        const n = Math.min(headWords, words.length - 1);
        if (n < 1) return null;
        let tail = words.slice(-n).join(' ');
        const cut = tail.match(/^.*(?:[;|&/]|\band\b)\s*/i);
        if (cut) tail = tail.slice(cut[0].length);
        next = tail;
        meaning = words.join(' ').slice(0, -tail.length);
      }
      pairs.push([head, meaning]);
      head = next;
    }
  } else {
    // No mark: "Vestigium, Footstep; Vestimentum, Clothing", one comma per item.
    const items = masked.split(/\s*;\s*/).filter(Boolean);
    if (items.length < 2 || !items.every(item => (item.match(/,/g) || []).length === 1)) return null;
    pairs = items.map(item => item.split(','));
  }

  pairs = pairs.map(([head, meaning]) => [clean(head), clean(meaning)]);
  if (pairs.some(([head, meaning]) => !head || !meaning || wordCount(head) > 4 || NOT_A_HEAD.test(unmask(head)))) return null;
  return pairs.map(([head, meaning]) => [unmask(head), unmask(meaning)]);
}

// Every way of giving one side of a pair, as token lists. A word's choices are
// split on '/'; a meaning's on ',' too ("Beautiful, Handsome": either will do).
function sideForms (side, isMeaning) {
  const out = [];
  for (const braced of expandBraces(side)) {
    for (const form of expandParens(braced)) {
      for (const piece of form.split(isMeaning ? /\s*[,/;]+\s*/ : /\s*\/+\s*/)) {
        const tokens = pairTokens(piece);
        if (tokens.length) out.push(tokens);
      }
    }
  }
  return out;
}

// A word–meaning answerline is answered by giving, for each pair, the word,
// its meaning, or both: "lift, endure", "tollo, tolero" and "tollo lift,
// tolero endure" all answer "Tollo – Lift; Tolero – Endure". Each pair's part
// of the answer must be a run of its own words. Meanings alone must come in
// the answerline's order ("respectively"); pairs that each name their word
// may come in any order.
//
// With the question's text: a side the question already gives (the Latin
// words in "Differentiate in meaning between tollo and tolero") doesn't count
// on its own, so typing the question back gets no credit; a question that
// asks for the Latin and the English needs both; and a question that isn't
// about meanings or derivations ("What 2015 film might the Romans call…",
// answer "Star Wars: The Force Awakens") isn't read as pairs at all.
function pairMatch (answerline, givenAnswer, question) {
  const hasQuestion = typeof question === 'string' && question.trim() !== '';
  const bothAsked = hasQuestion &&
    (BOTH_ASKED.test(question) || (WITH_WHAT_MEANING.test(question) && !DERIVATION.test(question)));
  if (hasQuestion && !bothAsked && !PAIR_QUESTION.test(question)) return false;
  const pairs = answerPairs(answerline);
  if (!pairs) return false;
  const userTokens = pairTokens(givenAnswer);
  if (userTokens.length === 0) return false;

  const asked = hasQuestion ? new Set(sentenceTokens(question)) : null;
  const given = tokens => asked !== null && tokens.every(t => asked.has(t));
  const prepared = pairs.map(([head, meaning]) => {
    const heads = sideForms(head, false);
    const meanings = sideForms(meaning, true);
    const all = [...heads, ...meanings];
    const fresh = all.filter(tokens => !given(tokens));
    const both = heads.length * meanings.length <= 256 ? heads.flatMap(h => meanings.map(m => [...h, ...m])) : [];
    return {
      required: bothAsked ? both : (fresh.length ? fresh : all),
      words: [...all.flat(), ...pairTokens(head), ...pairTokens(meaning)],
      headWords: heads.flat()
    };
  });
  if (prepared.some(p => p.required.length === 0)) return false;

  const among = (tok, words) => words.some(w => tokenMatches(w, tok));
  const fits = (order, pos, named) => {
    if (order.length === 0) return pos === userTokens.length;
    const [pair, ...rest] = order;
    for (let end = pos + 1; end <= userTokens.length; end++) {
      if (!among(userTokens[end - 1], pair.words)) break;
      const run = userTokens.slice(pos, end);
      if (named && !run.some(t => among(t, pair.headWords))) continue;
      if (pair.required.some(tokens => sentenceMatch(tokens, run)) && fits(rest, end, named)) return true;
    }
    return false;
  };
  if (fits(prepared, 0, false)) return true;
  if (prepared.length < 2 || prepared.length > 5) return false;
  return permutations(prepared).slice(1).some(order => fits(order, 0, true));
}

function answerList (list) {
  return Array.isArray(list) ? list.filter(a => typeof a === 'string' && a.trim() !== '') : [];
}

// qb-answer-checker throws on a few malformed answerlines; treat those as no match.
function qbCheck (answerline, givenAnswer) {
  try {
    return qbCheckAnswer(answerline, givenAnswer, 8);
  } catch {
    return { directive: 'reject', directedPrompt: undefined };
  }
}

// Order: a listed answer typed exactly, then a rejected answer typed exactly,
// then the prompt answers (so "March" is prompted rather than loosely matched
// to "Ides of March"), then each listed answer under the usual matching.
function checkAnswerList (answerline, givenAnswer, accepted, prompts, rejects, category, question) {
  const typed = equivalenceKey(givenAnswer);
  const exactly = line => candidateForms(line, true).some(c => equivalenceKey(c) === typed);
  const exact = accepted.findIndex(exactly);
  if (exact !== -1) return { directive: 'accept', directedPrompt: undefined, matchedIndex: exact };
  if (rejects.some(exactly)) return { directive: 'reject', directedPrompt: undefined };
  if (prompts.some(p => checkAnswer(p, givenAnswer, { category, single: true }).directive === 'accept')) {
    return { directive: 'prompt', directedPrompt: undefined };
  }
  // A word–meaning answerline the list split into one entry per pair.
  if (category === 'Language' && typeof answerline === 'string' && pairMatch(answerline, givenAnswer, question)) {
    return { directive: 'accept', directedPrompt: undefined };
  }
  let prompt = false;
  for (let i = 0; i < accepted.length; i++) {
    const res = checkAnswer(accepted[i], givenAnswer, { category, question, printed: answerline, single: true });
    if (res.directive === 'accept') return { directive: 'accept', directedPrompt: undefined, matchedIndex: i };
    if (res.directive === 'prompt') prompt = true;
  }
  // Directives printed in the answerline ("[prompt on …]").
  if (!prompt && typeof answerline === 'string' && answerline.trim() !== '') {
    prompt = qbCheck(answerline, givenAnswer).directive === 'prompt';
  }
  return { directive: prompt ? 'prompt' : 'reject', directedPrompt: undefined };
}

// Produce all candidate forms of the answerline, in order:
//   directives stripped → brace alternatives expanded → / and , alternatives
//   expanded → optional parens expanded. Deduplicated.
//
// The whole-answer readings (wordSlashReadings) are added after the split
// ones, so typing the complete answer always counts. With `single`, the
// answerline is known to be one answer (an entry in a split answer list),
// and only the whole-answer readings are used.
function candidateForms (answerline, single = false) {
  const main = mainSection(answerline);
  const seen = new Set();
  const out = [];
  const add = (source, split) => {
    for (const braceVar of expandBraces(source)) {
      for (const altVar of (split ? expandAlternatives(braceVar) : [braceVar])) {
        for (const final of expandParens(altVar)) {
          const cleaned = final.replace(/\s+/g, ' ').trim();
          if (cleaned && !seen.has(cleaned)) {
            seen.add(cleaned);
            out.push(cleaned);
          }
        }
      }
    }
  };
  const readings = wordSlashReadings(main);
  if (!single || readings.length === 0) add(main, !single);
  for (const reading of readings) add(reading, false);
  return out;
}

// ---- Answers that are a list ("Nestor, Theseus" / "Nestor & Theseus") -------
//
// The packet prints the same pair with a comma, "and" or "&", and a player may
// type any of them, in either order. Both sides are cut at those words and
// every item must match one of the player's items, so a missing, extra or
// wrong item never passes. Items keep their printed order when the question
// asks for one ("respectively", "in chronological order") and in Language
// questions, where the first item usually goes with the first word asked.
const LIST_JOIN = /\s*(?:[,;&+]|\band\b)(?:\s*(?:[,;&+]|\band\b))*\s*/i;
const ORDERED = /\b(respective(ly)?|order|earliest|latest|preceded|succeeded|differentiate|distinguish)\b/i;
const MAX_LIST = 6;

function listItems (text) {
  return text.replace(/\(?\brespectively\b\)?/i, '').split(LIST_JOIN)
    .map(item => item.replace(/^(?:the|both)\s+/i, '').trim())
    .filter(item => /[\p{L}\p{N}]/u.test(item));
}

// "Any two of: Lēx Iūlia / Lēx Plautia Papīria / Lex Pompeia": that many
// different entries of the printed list, in any order.
const COUNTS = { two: 2, three: 3, four: 4, five: 5, 2: 2, 3: 3, 4: 4, 5: 5 };
const ANY_OF = /^\W*any\s+(two|three|four|five|[2-5])(?:\s+of(?:\s+the\s+following)?)?\s*:?\s*/i;

function anyOfMatch (candidate, givenAnswer) {
  const m = candidate.match(ANY_OF);
  if (!m) return false;
  const rest = candidate.slice(m[0].length);
  const bySlash = rest.split(/\s*\/+\s*/);
  const byComma = listItems(rest);
  const entries = (bySlash.length >= byComma.length ? bySlash : byComma).map(e => e.replace(/^the\s+/i, '')).filter(e => equivalenceKey(e));
  const given = listItems(givenAnswer);
  if (given.length !== COUNTS[m[1].toLowerCase()]) return false;
  const hits = given.map(g => entries.findIndex(e => expandParens(e).some(form => equivalenceKey(form) === equivalenceKey(g))));
  return hits.every(h => h !== -1) && new Set(hits).size === hits.length;
}

function listMatch (candidate, givenAnswer, category, context) {
  if (anyOfMatch(candidate, givenAnswer)) return true;
  const items = listItems(candidate);
  if (items.length < 2 || items.length > MAX_LIST) return false;
  if (items.some(item => !equivalenceKey(item))) return false;
  // Same words in the same order, whatever joins them (or nothing at all).
  const given = listItems(givenAnswer);
  if (equivalenceKey(items.join(' ')) === equivalenceKey(given.join(' '))) return true;
  if (given.length !== items.length) return false;
  const language = category === 'Language';
  // "Red / Russata, White / Albata": each item may print its own alternatives.
  const names = items.map(item => item.split(/\s*\/+\s*/).filter(Boolean));
  const same = (i, j) => names[i].some(name => equivalenceKey(given[j]) === equivalenceKey(name) ||
    (!language && !isSentenceShape(name) && qbCheck(name, given[j]).directive === 'accept'));
  if (language || ORDERED.test(context)) return items.every((_, i) => same(i, i));
  const assign = (i, used) => i === items.length ||
    given.some((_, j) => !used.includes(j) && same(i, j) && assign(i + 1, [...used, j]));
  return assign(0, []);
}

/**
 * Latin-aware answer checker.
 *
 * Routes by answer shape after alternative expansion:
 *   - If any candidate is sentence-shaped, only the strict sentence matcher
 *     runs. No fall-through to fuzzy matching — typing two random words from
 *     a translation answer must not pass.
 *   - Otherwise delegate to qb-answer-checker with strictness raised from the
 *     default 7 to 8 so close Latin pairs (Marius/Marcus, amīcus/amīcum)
 *     stop colliding under the English Porter stemmer.
 *
 * Macrons are handled identically on both paths via NFD-strip.
 *
 * Language questions skip the fuzzy matcher: a short answer needs all of its
 * words (a partial answer is prompted), and a sentence needs every word with
 * each clause kept together.
 *
 * A question the parser has split carries its answers as a list
 * (acceptedAnswers), each one complete answer; the printed answerline is then
 * only consulted for its [prompt on …] directives. The result says which
 * listed answer matched (matchedIndex), so the page can show the others.
 *
 * @param {string} answerline
 * @param {string} givenAnswer
 * @param {{category?: string, question?: string, acceptedAnswers?: string[], promptAnswers?: string[], rejectAnswers?: string[], printed?: string, single?: boolean}} [options]
 *   question: the question's text. In a word–meaning answer, a side the
 *     question already gives doesn't count on its own.
 *   acceptedAnswers: every acceptable answer, each checked on its own.
 *   promptAnswers: answers that earn a prompt rather than credit.
 *   rejectAnswers: answers the question says not to accept.
 *   printed: the whole printed answerline, when `answerline` is one entry of its list.
 *   single: the answerline is one complete answer; don't split it on '/' or ','.
 * @returns {{directive: 'accept'|'prompt'|'reject', directedPrompt: string|undefined, matchedIndex?: number}}
 */
export default function checkAnswer (answerline, givenAnswer, options = {}) {
  // An answer with no letters or digits ("." "?" "\" "___") normalizes to
  // nothing, and qb-answer-checker treats nothing as a match for every
  // answerline. Players found this and typed "." to every question.
  if (typeof givenAnswer === 'string' && !/[\p{L}\p{N}]/u.test(givenAnswer)) {
    return { directive: 'reject', directedPrompt: undefined };
  }

  const accepted = answerList(options.acceptedAnswers);
  if (accepted.length && typeof givenAnswer === 'string' && givenAnswer.trim() !== '') {
    return checkAnswerList(answerline, givenAnswer, accepted, answerList(options.promptAnswers),
      answerList(options.rejectAnswers), options.category, options.question);
  }

  if (typeof answerline !== 'string' || typeof givenAnswer !== 'string') {
    return { directive: 'reject', directedPrompt: undefined };
  }
  if (answerline.trim() === '' || givenAnswer.trim() === '') {
    return { directive: 'reject', directedPrompt: undefined };
  }

  const single = options.single === true;
  const candidates = candidateForms(answerline, single);

  // Number-spelling + transliteration equivalence (additive): accept when the
  // user's answer matches a candidate once digits, number-words, and
  // Latin/Greek transliteration variants are canonicalized. Whole-string match
  // only, and it runs before the shape routing so it covers both sentence and
  // short answers without loosening the fuzzy matcher.
  const userKey = equivalenceKey(givenAnswer);
  if (userKey) {
    for (const c of candidates) {
      if (equivalenceKey(c) === userKey) {
        return { directive: 'accept', directedPrompt: undefined };
      }
    }
  }

  // The same list joined or ordered another way ("Theseus and Nestor").
  const context = `${options.question ?? ''} ${options.printed ?? ''} ${answerline}`;
  if ([mainSection(answerline), ...candidates].some(c => listMatch(c, givenAnswer, options.category, context))) {
    return { directive: 'accept', directedPrompt: undefined };
  }

  // Word–meaning pairs ("Tollo – Lift; Tolero – Endure"): either side of each
  // pair is enough. Additive, like the equivalence check above.
  if (options.category === 'Language' && pairMatch(answerline, givenAnswer, options.question)) {
    return { directive: 'accept', directedPrompt: undefined };
  }

  // Sentence mode only fires when *every* candidate is sentence-shaped. If
  // some expansions are short (e.g., "Caudine Forks" from "(Battle Of) Caudine
  // Forks"), the answer is a short name with optional prefix, not prose — and
  // belongs on the fuzzy path so the user can type the short form alone.
  const allSentenceShape = candidates.length > 0 && candidates.every(isSentenceShape);

  if (allSentenceShape) {
    const userTokens = sentenceTokens(givenAnswer);
    const matches = options.category === 'Language' ? clauseMatch : (c, u) => sentenceMatch(sentenceTokens(c), u);
    for (const c of candidates) {
      if (matches(c, userTokens)) {
        return { directive: 'accept', directedPrompt: undefined };
      }
    }
    return { directive: 'reject', directedPrompt: undefined };
  }

  if (options.category === 'Language') {
    const userTokens = sentenceTokens(givenAnswer);
    let partial = false;
    for (const c of candidates) {
      const res = isSentenceShape(c)
        ? (clauseMatch(c, userTokens) ? 'accept' : null)
        : shortFormMatch(c, userTokens);
      if (res === 'accept') return { directive: 'accept', directedPrompt: undefined };
      if (res === 'partial') partial = true;
    }
    // Keep any [prompt on ...] the answerline itself asks for.
    if (partial || qbCheck(answerline, givenAnswer).directive === 'prompt') {
      return { directive: 'prompt', directedPrompt: undefined };
    }
    return { directive: 'reject', directedPrompt: undefined };
  }

  let best = { directive: 'reject', directedPrompt: undefined };
  for (const variant of candidates) {
    const res = qbCheck(variant, givenAnswer);
    if (res.directive === 'accept') return res;
    if (res.directive === 'prompt') best = res;
  }
  // Also try the raw answerline so qb-answer-checker can apply its own
  // directive handling (e.g., [prompt on "X"]).
  const rawRes = qbCheck(answerline, givenAnswer);
  if (rawRes.directive === 'accept') return rawRes;
  if (rawRes.directive === 'prompt') best = rawRes;
  return best;
}
