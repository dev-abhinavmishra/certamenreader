import { clueSources } from './collections.js';
import { describeSources } from '../../lib/clue-sources.js';

/**
 * Adds `clueSources` to each question whose clues have been looked up in the source books.
 * @param {object[]} questions - tossups and/or bonuses; changed in place.
 * @returns {Promise<object[]>} the same questions.
 */
async function attachClueSources (questions) {
  if (!questions?.length) return questions;
  try {
    const records = await clueSources.find({ _id: { $in: questions.map(q => q._id) } }).toArray();
    const byId = new Map(records.map(r => [String(r._id), r]));
    for (const question of questions) {
      const described = describeSources(question, byId.get(String(question._id)));
      if (described) question.clueSources = described;
    }
  } catch (err) {
    console.error('clue sources unavailable:', err.message); // the questions still load
  }
  return questions;
}

export default attachClueSources;
