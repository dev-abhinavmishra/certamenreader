// Packet data quality report for the built-in question data.
//
// Reads the whole question set in data/nsb-sample-packets.json.gz and reports
// problems without changing anything. Each problem includes the set name,
// round number and question id (tossup T#, bonus B#, or packet/set marker).
//
// Usage:
//   node scripts/packet-quality-report.js
//   node scripts/packet-quality-report.js --json=/tmp/packet-quality.json
//
// npm run packets:audit

import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { parseAnswerline } from '../lib/answer-checker.js'
import { parseMultipleChoice } from '../client/utilities/science-bowl-rules.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DATA = path.join(ROOT, 'data/nsb-sample-packets.json.gz')
const args = Object.fromEntries(process.argv.slice(2)
  .filter(a => a.startsWith('--'))
  .map(a => {
    const [k, v] = a.replace(/^--/, '').split('=')
    return [k, v === undefined ? true : v]
  }))
const JSON_OUT = typeof args.json === 'string' ? args.json : null

const data = JSON.parse(zlib.gunzipSync(fs.readFileSync(DATA)).toString('utf8'))
const sets = data.sets || []
const ALLOWED_CATEGORIES = new Set([
  'Biology',
  'Chemistry',
  'Physics',
  'Mathematics',
  'Earth and Space Science',
  'Energy'
])
const ALLOWED_DIVISIONS = new Map([['HS', 'High School'], ['MS', 'Middle School']])
const CURRENT_YEAR = new Date().getFullYear()

// These issues cannot be fixed from the stored data without guessing. They are
// reported under a separate heading and do not make the audit exit nonzero.
const NEEDS_HUMAN_KINDS = new Set([
  'no-answer-line',
  'empty-official-answer',
  'mc-answer-no-choice',
  'malformed-year'
])

const issues = []
const counts = new Map()
const questionsSeen = { total: 0, tossups: 0, bonuses: 0, packets: 0, sets: sets.length }

function addIssue (kind, where, detail, extra = {}) {
  issues.push({
    kind,
    set: where.set || '',
    setKey: where.setKey || '',
    round: where.round ?? null,
    questionId: where.questionId || '',
    detail,
    needsHuman: NEEDS_HUMAN_KINDS.has(kind),
    ...extra
  })
  counts.set(kind, (counts.get(kind) || 0) + 1)
}

const normText = s => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim()
// Choice text can be case-sensitive: genetics alleles such as Bb and BB are
// different choices even though they read the same when lowercased.
const choiceKey = s => String(s ?? '').replace(/\s+/g, ' ').trim()

// Tolerant comparison for an official answer that gives the choice text
// instead of a choice letter. Handles case, punctuation, articles, plurals and
// a single-letter typo, and never treats a bare number as a typo of another.
function choiceMatchKey (s) {
  return String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
}
function withoutArticle (key) {
  return key.replace(/^(?:a|an|the)\s+/, '')
}
function singularWords (key) {
  return key.split(' ').map(word =>
    word.length > 3 && word.endsWith('s') && !word.endsWith('ss')
      ? word.slice(0, -1)
      : word).join(' ')
}
function oneEditApart (a, b) {
  if (a === b) return true
  if (Math.abs(a.length - b.length) > 1) return false
  let i = 0
  let j = 0
  let edits = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++
      j++
      continue
    }
    if (++edits > 1) return false
    if (a.length > b.length) i++
    else if (b.length > a.length) j++
    else {
      i++
      j++
    }
  }
  if (i < a.length || j < b.length) edits++
  return edits <= 1
}
function oneLetterTypo (a, b) {
  const wordsA = a.split(' ')
  const wordsB = b.split(' ')
  if (wordsA.length !== wordsB.length) return false
  let differences = 0
  for (let i = 0; i < wordsA.length; i++) {
    if (wordsA[i] === wordsB[i]) continue
    // Only match a typo of one letter in an alphabetic word. Never let a
    // number near another number count as a typo (0 vs 2, IV vs VI).
    if (!/^[a-z]+$/.test(wordsA[i]) || !/^[a-z]+$/.test(wordsB[i])) return false
    if (wordsA[i].length < 4 || wordsB[i].length < 4) return false
    if (!oneEditApart(wordsA[i], wordsB[i])) return false
    differences++
  }
  return differences === 1
}
function choiceTextMatches (answer, choice) {
  const a = choiceMatchKey(answer)
  const c = choiceMatchKey(choice)
  if (!a || !c) return false
  if (a === c) return true
  const plainA = withoutArticle(a)
  const plainC = withoutArticle(c)
  if (plainA === plainC) return true
  if (singularWords(plainA) === singularWords(plainC)) return true
  return oneLetterTypo(plainA, plainC)
}

