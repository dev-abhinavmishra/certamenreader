// Questions have no round field, so a question's round is read off its packet
// name. Science Bowl packets are numbered (Round 1, Round 2, ... or Packet 1,
// Packet 2, ...), and a few uploaded sets still contain named elimination
// rounds (Quarterfinals, Semifinals, Finals, Tiebreakers) or Extras packets.
// There is no fixed round list: rounds come from the data.
//
// Shared by the readers (client-side filtering while reading a set) and the
// database queries (a $regex on packet.name), so the two can't drift apart.
// The patterns use only syntax JavaScript and MongoDB's PCRE agree on.

const NUMBER_WORDS = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20
};
const ROMAN_NUMERALS = {
  i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10,
  xi: 11, xii: 12, xiii: 13, xiv: 14, xv: 15, xvi: 16, xvii: 17, xviii: 18, xix: 19, xx: 20
};
const WORD_FOR_NUMBER = Object.fromEntries(Object.entries(NUMBER_WORDS).map(([word, n]) => [n, word]));
const ROMAN_FOR_NUMBER = Object.fromEntries(Object.entries(ROMAN_NUMERALS).map(([roman, n]) => [n, roman]));

function parsePositiveInteger (token) {
  const text = String(token ?? '').trim().toLowerCase();
  if (/^\d+$/.test(text)) {
    const n = Number(text);
    return n > 0 ? n : null;
  }
  if (Object.prototype.hasOwnProperty.call(NUMBER_WORDS, text)) return NUMBER_WORDS[text];
  if (Object.prototype.hasOwnProperty.call(ROMAN_NUMERALS, text)) return ROMAN_NUMERALS[text];
  return null;
}

function numberForms (n) {
  const forms = [String(n)];
  if (WORD_FOR_NUMBER[n]) forms.push(WORD_FOR_NUMBER[n]);
  if (ROMAN_FOR_NUMBER[n]) forms.push(ROMAN_FOR_NUMBER[n]);
  return forms.join('|');
}

const ROUND_PATTERNS = {
  Semifinals: '\\bsemi-?finals?\\b',
  Quarterfinals: '\\bquarter-?finals?\\b',
  // \b already keeps "SEMIFINAL" out; the lookbehind handles "SEMI-FINAL".
  Finals: '(?<!semi-)\\bfinals?\\b',
  Tiebreakers: '\\btie-?breakers?\\b'
};
const LEGACY_ROUNDS = Object.keys(ROUND_PATTERNS);

const ANY_ROUND = [
  `\\bround\\s+(?:\\d+|(?:${Object.keys(NUMBER_WORDS).join('|')})|(?:${Object.keys(ROMAN_NUMERALS).join('|')}))\\b`,
  `\\bpacket\\s+(?:\\d+|(?:${Object.keys(NUMBER_WORDS).join('|')}))\\b`,
  ...LEGACY_ROUNDS.map(round => `(?:${ROUND_PATTERNS[round]})`)
].join('|');

/**
 * Turn a round name into its standard Science Bowl label.
 * Accepts "Round 4", "ROUND ONE", "ROUND IV", "Round 2 Extras", "Packet 3",
 * and the named elimination rounds some uploaded sets use.
 * @param {string} value
 * @returns {string | null}
 */
function canonicalRound (value) {
  const text = String(value ?? '').trim().replace(/\s+/g, ' ');
  if (!text) return null;
  const legacyKey = text.toLowerCase().replace(/[-\s]+/g, '');
  for (const round of LEGACY_ROUNDS) {
    if (round.toLowerCase() === legacyKey) return round;
  }
  if (/^semi-?finals?$/i.test(text)) return 'Semifinals';
  if (/^quarter-?finals?$/i.test(text)) return 'Quarterfinals';
  if (/^tie-?breakers?$/i.test(text)) return 'Tiebreakers';

  const extraMatch = /^(round|packet)\s+(\S+)\s+extras?$/i.exec(text);
  if (extraMatch) {
    const base = canonicalRound(`${extraMatch[1]} ${extraMatch[2]}`);
    return base ? `${base} Extras` : null;
  }
  const match = /^(round|packet)\s+(\S+)$/i.exec(text);
  if (!match) return null;
  const kind = match[1].toLowerCase() === 'packet' ? 'Packet' : 'Round';
  const n = parsePositiveInteger(match[2]);
  if (!n) return null;
  if (kind === 'Packet' && match[2] === 'extra') return null;
  return `${kind} ${n}`;
}

