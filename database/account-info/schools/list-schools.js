import { schools } from '../collections.js';

const US_STATE_NAMES = {
  AL: 'Alabama',
  AK: 'Alaska',
  AZ: 'Arizona',
  AR: 'Arkansas',
  CA: 'California',
  CO: 'Colorado',
  CT: 'Connecticut',
  DE: 'Delaware',
  DC: 'District of Columbia',
  FL: 'Florida',
  GA: 'Georgia',
  HI: 'Hawaii',
  ID: 'Idaho',
  IL: 'Illinois',
  IN: 'Indiana',
  IA: 'Iowa',
  KS: 'Kansas',
  KY: 'Kentucky',
  LA: 'Louisiana',
  ME: 'Maine',
  MD: 'Maryland',
  MA: 'Massachusetts',
  MI: 'Michigan',
  MN: 'Minnesota',
  MS: 'Mississippi',
  MO: 'Missouri',
  MT: 'Montana',
  NE: 'Nebraska',
  NV: 'Nevada',
  NH: 'New Hampshire',
  NJ: 'New Jersey',
  NM: 'New Mexico',
  NY: 'New York',
  NC: 'North Carolina',
  ND: 'North Dakota',
  OH: 'Ohio',
  OK: 'Oklahoma',
  OR: 'Oregon',
  PA: 'Pennsylvania',
  RI: 'Rhode Island',
  SC: 'South Carolina',
  SD: 'South Dakota',
  TN: 'Tennessee',
  TX: 'Texas',
  UT: 'Utah',
  VT: 'Vermont',
  VA: 'Virginia',
  WA: 'Washington',
  WV: 'West Virginia',
  WI: 'Wisconsin',
  WY: 'Wyoming'
};

function escapeRegex (value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * List or search schools.
 *
 * With no query, returns every school sorted by state then name (the old
 * plain-list behaviour). With a query, matches names case-insensitively and
 * ranks names that start with the query before names that only contain it,
 * then by state code. Optional skip and limit make paging possible.
 *
 * @param {Object} [options]
 * @param {string} [options.q]
 * @param {number} [options.limit]
 * @param {number} [options.skip]
 * @param {boolean} [options.includeStateSearch] - admin search by state code/name
 * @returns {Promise<Array<{_id, name, state, createdAt}>>}
 */
async function listSchools ({ q = '', limit, skip = 0, includeStateSearch = false } = {}) {
  const term = String(q ?? '').trim().slice(0, 100);
  const safeSkip = Number.isFinite(Number(skip)) ? Math.max(0, Math.floor(Number(skip))) : 0;
  const safeLimit = Number.isFinite(Number(limit)) && Number(limit) > 0
    ? Math.floor(Number(limit))
    : null;

  if (!term) {
    const cursor = schools.aggregate([
      { $sort: { state: 1, name: 1 } },
      ...(safeSkip ? [{ $skip: safeSkip }] : []),
      ...(safeLimit ? [{ $limit: safeLimit }] : [])
    ]);
    return await cursor.toArray();
  }

  const escaped = escapeRegex(term);
  const nameFilter = { name: { $regex: escaped, $options: 'i' } };
  let match = nameFilter;

  if (includeStateSearch) {
    const lower = term.toLowerCase();
    const exactState = Object.entries(US_STATE_NAMES)
      .find(([code, name]) => code.toLowerCase() === lower || name.toLowerCase() === lower);
    if (exactState) {
      // An exact state code or state name selects that state only.
      match = { state: exactState[0] };
    } else {
      const stateCodes = Object.entries(US_STATE_NAMES)
        .filter(([code, name]) => code.toLowerCase().includes(lower) || name.toLowerCase().includes(lower))
        .map(([code]) => code);
      match = stateCodes.length
        ? { $or: [nameFilter, { state: { $in: stateCodes } }] }
        : nameFilter;
    }
  }

  const pipeline = [
    { $match: match },
    {
      $addFields: {
        _prefixRank: {
          $cond: [
            { $regexMatch: { input: '$name', regex: `^${escaped}`, options: 'i' } },
            0,
            1
          ]
        }
      }
    },
    { $sort: { _prefixRank: 1, state: 1, name: 1 } },
    { $project: { _prefixRank: 0 } }
  ];
  if (safeSkip) pipeline.push({ $skip: safeSkip });
  if (safeLimit) pipeline.push({ $limit: safeLimit });

  return await schools.aggregate(pipeline).toArray();
}

export default listSchools;