const sq = s => {
  if (s === null) return 'null'
  if (s === undefined) return 'undefined'
  return typeof s === 'string' ? JSON.stringify(s.slice(0, 180)) : String(s)
}

// ── Answerline also-accept helpers ──────────────────────────────────────────

// Collect balanced (...) and [...] groups. Nested groups are returned too,
// then topLevelGroups keeps only outer spans so a nested note is not treated
// as a separate directive.
function scanGroups (raw, open, close) {
  const out = []
  const stack = []
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === open) stack.push(i)
    else if (raw[i] === close) {
      const start = stack.pop()
      if (start !== undefined) out.push({ start, end: i + 1, inner: raw.slice(start + 1, i) })
    }
  }
  return out
}

function allGroups (raw) {
  return [...scanGroups(raw, '(', ')'), ...scanGroups(raw, '[', ']')]
    .sort((a, b) => a.start - b.start || b.end - a.end)
}

function topLevelGroups (groups) {
  const out = []
  for (const group of groups) {
    if (out.length && group.start < out[out.length - 1].end) continue
    out.push(group)
  }
  return out
}

function wordCount (text) {
  return String(text || '').trim().split(/\s+/).filter(Boolean).length
}

function isNumericItem (text) {
  return /^[+-]?\d+(?:[.,/]\d+)*%?$/.test(text.trim())
}

// Split one accept list like the checker does, but keep empty parts and
// repeated items so this report can find them.
function splitAcceptItems (body) {
  const trimmed = String(body || '').replace(/^[\s;]+/, '').replace(/[\s;]+$/, '')
  if (!trimmed) return []
  const out = []
  const orPieces = trimmed.split(/\s*;\s*/).flatMap(part => part.split(/\s+or\s+/i))
  for (const piece of orPieces) {
    const commaParts = piece.split(/\s*,\s*/)
    const shortList = commaParts.length > 1 && commaParts.every(part =>
      part && wordCount(part) < 4 && (/[a-z]/i.test(part) || isNumericItem(part)))
    if (shortList) out.push(...commaParts)
    else out.push(piece)
  }
  return out
}

