import { sets } from './collections.js';
import { getBuiltInSetInfo, getBuiltInSetList } from '../../server/nsb-packets.js';
import { levelValueForSet } from '../../client/utilities/levels.js';
import { compareSetNames } from '../../client/utilities/set-series.js';

/**
 * @param {string | null} [username] - the verified username of the requester.
 *   Private (user-uploaded) sets are only listed for their owner; pass null
 *   (the default) to list public sets only.
 * @returns {Promise<{
 *   setList: string[],
 *   setMeta: Object<string,{createdAt?:string, private?:boolean, level?:number}>
 * }>}
 *   setList is the array of set names (legacy shape). setMeta is keyed by
 *   set name and carries createdAt for recent sets, private for the requester's
 *   own uploads, and level (5 High School, 1 Middle School, 10 College).
 */
async function getSetList (username = null) {
  const visibility = [{ private: { $ne: true } }];
  if (username) {
    visibility.push({ owner: username });
  }

  let rows = [];
  try {
    rows = await sets.find(
      { $or: visibility },
      { projection: { _id: 0, year: 1, name: 1, createdAt: 1, private: 1, difficulty: 1, division: 1 }, sort: { year: -1, name: 1 }, maxTimeMS: 4000 }
    ).toArray();
  } catch (err) {
    // The built-in sets do not need the database. A database outage, timeout
    // or connection limit must not stop the question bank from loading.
    console.error('Could not read sets for set list:', err.message);
  }
  const setList = [];
  const setMeta = {};
  for (const r of rows) {
    if (!r || typeof r.name !== 'string' || !r.name.trim()) continue;
    const meta = {};
    if (r.createdAt) {
      const created = new Date(r.createdAt);
      if (!Number.isNaN(created.getTime())) meta.createdAt = created.toISOString();
    }
    if (r.private) meta.private = true;
    let level = null;
    try {
      level = levelValueForSet(r.name, r);
    } catch { /* keep the set listed even if its metadata is malformed */ }
    if (level) meta.level = level;
    setList.push(r.name);
    if (Object.keys(meta).length) setMeta[r.name] = meta;
  }
  const seen = new Set(setList);
  for (const name of getBuiltInSetList()) {
    if (!seen.has(name)) {
      setList.push(name);
      seen.add(name);
    }
    let level = null;
    try {
      level = levelValueForSet(name, getBuiltInSetInfo(name));
    } catch { /* keep the built-in set listed */ }
    if (level) {
      setMeta[name] = { ...(setMeta[name] || {}), level };
    }
  }
  const orderedSetList = setList.slice().sort(compareSetNames);
  return { setList: orderedSetList, setMeta };
}

export default getSetList;