function roundPattern (label) {
  const canonical = canonicalRound(label);
  if (!canonical) return null;
  const extras = /\s+Extras$/i.test(canonical);
  const base = canonical.replace(/\s+Extras$/i, '');
  if (Object.prototype.hasOwnProperty.call(ROUND_PATTERNS, base)) {
    return extras ? null : ROUND_PATTERNS[base];
  }
  const match = /^(Round|Packet)\s+(\d+)$/.exec(base);
  if (!match) return null;
  const word = match[1].toLowerCase();
  const forms = numberForms(Number(match[2]));
  const basePattern = `\\b${word}\\s+(?:${forms})\\b`;
  return extras ? `${basePattern}[^\\n]*\\bextra` : basePattern;
}

/**
 * Keep only real round names, normalized to their standard label. Accepts an
 * array or a comma-separated string, so it doubles as the query-string parser
 * on the server.
 * @param {string[] | string | undefined} rounds
 * @returns {string[]}
 */
function sanitizeRounds (rounds) {
  if (typeof rounds === 'string') rounds = rounds.split(',');
  if (!Array.isArray(rounds)) return [];
  const normalized = rounds.map(canonicalRound).filter(Boolean);
  return [...new Set(normalized)].sort(compareRounds);
}

/**
 * @param {string[]} rounds
 * @returns {string | null} a case-insensitive pattern matching any of the given rounds, or null for "any round".
 */
function roundsPattern (rounds) {
  rounds = sanitizeRounds(rounds);
  if (rounds.length === 0) return null;
  const wanted = rounds.map(round => `(?:${roundPattern(round)})`).join('|');
  // Only the first round the name mentions counts: some parsed names run on
  // into the next packet's header ("ROUND 1 VISUAL … ROUND 2").
  return `^(?:(?!${ANY_ROUND})[\\s\\S])*(?:${wanted})`;
}

/**
 * @param {string[]} rounds
 * @returns {Object | null} a MongoDB condition for `packet.name`, or null for "any round".
 */
function roundsFilter (rounds) {
  const pattern = roundsPattern(rounds);
  return pattern ? { $regex: pattern, $options: 'i' } : null;
}

/**
 * @param {string | undefined} packetName
 * @param {string[]} rounds
 * @returns {boolean} whether the packet belongs to one of the given rounds. An empty list matches everything.
 */
function packetMatchesRounds (packetName, rounds) {
  const pattern = roundsPattern(rounds);
  if (!pattern) return true;
  return new RegExp(pattern, 'i').test(packetName ?? '');
}

/**
 * @param {string | undefined} packetName
 * @returns {string | null} the first round the packet name mentions, or null.
 */
function roundOf (packetName) {
  const name = String(packetName ?? '');
  // Scan every numbered round/packet token first. Names such as
  // "Sample Round Robin 2019 · Round 2" or "Tiebreaker · Round 1" contain
  // a non-numbered "Round Robin" or "Tiebreaker" word before the real round.
  const tokenRe = /\b(round|packet)\s+([A-Za-z0-9]+)\b/gi;
  let match;
  while ((match = tokenRe.exec(name))) {
    const kind = match[1].toLowerCase() === 'packet' ? 'Packet' : 'Round';
    const n = parsePositiveInteger(match[2]);
    if (n) return `${kind} ${n}`;
    if (kind === 'Packet' && /^[a-z]$/i.test(match[2])) return `Packet ${match[2].toUpperCase()}`;
  }
  const named = /\b(semi-?finals?|quarter-?finals?|finals?|tie-?breakers?)\b/i.exec(name);
  if (!named) return null;
  const word = named[1].toLowerCase().replace(/-/g, '');
  if (word.startsWith('semi')) return 'Semifinals';
  if (word.startsWith('quarter')) return 'Quarterfinals';
  if (word.startsWith('tie')) return 'Tiebreakers';
  if (word.startsWith('final')) return 'Finals';
  return null;
}