function acceptDirectives (raw) {
  const groups = allGroups(raw)
  const topGroups = topLevelGroups(groups)
  const directives = []
  const directiveSpans = []

  for (const group of topGroups) {
    const text = group.inner.trim()
    const match = text.match(/^(also\s+accept|accept|do\s+not\s+accept|or)\b\s*:?\s*([\s\S]*)$/i)
    if (!match) continue
    const keyword = match[1].toLowerCase()
    directiveSpans.push(group)
    if (keyword === 'do not accept') continue
    const body = match[2].split(/\bdo\s+not\s+accept\b/i)[0]
    directives.push({ start: group.start, end: group.end, keyword, body })
  }

  // Some answers write ACCEPT: outside a closed parenthesis, or use a
  // misspelled/unclosed bracket. Treat those as directive text too.
  const outside = index => !topGroups.some(group => index >= group.start && index < group.end)
  const acceptRe = /\b(?:also\s+accept|accept)\s*:/gi
  let match
  while ((match = acceptRe.exec(raw)) !== null) {
    if (!outside(match.index)) continue
    const before = raw.slice(Math.max(0, match.index - 24), match.index)
    if (/\b(?:do\s+not|not)\s+$/i.test(before)) continue
    const restStart = match.index + match[0].length
    const rest = raw.slice(restStart)
    const rejectAt = rest.search(/\bdo\s+not\s+accept\b/i)
    const end = rejectAt >= 0 ? restStart + rejectAt : raw.length
    directives.push({
      start: match.index,
      end,
      keyword: 'accept',
      body: raw.slice(restStart, end),
      unparenthesized: true
    })
    directiveSpans.push({ start: match.index, end })
    break
  }

  // Raw official answer before directives/instruction notes. Keep [Ar] and
  // other answer brackets; only remove directive and instruction groups.
  const instructionRe = /^(?:read\s+as|solution|in\s+any\s+order|in\s+either\s+order|either\s+order|do\s+not\s+accept|prompt|anti-?prompt|reject)\b/i
  const mainSpans = topGroups.filter(group => {
    const inner = group.inner.trim()
    return /^(also\s+accept|accept|do\s+not\s+accept|or)\b/i.test(inner) || instructionRe.test(inner)
  }).concat(directiveSpans)
  const uniqueSpans = []
  for (const span of mainSpans.sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (uniqueSpans.length && span.start < uniqueSpans[uniqueSpans.length - 1].end) continue
    uniqueSpans.push(span)
  }
  let mainRaw = ''
  let cursor = 0
  for (const span of uniqueSpans) {
    mainRaw += raw.slice(cursor, span.start) + ' '
    cursor = span.end
  }
  mainRaw += raw.slice(cursor)
  mainRaw = mainRaw.replace(/\s+/g, ' ').trim()

  return { directives, mainRaw }
}

// ── Question-level checks ───────────────────────────────────────────────────

const packetsBySignature = new Map()
const questionPrefixSeenBySet = new Map()

