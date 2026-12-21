import { bonuses } from './collections.js';
import { questionPrivacyFilter } from './set-privacy.js';

import { DIFFICULTIES, DEFAULT_MIN_YEAR, DEFAULT_MAX_YEAR } from '../../constants.js';
import { roundsFilter } from '../../client/utilities/rounds.js';

// eslint-disable-next-line no-unused-vars
import * as types from '../../types.js';

/**
 * Get an array of random bonuses. This method is 3-4x faster than using the randomize option in getQuery.
 * @param {Object} object - an object containing the parameters
 * @param {number[]} object.difficulties - an array of allowed difficulty levels (1-10). Pass a 0-length array, null, or undefined to select any difficulty.
 * @param {string[]} object.categories - an array of allowed categories. Pass a 0-length array, null, or undefined to select any category.
 * @param {string[]} object.subcategories - an array of allowed subcategories. Pass a 0-length array, null, or undefined to select any subcategory.
 * @param {string[]} object.alternateSubcategories - an array of allowed alternate subcategories. Pass a 0-length array, null, or undefined to select any alternate subcategory.
 * @param {string[]} [object.rounds] - an array of allowed rounds (see ROUNDS). Pass a 0-length array, null, or undefined to select any round.
 * @param {number} [object.number=1] - how many random bonuses to return. Default: 1.
 * @param {number} [object.minYear=2010] - the minimum year to select from. Default: 2010.
 * @param {number | null} [object.maxYear=null] - the maximum year to select from; null for no limit.
 * @param {number} [object.bonusLength] - if not null or undefined, only return bonuses with number of parts equal to `bonusLength`.
 * @param {boolean} [object.standardOnly=false]
 * @param {string | null} [object.username=null] - verified requester; private uploads are only sampled for their owner.
 * @returns {Promise<types.Bonus[]>}
 */
async function getRandomBonuses ({
  difficulties = DIFFICULTIES,
  categories,
  subcategories,
  alternateSubcategories = [],
  rounds,
  number = 1,
  minYear = DEFAULT_MIN_YEAR,
  maxYear = DEFAULT_MAX_YEAR,
  bonusLength,
  standardOnly = false,
  username = null
} = {}) {
  // The privacy clause lives in $and so it can't collide with the sibling
  // filter keys assigned below.
  const year = {};
  if (minYear != null) year.$gte = minYear;
  if (maxYear != null) year.$lte = maxYear; // null: no upper limit
  const aggregation = [
    { $match: { ...(Object.keys(year).length && { 'set.year': year }), $and: [questionPrivacyFilter(username)] } },
    { $sample: { size: number } },
    { $project: { reports: 0 } }
  ];

  if (difficulties?.length) {
    aggregation[0].$match.difficulty = { $in: difficulties };
  }

  if (alternateSubcategories?.length) {
    aggregation[0].$match.alternate_subcategory = { $in: alternateSubcategories.concat([null]) };
  }

  if (categories?.length) {
    aggregation[0].$match.category = { $in: categories };
  }

  if (subcategories?.length) {
    aggregation[0].$match.subcategory = { $in: subcategories };
  }

  const roundCondition = roundsFilter(rounds);
  if (roundCondition) {
    aggregation[0].$match['packet.name'] = roundCondition;
  }

  if (bonusLength && !isNaN(bonusLength)) {
    bonusLength = parseInt(bonusLength);
    aggregation[0].$match.parts = { $size: bonusLength };
    aggregation[0].$match.answers_sanitized = { $size: bonusLength };
  }

  if (standardOnly) {
    aggregation[0].$match['set.standard'] = true;
  }

  return await bonuses.aggregate(aggregation).toArray();
}

export default getRandomBonuses;
