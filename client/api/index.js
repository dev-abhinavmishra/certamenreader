import { compareSetNames, isRecentlyAdded } from '../utilities/set-series.js';
import { sanitizeRounds, sortPacketList } from '../utilities/rounds.js';

export default class api {
  static SET_LIST = [];
  static SET_META = {};
  static ROUNDS = [];
  static LEVELS = [5, 1];
  static SET_LIST_ERROR = null;

  static async readJson (response) {
    if (response.status === 401) {
      window.location.href = '/user/login?redirect=' + encodeURIComponent(window.location.pathname + window.location.search);
      throw new Error('Authentication required.');
    }

    if (!response.ok) {
      throw new Error(`Request failed with status ${response.status}.`);
    }

    return await response.json();
  }

  /**
   * @param {string} setName
   * @returns {boolean} true if the named public set was added recently.
   */
  static isSetNew (setName) {
    return !api.isSetPrivate(setName) && isRecentlyAdded(api.setAddedAt(setName));
  }

  /** @returns {string | undefined} the ISO date the named set was added. */
  static setAddedAt (setName) {
    return api.SET_META?.[setName]?.createdAt;
  }

  /**
   * @param {string} setName
   * @returns {boolean} true if the named set is a private upload of the
   *   signed-in user (the API only lists private sets to their owner).
   */
  static isSetPrivate (setName) {
    return api.SET_META?.[setName]?.private === true;
  }

  /**
     * @param {string} answerline
     * @param {string} givenAnswer
     * @returns {Promise<{
        * directive: "accept" | "prompt" | "reject",
        * directedPrompt: String | null
    * }>}
    */
  static async checkAnswer (answerline, givenAnswer, { category, question, acceptedAnswers, promptAnswers, rejectAnswers, gradingMode } = {}) {
    if (typeof givenAnswer !== 'string' || givenAnswer.trim() === '') {
      return { directive: 'reject', directedPrompt: null };
    }

    const params = new URLSearchParams({ answerline, givenAnswer });
    if (typeof category === 'string') params.set('category', category);
    if (typeof question === 'string') params.set('question', question.slice(0, 4000));
    if (Array.isArray(acceptedAnswers)) params.set('acceptedAnswers', JSON.stringify(acceptedAnswers));
    if (Array.isArray(promptAnswers)) params.set('promptAnswers', JSON.stringify(promptAnswers));
    if (Array.isArray(rejectAnswers)) params.set('rejectAnswers', JSON.stringify(rejectAnswers));
    if (gradingMode === 'strict' || gradingMode === 'regular') params.set('gradingMode', gradingMode);
    return await fetch('/api/check-answer?' + params)
      .then(response => api.readJson(response));
  }

  /**
     * @param {String} setName
     * @returns {Promise<Number>} The number of packets in the set.
     */
  static async getNumPackets (setName) {
    if (setName === undefined || setName === '') {
      return 0;
    }

    return await fetch('/api/num-packets?' + new URLSearchParams({ setName }))
      .then(response => api.readJson(response))
      .then(data => data.numPackets);
  }

  /**
   * The actual packet numbers in a set, in number order. Falls back to 1..count
   * only for an older server that does not send packetNumbers.
   * @param {String} setName
   * @returns {Promise<number[]>}
   */
  static async getPacketNumbers (setName) {
    if (setName === undefined || setName === '') {
      return [];
    }

    const data = await fetch('/api/num-packets?' + new URLSearchParams({ setName }))
      .then(response => api.readJson(response));
    if (Array.isArray(data?.packetNumbers)) {
      return data.packetNumbers.map(Number).filter(Number.isFinite).sort((a, b) => a - b);
    }
    const count = Math.max(0, Number(data?.numPackets) || 0);
    return Array.from({ length: count }, (_, i) => i + 1);
  }

  /**
     * @param {String} setName
     * @returns {Promise<{name: string, number: number}[]>} The list of packets in the set.
     */
  static async getPacketList (setName) {
    if (setName === undefined || setName === '') {
      return [];
    }

    return await fetch('/api/packet-list?' + new URLSearchParams({ setName }))
      .then(response => api.readJson(response))
      .then(data => sortPacketList(data.packets));
  }

  /**
   * The packet list for a set, with an exact-number fallback when the set has
   * no stored packet name rows.
   * @param {String} setName
   * @returns {Promise<{name: string, number: number}[]>}
   */
  static async getPacketsForSet (setName) {
    if (!setName) return [];
    const packets = await api.getPacketList(setName);
    if (packets && packets.length > 0) return sortPacketList(packets);
    const numbers = await api.getPacketNumbers(setName);
    return numbers.map(number => ({ name: `Packet ${number}`, number }));
  }

  /**
     * @param {string} setName - The name of the set.
     * @param {string | number} packetNumber - The packet number of the set.
     * @return {Promise<JSON[]>} An array containing the bonuses.
     */
  static async getPacketBonuses (setName, packetNumber) {
    if (setName === '') {
      return [];
    }

    return await fetch('/api/packet-bonuses?' + new URLSearchParams({ setName, packetNumber }))
      .then(response => api.readJson(response))
      .then(data => data.bonuses);
  }