for (const set of sets) {
  const setName = set.name || ''
  const setKey = set.key || ''
  const setWhere = { set: setName, setKey, round: null, questionId: '(set)' }

  // Grade level on the set.
  const expectedDivision = ALLOWED_DIVISIONS.get(set.divCode)
  if (!expectedDivision || set.division !== expectedDivision) {
    addIssue('malformed-grade-level', setWhere,
      `division=${sq(set.division)} divCode=${sq(set.divCode)}`, { field: 'division' })
  }

  // Year on the set.
  if (!Number.isInteger(set.year) || set.year < 1990 || set.year > CURRENT_YEAR) {
    addIssue('malformed-year', setWhere,
      `year=${sq(set.year)}`, { field: 'year' })
  }

  // Packet-level round checks.
  let previous = null
  for (const packet of set.packets || []) {
    questionsSeen.packets++
    const round = packet.number
    const packetWhere = { set: setName, setKey, round: round ?? null, questionId: '(packet)' }
    if (round === null || round === undefined || round === '') {
      addIssue('round-number-missing', packetWhere, `packet name=${sq(packet.name)}`, { field: 'number' })
    } else if (typeof round !== 'number' || !Number.isFinite(round)) {
      addIssue('round-number-not-numeric', packetWhere,
        `number=${sq(round)} (${typeof round})`, { field: 'number' })
    } else {
      if (previous !== null && round <= previous) {
        addIssue('round-number-out-of-order', packetWhere,
          `round ${round} after round ${previous}`, { field: 'number' })
      }
      previous = round
    }

    // Packet name should end with the same round number.
    const nameRound = String(packet.name || '').match(/·\s*Round\s+(\S+)\s*$/i)
    if (nameRound && String(round) !== nameRound[1]) {
      addIssue('round-number-name-mismatch', packetWhere,
        `packet number=${sq(round)} name=${sq(packet.name)}`, { field: 'name' })
    }
    if (!String(packet.name || '').trim()) {
      addIssue('round-number-missing', packetWhere, 'packet name is empty', { field: 'name' })
    }
    if (String(packet.name || '').trim()) {
      const prefix = String(packet.name).replace(/\s*·\s*Round\s+\S+\s*$/i, '').trim()
      if (prefix) {
        const normPrefix = normText(prefix)
        if (!questionPrefixSeenBySet.has(setKey)) questionPrefixSeenBySet.set(setKey, new Set())
        questionPrefixSeenBySet.get(setKey).add(normPrefix)
      }
    }

    // Packet signature for duplicate-packet detection. Question texts are the
    // stable identity; tiny answer differences still mean the same packet.
    const signature = [
      ...(packet.tossups || []).map(q => `T:${normText(q.q)}`),
      ...(packet.bonuses || []).map(q => `B:${normText(q.q)}`)
    ].join('\u0001')
    if (signature.replace(/[TB]:\u0001?/g, '')) {
      if (!packetsBySignature.has(signature)) packetsBySignature.set(signature, [])
      packetsBySignature.get(signature).push({
        set: setName,
        setKey,
        round,
        packetName: packet.name || '',
        tossups: (packet.tossups || []).length,
        bonuses: (packet.bonuses || []).length
      })
    }

    const seenQuestionText = new Map()
    for (const kind of ['tossups', 'bonuses']) {
      const isTossup = kind === 'tossups'
      const list = packet[kind] || []
      for (const q of list) {
        const qid = `${isTossup ? 'T' : 'B'}${q.n}`
        const where = { set: setName, setKey, round: round ?? null, questionId: qid }
        questionsSeen.total++
        if (isTossup) questionsSeen.tossups++
        else questionsSeen.bonuses++

        // Answer line.
        const answer = q.a == null ? '' : String(q.a)
        const answerSanitized = q.as == null ? '' : String(q.as)
        let emptyOfficialAnswer = false
        if (!answer.trim() || !answerSanitized.trim()) {
          addIssue('no-answer-line', where,
            !answer.trim() ? 'answer field is empty' : 'sanitized answer field is empty',
            { answerline: answer })
          emptyOfficialAnswer = true
        } else {
          const parsed = parseAnswerline(answer)
          if (!parsed.main || !parsed.main.trim()) {
            addIssue('empty-official-answer', where,
              `no main answer before notes/alternates; raw=${sq(answer)}`,
              { answerline: answer })
            emptyOfficialAnswer = true
          }
        }

        // Question text.
        const questionText = q.q == null ? '' : String(q.q)
        const cleanedQuestion = questionText.replace(/[\s.!?]+$/g, '').trim()
        const categoryNames = new Set([
          q.c, q.s, q.subj,
          'Biology', 'Chemistry', 'Physics', 'Mathematics', 'Math', 'Energy',
          'Earth and Space Science', 'Earth Science', 'Earth and Space'
        ].map(normText).filter(Boolean))
        const placeholder = /^(?:question|tbd|todo|placeholder|none|n\/a|unknown|example|test|see above|see below|[\s.?!_-]+)$/i
        if (!questionText.trim()) {
          addIssue('empty-question-text', where, 'question text is empty')
        } else if (categoryNames.has(normText(cleanedQuestion)) || placeholder.test(cleanedQuestion)) {
          addIssue('placeholder-question-text', where, `question text=${sq(questionText)}`)
        }

        // Same question text twice inside one packet.
        const textKey = normText(questionText)
        if (textKey) {
          if (seenQuestionText.has(textKey)) {
            addIssue('duplicate-question-in-packet', where,
              `same text as ${seenQuestionText.get(textKey)}: ${sq(questionText)}`,
              { duplicateOf: seenQuestionText.get(textKey) })
          } else {
            seenQuestionText.set(textKey, qid)
          }
        }

        // Malformed category metadata.
        if (!ALLOWED_CATEGORIES.has(q.c)) {
          addIssue('malformed-category', where,
            `category=${sq(q.c)}`, { field: 'c', value: q.c })
        }
        if (!q.s || !String(q.s).trim() || typeof q.s !== 'string') {
          addIssue('malformed-category', where,
            `subcategory=${sq(q.s)}`, { field: 's', value: q.s })
        }
        if (!q.subj || !String(q.subj).trim() || !/^[A-Za-z][A-Za-z &]*$/.test(String(q.subj))) {
          addIssue('malformed-category', where,
            `source subject=${sq(q.subj)}`, { field: 'subj', value: q.subj })
        }

        // Also-accept list checks.
        if (answer.trim()) {
          const { directives, mainRaw } = acceptDirectives(answer)
          // A malformed line can have an unmatched bracket around an empty
          // ACCEPT list; catch the raw empty-list pattern too.
          const emptyListRe = /\(\s*(?:also\s+)?accept\s*:\s*\)/gi
          let emptyMatch
          while ((emptyMatch = emptyListRe.exec(answer)) !== null) {
            const covered = directives.some(directive => emptyMatch.index >= directive.start && emptyMatch.index < directive.end)
            if (!covered && !emptyOfficialAnswer) {
              addIssue('accept-empty-item', where,
                `empty also-accept list in ${sq(answer)}`, { item: '' })
            }
          }
          for (const directive of directives) {
            const body = directive.body
            const items = splitAcceptItems(body)
            if (!String(body || '').trim()) {
              // An empty directive on an answerline with no main answer is the
              // same unresolved record as empty-official-answer; report it once.
              if (!emptyOfficialAnswer) {
                addIssue('accept-empty-item', where,
                  `empty also-accept list in ${sq(answer)}`, { item: '' })
              }
            }
            for (const item of items) {
              if (!String(item || '').trim()) {
                addIssue('accept-empty-item', where,
                  `empty item in also-accept list ${sq(answer)}`, { item: '' })
              }
            }
            const seenItems = new Map()
            for (const item of items) {
              const text = String(item || '').trim()
              if (!text) continue
              const key = normText(text)
              if (seenItems.has(key)) {
                addIssue('accept-duplicate-item', where,
                  `duplicate item ${sq(text)} repeats ${sq(seenItems.get(key))} in ${sq(answer)}`,
                  { item: text, repeats: seenItems.get(key) })
              } else {
                seenItems.set(key, text)
              }
            }
            const mainKey = normText(mainRaw)
            for (const item of items) {
              const text = String(item || '').trim()
              if (!text) continue
              if (mainKey && normText(text) === mainKey) {
                addIssue('accept-repeat-official', where,
                  `item ${sq(text)} repeats official ${sq(mainRaw)} in ${sq(answer)}`,
                  { item: text, official: mainRaw })
              }
            }
          }
        }

        // Multiple-choice checks.
        if (q.t === 'multiple-choice') {
          const choices = parseMultipleChoice(questionText)
          if (choices.length === 0) {
            addIssue('mc-missing-choices', where, `question=${sq(questionText)}`)
          } else if (choices.length < 2) {
            addIssue('mc-too-few-choices', where,
              `choices=${sq(choices.map(choice => choice.letter + ') ' + choice.text))}`)
          }

          const seenChoices = new Map()
          const duplicateChoices = []
          for (const choice of choices) {
            if (!String(choice.text || '').trim()) continue
            const key = choiceKey(choice.text)
            if (seenChoices.has(key)) {
              duplicateChoices.push(`${choice.letter} repeats ${seenChoices.get(key)}: ${sq(choice.text)}`)
            } else {
              seenChoices.set(key, choice.letter)
            }
          }
          if (duplicateChoices.length) {
            addIssue('mc-duplicate-choice', where, duplicateChoices.join('; '),
              { duplicateChoices })
          }

          const answerStart = String(q.a || '').trim()
          let answerLetter = null
          const known = answerStart.match(/^\(?\s*([WXYZ])\s*(?:\)|--|[.:\-–—])/i) ||
            answerStart.match(/^\(?\s*([WXYZ])\s+/i)
          if (known) answerLetter = known[1].toUpperCase()
          else {
            const other = answerStart.match(/^([A-Za-z])\s*(?:\)|--|[.:\-–—])/)
            if (other) answerLetter = other[1].toUpperCase()
          }

          if (!answerLetter) {
            const textMatches = choices.filter(choice => choiceTextMatches(answerStart, choice.text))
            if (textMatches.length !== 1) {
              const why = textMatches.length > 1
                ? `official answer matches more than one choice (${textMatches.map(choice => choice.letter).join('/')}): ${sq(q.a)}`
                : `official answer does not name or match a choice: ${sq(q.a)}`
              addIssue('mc-answer-no-choice', where, why,
                { answerline: q.a, matchedChoices: textMatches.map(choice => choice.letter) })
            }
          } else if (!choices.some(choice => choice.letter === answerLetter)) {
            addIssue('mc-answer-names-missing-choice', where,
              `official answer names ${answerLetter}, choices are ${choices.map(choice => choice.letter).join('/')}: ${sq(q.a)}`,
              { answerline: q.a, answerLetter })
          }
        }
      }
    }
  }
}

