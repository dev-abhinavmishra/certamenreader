import { bonuses, tossups } from './collections.js';
import { getBuiltInBonusById, getBuiltInTossupById } from '../../server/nsb-packets.js';
import { roundLabel } from '../../client/utilities/rounds.js';

import { ObjectId } from 'mongodb';

const KINDS = new Set(['tossup', 'bonus', 'unknown']);

function cleanString (value, maxLength) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

/**
 * Find the tossup or bonus a report points at, including built-in DOE sets
 * (which live in the bundled data, not MongoDB).
 * @param {string} _id
 * @returns {Promise<{ type: 'tossup'|'bonus', doc: object, dbId: ObjectId|null } | null>}
 */
export async function findReportedQuestion (_id) {
  if (typeof _id !== 'string' || !/^[0-9a-f]{24}$/i.test(_id)) return null;

  const builtInTossup = getBuiltInTossupById(_id);
  if (builtInTossup) return { type: 'tossup', doc: builtInTossup, dbId: null };
  const builtInBonus = getBuiltInBonusById(_id);
  if (builtInBonus) return { type: 'bonus', doc: builtInBonus, dbId: null };

  const dbId = new ObjectId(_id);
  const [tossup, bonus] = await Promise.all([
    tossups.findOne({ _id: dbId }),
    bonuses.findOne({ _id: dbId })
  ]);
  if (tossup) return { type: 'tossup', doc: tossup, dbId };
  if (bonus) return { type: 'bonus', doc: bonus, dbId };
  return null;
}

/**
 * Build the set, round, kind and question-number fields stored with a report.
 * Values read from the question win; client hints are only a fallback for
 * questions that no longer exist.
 */
export function reportMetadata (ref, fallback = {}) {
  const doc = ref?.doc ?? null;
  const fallbackPacketNumber = Number(fallback.packetNumber);
  const packetNumber = doc?.packet?.number ?? (Number.isFinite(fallbackPacketNumber) && fallbackPacketNumber > 0 ? fallbackPacketNumber : null);
  const fallbackRound = cleanString(fallback.round, 120);
  const round = (doc?.packet ? roundLabel(doc.packet) : '') || cleanString(fallback.round, 120);
  const fallbackKind = cleanString(fallback.kind, 20).toLowerCase();
  const kind = ref?.type ?? (KINDS.has(fallbackKind) ? fallbackKind : 'unknown');
  const reporter = cleanString(fallback.reporter, 80) || 'guest';

  return {
    kind,
    setName: cleanString(doc?.set?.name, 200) || cleanString(fallback.setName, 200),
    packetNumber: packetNumber ?? null,
    round: round || fallbackRound || null,
    questionNumber: doc?.number ?? doc?.questionNumber ?? null,
    reporter
  };
}