const toTitleCase = (string) => String(string).toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase());

// Built-in DOE sample packet names: "High School Sample Set 1 · Round 4".
const SAMPLE_PACKET = /^(?:High School|Middle School|College) Sample Set \d+ · Round (\d+)$/;

/**
 * A packet is a round of a tournament; this is the name the UI shows for it.
 * Stored names are raw document headers ("ROUND ONE", "SEMIFINAL ROUND"),
 * sometimes with a second header glued on, and packets imported without a
 * header are named "Packet N".
 * @param {{ name?: string, number?: number } | undefined} packet
 * @returns {string} e.g. "Round 1", "Semifinals", "Round 2 Extras", "Packet 3"
 */
function roundLabel (packet) {
  const name = String(packet?.name ?? '');
  const samplePacket = SAMPLE_PACKET.exec(name);
  if (samplePacket) return `Round ${samplePacket[1]}`;
  const round = roundOf(name);
  if (round) {
    return /\bextra/i.test(name.split('\n')[0]) && !/\s+Extras$/i.test(round) ? `${round} Extras` : round;
  }

  const firstLine = name.split('\n').map(line => line.trim()).find(Boolean);
  if (firstLine) return toTitleCase(firstLine);

  return packet?.number ? `Packet ${packet.number}` : 'Packet';
}

function roundSortKey (label) {
  const text = String(label ?? '').trim();
  const extras = /\s+Extras$/i.test(text) ? 1 : 0;
  const base = text.replace(/\s+Extras$/i, '');
  const numbered = /^(Round|Packet)\s+(\d+)$/i.exec(base);
  if (numbered) {
    return [numbered[1].toLowerCase() === 'round' ? 0 : 1, Number(numbered[2]), extras];
  }
  const order = { Quarterfinals: 2, Semifinals: 3, Finals: 4, Tiebreakers: 5 };
  return [order[base] ?? 6, 0, extras];
}

/** Play order for round labels: Round 1..N, Packet 1..N, then named rounds. */
function compareRounds (a, b) {
  const ka = roundSortKey(a);
  const kb = roundSortKey(b);
  for (let i = 0; i < ka.length; i++) {
    if (ka[i] !== kb[i]) return ka[i] - kb[i];
  }
  const as = String(a ?? '');
  const bs = String(b ?? '');
  return as.localeCompare(bs, undefined, { numeric: true, sensitivity: 'base' });
}

/** Packets in numerical order (packet.number), then by round label. */
function comparePackets (a, b) {
  const an = Number(a?.number);
  const bn = Number(b?.number);
  if (Number.isFinite(an) && Number.isFinite(bn) && an !== bn) return an - bn;
  const byRound = compareRounds(roundLabel(a), roundLabel(b));
  if (byRound !== 0) return byRound;
  return String(a?.name ?? '').localeCompare(String(b?.name ?? ''), undefined, { numeric: true, sensitivity: 'base' });
}

/** Return a sorted copy of a packet list; never mutates the input. */
function sortPacketList (packets) {
  return (Array.isArray(packets) ? packets : []).slice().sort(comparePackets);
}

/** Unique packet numbers in numeric order. */
function normalizePacketNumbers (numbers) {
  return [...new Set((Array.isArray(numbers) ? numbers : [])
    .map(Number)
    .filter(Number.isFinite))]
    .sort((a, b) => a - b);
}

/**
 * @param {string} setName
 * @param {number} packetNumber
 * @returns {string} the URL of the page that shows the whole round as one document.
 */
function roundPageUrl (setName, packetNumber) {
  return '/db/round?' + new URLSearchParams({ set: setName, round: packetNumber });
}

export { canonicalRound, sanitizeRounds, roundsFilter, packetMatchesRounds, roundOf, roundLabel, roundPageUrl, compareRounds, comparePackets, sortPacketList, normalizePacketNumbers };