// ── Set-level duplicate packet and set-name checks ──────────────────────────

for (const locations of packetsBySignature.values()) {
  if (locations.length < 2) continue
  const distinctPlaces = new Set(locations.map(loc => `${loc.setKey}|${loc.round}`))
  if (distinctPlaces.size < 2) continue
  for (const extra of locations.slice(1)) {
    const first = locations[0]
    addIssue('duplicate-packet',
      {
        set: `${first.set} / ${extra.set}`,
        setKey: `${first.setKey}/${extra.setKey}`,
        round: `${first.round}/${extra.round}`,
        questionId: '(packet)'
      },
      `${first.set} Round ${first.round} (${first.tossups}T/${first.bonuses}B) is the same packet as ${extra.set} Round ${extra.round} (${extra.tossups}T/${extra.bonuses}B)`,
      { locations })
  }
}

const setByName = new Map()
for (const set of sets) {
  const key = normText(set.name)
  if (!setByName.has(key)) setByName.set(key, [])
  setByName.get(key).push(set)
}
for (const group of setByName.values()) {
  if (group.length < 2) continue
  const first = group[0]
  for (const extra of group.slice(1)) {
    addIssue('duplicate-set-name',
      { set: `${first.name} / ${extra.name}`, setKey: `${first.key}/${extra.key}`, round: null, questionId: '(set)' },
      `two sets use the same normalized name: ${sq(first.name)} and ${sq(extra.name)}`)
  }
}