  /**
     * @param {string} setName - The name of the set.
     * @param {string} packetNumber - The packet number of the set.
     * @return {Promise<JSON[]>} An array containing the tossups.
     */
  static async getPacketTossups (setName, packetNumber) {
    if (setName === '') {
      return [];
    }

    return await fetch('/api/packet-tossups?' + new URLSearchParams({ setName, packetNumber }))
      .then(response => api.readJson(response))
      .then(data => data.tossups);
  }

  /**
   * Fetch the bonus linked to a specific tossup.
   * @param {string} setName
   * @param {number} packetNumber
   * @param {number} tossupNumber
   * @returns {Promise<object|null>} The bonus object, or null if none exists.
   */
  static async getBonusForTossup (setName, packetNumber, tossupNumber) {
    if (!setName || packetNumber == null || tossupNumber == null) return null;

    return await fetch('/api/bonus-for-tossup?' + new URLSearchParams({ setName, packetNumber, tossupNumber }))
      .then(response => api.readJson(response))
      .then(data => data.bonus);
  }

  static async getRandomBonus ({ alternateSubcategories, categories, difficulties, maxYear, minYear, number, rounds = [], subcategories, threePartBonuses }) {
    return await fetch('/api/random-bonus?' + new URLSearchParams({ alternateSubcategories, categories, difficulties, maxYear, minYear, number, rounds, subcategories, threePartBonuses }))
      .then(response => api.readJson(response))
      .then(response => response.bonuses);
  }

  /**
     *
     * @returns {Promise<string>} A random adjective-noun pair that can be used as a name.
     */
  static async getRandomName () {
    return await fetch('/api/random-name')
      .then(response => api.readJson(response))
      .then(data => data.randomName);
  }

  static async getRandomTossup ({ alternateSubcategories, categories, difficulties, maxYear, minYear, number, rounds = [], setNames, standardOnly, subcategories }) {
    return await fetch('/api/random-tossup?' + new URLSearchParams({ alternateSubcategories, categories, difficulties, maxYear, minYear, number, rounds, setNames: Array.isArray(setNames) ? JSON.stringify(setNames) : setNames, standardOnly, subcategories }))
      .then(response => api.readJson(response))
      .then(response => response.tossups);
  }

  static getSetList () {
    return api.SET_LIST;
  }

  /** Round labels present in the data, in play order. */
  static getRounds () {
    return api.ROUNDS;
  }

  /** Canonical level values present in the data, in display order. */
  static getLevels () {
    return api.LEVELS;
  }

  /** @returns {number | null} level (5, 1 or 10) for a set name. */
  static setLevel (setName) {
    return api.SET_META?.[setName]?.level ?? null;
  }

  /** True when the data contains college packets. */
  static hasCollege () {
    return api.LEVELS.includes(10);
  }

  static async updateTossup (_id, fields) {
    return await fetch('/api/admin/update-tossup', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ _id, ...fields })
    });
  }

  static async reportQuestion (_id, reason, description) {
    const submit = document.getElementById('report-question-submit');
    if (submit) submit.disabled = true;
    try {
      const response = await fetch('/api/report-question', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ _id, reason, description })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.ok === false) {
        throw new Error(data.error || 'There was an error reporting the question.');
      }
      const reasonSelect = document.getElementById('report-question-reason');
      if (reasonSelect) reasonSelect.value = 'wrong-category';
      document.querySelectorAll('.report-question-reason').forEach(input => {
        input.checked = false;
      });
      const descriptionInput = document.getElementById('report-question-description');
      if (descriptionInput) descriptionInput.value = '';
      document.getElementById('report-question-close')?.click();
      return data;
    } finally {
      if (submit) submit.disabled = false;
    }
  }
}

async function fetchSetListOnce () {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const response = await fetch('/api/set-list', {
      signal: controller.signal,
      credentials: 'same-origin',
      cache: 'no-store'
    });
    if (response.status === 401) return { authRequired: true };
    if (!response.ok) throw new Error(`Request failed with status ${response.status}.`);
    const data = await response.json();
    if (!data || !Array.isArray(data.setList)) {
      throw new Error('The set list response has an unexpected shape.');
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

// This module used to await the fetch with no timeout or catch. One failed or
// slow /api/set-list request stopped every importing page from mounting and
// left the HTML skeleton on screen forever. Try twice, then continue with an
// empty catalog so the page still renders its fields and shows an error.
let setListResponse = null;
for (let attempt = 0; attempt < 2 && !setListResponse; attempt++) {
  try {
    setListResponse = await fetchSetListOnce();
  } catch (err) {
    api.SET_LIST_ERROR = err;
    console.error(`Could not load the set list (attempt ${attempt + 1}):`, err);
    if (attempt === 0) await new Promise(resolve => setTimeout(resolve, 250));
  }
}
if (setListResponse?.authRequired) {
  api.SET_LIST_ERROR = new Error('Authentication required.');
} else if (setListResponse) {
  api.SET_LIST = (setListResponse.setList || []).slice().sort(compareSetNames);
  api.SET_META = setListResponse.setMeta || {};
  api.ROUNDS = sanitizeRounds(setListResponse.rounds);
  api.LEVELS = Array.isArray(setListResponse.levels) && setListResponse.levels.length ? setListResponse.levels : [5, 1];
  api.SET_LIST_ERROR = null;
}