// A typo in one set name usually keeps the same numbers but changes letters.
// Report pairs with the same number tokens and small letter-only differences.
function lettersOnly (s) {
  return normText(s).replace(/\d+/g, '#')
}
function numbersIn (s) {
  return (normText(s).match(/\d+/g) || []).join(',')
}
function editDistance (a, b) {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => Array(b.length + 1).fill(0))
  for (let i = 0; i <= a.length; i++) dp[i][0] = i
  for (let j = 0; j <= b.length; j++) dp[0][j] = j
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
  }
  return dp[a.length][b.length]
}
for (let i = 0; i < sets.length; i++) {
  for (let j = i + 1; j < sets.length; j++) {
    const a = sets[i]
    const b = sets[j]
    if (normText(a.name) === normText(b.name)) continue
    if (numbersIn(a.name) !== numbersIn(b.name)) continue
    const la = lettersOnly(a.name)
    const lb = lettersOnly(b.name)
    const dist = editDistance(la, lb)
    if (dist > 0 && dist <= 2 && Math.max(la.length, lb.length) > 8) {
      addIssue('set-name-spelling',
        { set: `${a.name} / ${b.name}`, setKey: `${a.key}/${b.key}`, round: null, questionId: '(set)' },
        `set names differ by ${dist} letter(s): ${sq(a.name)} and ${sq(b.name)}`)
    }
  }
}
for (const set of sets) {
  const prefixes = questionPrefixSeenBySet.get(set.key)
  if (prefixes && prefixes.size > 1) {
    addIssue('set-name-spelling',
      { set: set.name, setKey: set.key, round: null, questionId: '(set)' },
      `packet names use ${prefixes.size} spellings: ${[...prefixes].map(sq).join(' / ')}`)
  }
}

// ── Report output ───────────────────────────────────────────────────────────

const orderedKinds = [
  ['no-answer-line', 'No answer line'],
  ['empty-official-answer', 'Empty official answer before notes/alternates'],
  ['empty-question-text', 'Empty question text'],
  ['placeholder-question-text', 'Question text is only a category or placeholder'],
  ['accept-empty-item', 'Also-accept list: empty item'],
  ['accept-duplicate-item', 'Also-accept list: duplicate item'],
  ['accept-repeat-official', 'Also-accept list: item repeats official answer'],
  ['mc-missing-choices', 'Multiple choice: choices missing'],
  ['mc-too-few-choices', 'Multiple choice: fewer than two choices'],
  ['mc-duplicate-choice', 'Multiple choice: duplicated choice'],
  ['mc-answer-names-missing-choice', 'Multiple choice: answer names a choice that does not exist'],
  ['mc-answer-no-choice', 'Multiple choice: answer does not name a choice'],
  ['duplicate-question-in-packet', 'Same question text twice in one packet'],
  ['duplicate-packet', 'Same packet stored twice'],
  ['duplicate-set-name', 'Same set name stored twice'],
  ['set-name-spelling', 'Set name spelling mismatch'],
  ['round-number-missing', 'Round number missing'],
  ['round-number-not-numeric', 'Round number not numeric'],
  ['round-number-out-of-order', 'Round number out of order'],
  ['round-number-name-mismatch', 'Packet name round differs from number'],
  ['malformed-grade-level', 'Malformed grade level'],
  ['malformed-year', 'Malformed or missing year'],
  ['malformed-category', 'Malformed category or subject']
]

console.log('Packet data quality report — Science Bowl Reader')
console.log(`Data file: data/nsb-sample-packets.json.gz`)
console.log(`Question total: ${questionsSeen.total} (${questionsSeen.tossups} toss-ups + ${questionsSeen.bonuses} bonuses)`)
console.log(`Sets: ${questionsSeen.sets}  Packets: ${questionsSeen.packets}`)
console.log('Round sequence gaps that come from the source files are allowed and are not counted.')

console.log('\nPROBLEMS BY KIND')
console.log(`${'kind'.padEnd(36)} ${'count'.padStart(6)}  label`)
let totalProblems = 0
for (const [kind, label] of orderedKinds) {
  const count = counts.get(kind) || 0
  totalProblems += count
  console.log(`${kind.padEnd(36)} ${String(count).padStart(6)}  ${label}`)
}
console.log(`${'TOTAL'.padEnd(36)} ${String(totalProblems).padStart(6)}`)

const fixableIssues = issues.filter(issue => !issue.needsHuman)
const humanIssues = issues.filter(issue => issue.needsHuman)

function printIssues (list) {
  if (!list.length) {
    console.log('  none')
    return
  }
  for (const [kind] of orderedKinds) {
    const rows = list.filter(issue => issue.kind === kind)
    for (const issue of rows) {
      const round = issue.round === null || issue.round === undefined ? '-' : String(issue.round)
      console.log(`${issue.kind} | ${issue.set} | R${round} | ${issue.questionId} | ${issue.detail}`)
    }
  }
}

console.log('\nPROBLEM LIST (fixable; set | round | question id | detail)')
printIssues(fixableIssues)

console.log('\nNEEDS A HUMAN')
console.log('(cannot fix without guessing; set | round | question id | detail)')
printIssues(humanIssues)

console.log(`\nFixable problems: ${fixableIssues.length}`)
console.log(`Needs a human: ${humanIssues.length}`)
console.log(`Total problems: ${totalProblems}`)

if (JSON_OUT) {
  const payload = {
    generatedAt: new Date().toISOString(),
    totals: questionsSeen,
    counts: Object.fromEntries(orderedKinds.map(([kind]) => [kind, counts.get(kind) || 0])),
    totalProblems,
    fixableProblems: fixableIssues.length,
    humanProblems: humanIssues.length,
    issues
  }
  fs.writeFileSync(JSON_OUT, JSON.stringify(payload, null, 2))
  console.log(`\nJSON report written to ${JSON_OUT}`)
}

// Exit nonzero only when fixable problems remain. Issues that need a human
// decision are listed under NEEDS A HUMAN and do not fail the audit.
process.exitCode = fixableIssues.length > 0 ? 1 : 0
