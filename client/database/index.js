import { stringifyBonus, stringifyTossup } from './stringify.js';
import { downloadQuestionsAsText, downloadBonusesAsCSV, downloadTossupsAsCSV, downloadQuestionsAsJSON } from './download.js';
import account from '../accounts.js';
import api from '../api/index.js';
import star from '../auth/star.js';
import { getBonusPartLabel } from '../utilities/index.js';
import { insertTokensIntoHTML } from '../utilities/insert-tokens-into-html.js';
import { activeListenKey, listenSupported, onListenChange, stopListening, toggleBonusListen, toggleTossupListen } from '../utilities/listen.js';
import { initSegmented, showToast } from '../utilities/motion.js';
import { ROUNDS, roundLabel, roundPageUrl, sanitizeRounds } from '../utilities/rounds.js';
import { setsInSeries } from '../utilities/set-series.js';
import { formatAnswerline } from '../utilities/strings.js';
const paginationShiftLength = window.screen.width > 992 ? 10 : 5;
const CATEGORIES = ['Mythology', 'Roman History', 'Latin Literature', 'Language', 'Culture'];
const LEVEL_NAMES = {
  1: 'Novice',
  5: 'Intermediate',
  10: 'Advanced'
};
const SCOPE_OPTIONS = [{
  value: 'all',
  label: 'All text'
}, {
  value: 'answer',
  label: 'Answerline'
}, {
  value: 'strict',
  label: 'Exact answer'
}, {
  value: 'question',
  label: 'Question'
}];
const TYPE_OPTIONS = [{
  value: 'all',
  label: 'All'
}, {
  value: 'tossup',
  label: 'Tossups'
}, {
  value: 'bonus',
  label: 'Boni'
}];
const RECENT_KEY = 'db-recent-searches';
const MAX_RECENT = 6;
const SINGLEPLAYER_QUERY_KEY = 'singleplayer-tossup-query';
const SINGLEPLAYER_QUERY_VERSION = '04-26-2026';
function loadRecentSearches() {
  try {
    const raw = JSON.parse(window.localStorage.getItem(RECENT_KEY));
    return Array.isArray(raw) ? raw.filter(item => item && typeof item.label === 'string').slice(0, MAX_RECENT) : [];
  } catch {
    return [];
  }
}
function saveRecentSearch(entry) {
  if (!entry || !entry.label) return loadRecentSearches();
  const prev = loadRecentSearches().filter(item => item.key !== entry.key);
  const next = [entry, ...prev].slice(0, MAX_RECENT);
  try {
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {/* ignore storage quota errors */}
  return next;
}
function clearRecentSearches() {
  try {
    window.localStorage.removeItem(RECENT_KEY);
  } catch {/* ignore */}
  return [];
}
function practiceSetInSingleplayer(setName) {
  if (!setName) return;
  try {
    const existing = JSON.parse(window.localStorage.getItem(SINGLEPLAYER_QUERY_KEY) || 'null') || {};
    const next = {
      alternateSubcategories: [],
      categories: [],
      difficulties: [],
      minYear: 2010,
      maxYear: null,
      rounds: [],
      standardOnly: false,
      subcategories: [],
      ...existing,
      setName,
      setNames: [setName],
      packetNumbers: [],
      version: SINGLEPLAYER_QUERY_VERSION
    };
    window.localStorage.setItem(SINGLEPLAYER_QUERY_KEY, JSON.stringify(next));
  } catch {/* ignore */}
  window.location.href = '/singleplayer/tossups';
}
function scopeToApiParams(scope) {
  if (scope === 'strict') return {
    searchType: 'answer',
    strictAnswer: true
  };
  if (scope === 'answer') return {
    searchType: 'answer',
    strictAnswer: false
  };
  if (scope === 'question') return {
    searchType: 'question',
    strictAnswer: false
  };
  return {
    searchType: 'all',
    strictAnswer: false
  };
}
function apiParamsToScope(searchType, strictAnswer) {
  if (strictAnswer) return 'strict';
  if (searchType === 'answer') return 'answer';
  if (searchType === 'question') return 'question';
  return 'all';
}
function parseListParam(raw) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.map(String).filter(Boolean);
  } catch {/* fall back to CSV */}
  return String(raw).split(',').map(s => s.trim()).filter(Boolean);
}
function parseStateFromUrl(search) {
  const params = new URLSearchParams(search);
  const hasAny = Array.from(params.keys()).length > 0;
  const queryString = params.get('queryString') ?? params.get('q') ?? '';
  const categories = parseListParam(params.get('categories')).filter(c => CATEGORIES.includes(c));
  const difficulties = parseListParam(params.get('difficulties')).map(n => parseInt(n, 10)).filter(n => n === 1 || n === 5 || n === 10);
  const rounds = sanitizeRounds(parseListParam(params.get('rounds')));
  let setNames = [];
  const series = params.get('series');
  if (series) {
    setNames = setsInSeries(api.getSetList(), series);
  } else if (params.get('setNames')) {
    setNames = parseListParam(params.get('setNames'));
  } else if (params.get('setName')) {
    setNames = [params.get('setName')];
  }
  const minYear = params.get('minYear') ?? '';
  const maxYear = params.get('maxYear') ?? '';
  const strictAnswer = params.get('strictAnswer') === 'true';
  const searchType = params.get('searchType') || (strictAnswer ? 'answer' : 'all');
  const scope = apiParamsToScope(searchType, strictAnswer);
  const rawQuestionType = params.get('questionType');
  const questionType = ['tossup', 'bonus', 'all'].includes(rawQuestionType) ? rawQuestionType : 'all';
  const regex = params.get('regex') === 'true';
  const exactPhrase = params.get('exactPhrase') === 'true';
  const ignoreWordOrder = params.get('ignoreWordOrder') === 'true';
  const randomize = params.get('randomize') === 'true';
  const maxReturnLength = params.get('maxReturnLength') ?? '';
  const tossupPagination = Math.max(1, parseInt(params.get('tossupPagination'), 10) || 1);
  const bonusPagination = Math.max(1, parseInt(params.get('bonusPagination'), 10) || 1);
  const rawTab = params.get('tab');
  const activeTab = rawTab === 'bonuses' ? 'bonuses' : questionType === 'bonus' ? 'bonuses' : 'tossups';
  return {
    hasAny,
    queryString,
    categories,
    difficulties,
    rounds,
    setNames,
    minYear,
    maxYear,
    scope,
    questionType,
    regex,
    exactPhrase,
    ignoreWordOrder,
    randomize,
    maxReturnLength,
    tossupPagination,
    bonusPagination,
    activeTab
  };
}
function buildQueryParams(cfg, {
  overrideQuestionType
} = {}) {
  const {
    searchType,
    strictAnswer
  } = scopeToApiParams(cfg.scope);
  const qType = overrideQuestionType || cfg.questionType || 'all';
  const params = new URLSearchParams();
  params.set('queryString', cfg.queryString || '');
  if (cfg.categories?.length) params.set('categories', cfg.categories.join(','));
  if (cfg.difficulties?.length) params.set('difficulties', cfg.difficulties.join(','));
  if (cfg.rounds?.length) params.set('rounds', cfg.rounds.join(','));
  if (cfg.setNames?.length === 1) {
    params.set('setName', cfg.setNames[0]);
    params.set('setNames', JSON.stringify(cfg.setNames));
  } else if (cfg.setNames?.length > 1) {
    params.set('setNames', JSON.stringify(cfg.setNames));
  }
  if (cfg.minYear) params.set('minYear', String(cfg.minYear));
  if (cfg.maxYear) params.set('maxYear', String(cfg.maxYear));
  params.set('questionType', qType);
  params.set('searchType', searchType);
  if (strictAnswer) params.set('strictAnswer', 'true');
  if (!strictAnswer && cfg.regex) params.set('regex', 'true');
  if (!strictAnswer && !cfg.regex && cfg.exactPhrase) params.set('exactPhrase', 'true');
  if (!strictAnswer && !cfg.regex && cfg.ignoreWordOrder) params.set('ignoreWordOrder', 'true');
  if (cfg.randomize) params.set('randomize', 'true');
  if (cfg.maxReturnLength) params.set('maxReturnLength', String(cfg.maxReturnLength));
  params.set('tossupPagination', String(cfg.tossupPagination || 1));
  params.set('bonusPagination', String(cfg.bonusPagination || 1));
  return params;
}
async function readQueryResponse(response) {
  if (response.status === 401) {
    window.location.href = '/user/login?redirect=' + encodeURIComponent(window.location.pathname + window.location.search);
    throw new Error('Authentication required.');
  }
  if (response.status === 400) {
    const text = await response.text().catch(() => '');
    throw new Error(text || 'Invalid query. Check your search syntax or regular expression.');
  }
  if (!response.ok) {
    throw new Error(`Request failed with status ${response.status}.`);
  }
  return await response.json();
}
function getMatchIndices(clean = '', regex) {
  const iterator = clean.matchAll(regex);
  const starts = [];
  const ends = [];
  let data = iterator.next();
  while (data.done === false) {
    starts.push(data.value.index);
    ends.push(data.value.index + data.value[0].length);
    data = iterator.next();
  }
  return {
    starts,
    ends
  };
}
function safeRegExp(pattern) {
  try {
    return new RegExp(pattern, 'ig');
  } catch {
    return null;
  }
}
function highlightTossupQuery({
  tossup,
  regExp,
  searchType = 'all',
  ignoreWordOrder,
  queryString
}) {
  const words = ignoreWordOrder ? queryString.split(' ').filter(Boolean).map(w => safeRegExp(w)).filter(Boolean) : regExp ? [regExp] : [];
  for (const word of words) {
    if (searchType === 'question' || searchType === 'all') {
      const questionSanitized = tossup.question_sanitized ?? tossup.question ?? '';
      const {
        starts,
        ends
      } = getMatchIndices(questionSanitized, word);
      tossup.question = insertTokensIntoHTML(tossup.question ?? '', questionSanitized, [starts, ends]);
    }
    if (searchType === 'answer' || searchType === 'all') {
      const answerSanitized = tossup.answer_sanitized ?? tossup.answer ?? '';
      const {
        starts,
        ends
      } = getMatchIndices(answerSanitized, word);
      tossup.answer = insertTokensIntoHTML(tossup.answer ?? '', answerSanitized, [starts, ends]);
    }
  }
  return tossup;
}
function highlightBonusQuery({
  bonus,
  regExp,
  searchType = 'all',
  ignoreWordOrder,
  queryString
}) {
  const words = ignoreWordOrder ? queryString.split(' ').filter(Boolean).map(w => safeRegExp(w)).filter(Boolean) : regExp ? [regExp] : [];
  for (const word of words) {
    if (searchType === 'question' || searchType === 'all') {
      {
        const leadinSanitized = bonus.leadin_sanitized ?? bonus.leadin ?? '';
        const {
          starts,
          ends
        } = getMatchIndices(leadinSanitized, word);
        bonus.leadin = insertTokensIntoHTML(bonus.leadin ?? '', leadinSanitized, [starts, ends]);
      }
      for (let i = 0; i < bonus.parts.length; i++) {
        const partSanitized = bonus.parts_sanitized?.[i] ?? bonus.parts[i] ?? '';
        const {
          starts,
          ends
        } = getMatchIndices(partSanitized, word);
        bonus.parts[i] = insertTokensIntoHTML(bonus.parts[i] ?? '', partSanitized, [starts, ends]);
      }
    }
    if (searchType === 'answer' || searchType === 'all') {
      for (let i = 0; i < bonus.answers.length; i++) {
        const answerSanitized = bonus.answers_sanitized?.[i] ?? bonus.answers[i] ?? '';
        const {
          starts,
          ends
        } = getMatchIndices(answerSanitized, word);
        bonus.answers[i] = insertTokensIntoHTML(bonus.answers[i] ?? '', answerSanitized, [starts, ends]);
      }
    }
  }
  return bonus;
}
function buildHighlightedCopy(items, kind, {
  modifiedQueryString,
  queryString,
  searchType,
  ignoreWordOrder
}) {
  const copy = JSON.parse(JSON.stringify(items));
  if (!queryString) return copy;
  const regExp = safeRegExp(modifiedQueryString);
  for (let i = 0; i < copy.length; i++) {
    if (kind === 'tossup') {
      copy[i] = highlightTossupQuery({
        tossup: copy[i],
        regExp,
        searchType,
        ignoreWordOrder,
        queryString
      });
    } else {
      copy[i] = highlightBonusQuery({
        bonus: copy[i],
        regExp,
        searchType,
        ignoreWordOrder,
        queryString
      });
    }
  }
  return copy;
}
function arrayBetween(start, end) {
  if (end <= start) return [];
  return Array(end - start).fill().map((_, idx) => start + idx);
}
function selectionLabel(setNames) {
  if (!setNames || setNames.length === 0) return 'Any set';
  if (setNames.length === 1) return setNames[0];
  if (setNames.length <= 2) return setNames.join(', ');
  return `${setNames.length} sets`;
}
function unifiedSetFilterSummary(setNames, difficulties, minYear, maxYear) {
  const parts = [];
  if (setNames && setNames.length > 0) {
    parts.push(selectionLabel(setNames));
  }
  if (difficulties && difficulties.length > 0) {
    parts.push(difficulties.length === 1 ? LEVEL_NAMES[difficulties[0]] : `${difficulties.length} levels`);
  }
  if (minYear || maxYear) {
    parts.push(`${minYear || 'Any'}–${maxYear || 'Present'}`);
  }
  return parts.length ? parts.join(' · ') : 'Sets · Level · Year';
}

// ── Reusable Animated Segmented Control wrapper for React ──────────────────
function SegmentedControl({
  options,
  value,
  onChange,
  ariaLabel,
  className = ''
}) {
  const ref = React.useRef(null);
  const controllerRef = React.useRef(null);
  const onChangeRef = React.useRef(onChange);
  onChangeRef.current = onChange;
  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    controllerRef.current = initSegmented(el, nextVal => {
      onChangeRef.current(nextVal);
    });
  }, []);
  React.useEffect(() => {
    controllerRef.current?.setValue(value, {
      silent: true
    });
    window.requestAnimationFrame(() => controllerRef.current?.sync(false));
  }, [value, options.map(o => `${o.value}:${o.count ?? ''}`).join('|')]);
  return /*#__PURE__*/React.createElement("div", {
    ref: ref,
    className: `m-segmented ${className}`.trim(),
    role: "tablist",
    "aria-label": ariaLabel
  }, /*#__PURE__*/React.createElement("span", {
    className: "m-segmented__thumb",
    "aria-hidden": "true"
  }), options.map(opt => {
    const active = opt.value === value;
    return /*#__PURE__*/React.createElement("button", {
      key: opt.value,
      type: "button",
      role: "tab",
      className: `m-segmented__btn ${active ? 'is-active' : ''}`,
      "data-value": opt.value,
      "aria-selected": active ? 'true' : 'false'
    }, /*#__PURE__*/React.createElement("span", null, opt.label), opt.count != null && /*#__PURE__*/React.createElement("span", {
      className: "m-segmented__count"
    }, opt.count.toLocaleString()));
  }));
}

// ── Skeleton Cards Component ──────────────────────────────────────────────
function SkeletonCards({
  count = 4,
  showSlowNote = false
}) {
  return /*#__PURE__*/React.createElement("div", {
    className: "m-skeleton-stack",
    role: "status",
    "aria-label": "Loading search results"
  }, Array.from({
    length: count
  }, (_, i) => /*#__PURE__*/React.createElement("div", {
    className: "m-skeleton-card",
    key: `sk-${i}`
  }, /*#__PURE__*/React.createElement("div", {
    className: "m-skeleton-card__top"
  }, /*#__PURE__*/React.createElement("span", {
    className: "m-skeleton m-skeleton--pill",
    style: {
      width: `${95 + i % 3 * 24}px`
    }
  }), /*#__PURE__*/React.createElement("span", {
    className: "m-skeleton m-skeleton--line",
    style: {
      width: '140px'
    }
  })), /*#__PURE__*/React.createElement("span", {
    className: "m-skeleton m-skeleton--line",
    style: {
      width: '97%'
    }
  }), /*#__PURE__*/React.createElement("span", {
    className: "m-skeleton m-skeleton--line",
    style: {
      width: '92%'
    }
  }), /*#__PURE__*/React.createElement("span", {
    className: "m-skeleton m-skeleton--line",
    style: {
      width: '74%'
    }
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginTop: '0.25rem'
    }
  }, /*#__PURE__*/React.createElement("span", {
    className: "m-skeleton m-skeleton--line",
    style: {
      width: '38%'
    }
  }), /*#__PURE__*/React.createElement("span", {
    className: "m-skeleton m-skeleton--pill",
    style: {
      width: '78px',
      height: '22px'
    }
  })))), /*#__PURE__*/React.createElement("div", {
    className: `m-skeleton-status ${showSlowNote ? 'is-visible' : ''}`
  }, "Taking longer than usual \u2014 still loading\u2026"));
}

// ── Spoiler-Safe Answer Block with smooth .m-reveal alternates ────────────
function AnswerLine({
  rawAnswer,
  highlightedAnswer,
  acceptedAnswers,
  promptAnswers,
  hideAnswerline,
  revealed,
  onReveal,
  othersOpen,
  onToggleOthers,
  hasSearchQuery
}) {
  const accepted = (Array.isArray(acceptedAnswers) ? acceptedAnswers : []).filter(a => typeof a === 'string' && a.trim());
  const prompts = (Array.isArray(promptAnswers) ? promptAnswers : []).filter(a => typeof a === 'string' && a.trim());
  const others = accepted.length > 1 ? accepted.slice(1) : [];
  const hasMore = others.length > 0 || prompts.length > 0;
  const isBlurred = hideAnswerline && !revealed;
  let mainHtml = highlightedAnswer ?? rawAnswer ?? '';
  if (!hasSearchQuery) {
    const directives = String(rawAnswer ?? '').match(/\[[^\]]+\]/g) ?? [];
    mainHtml = others.length ? formatAnswerline([accepted[0], ...directives].join(' ')) : formatAnswerline(rawAnswer ?? '');
  }
  function handleClick(e) {
    if (e.target.closest('a')) return;
    if (isBlurred) {
      onReveal();
    } else if (hasMore) {
      onToggleOthers();
    }
  }
  function handleKeyDown(e) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      handleClick(e);
    }
  }
  return /*#__PURE__*/React.createElement("div", {
    className: `db-answer ${isBlurred ? 'is-blurred' : ''} ${hasMore ? 'has-more' : ''}`,
    role: isBlurred || hasMore ? 'button' : undefined,
    tabIndex: isBlurred || hasMore ? 0 : undefined,
    "aria-expanded": hasMore ? othersOpen ? 'true' : 'false' : undefined,
    "aria-label": isBlurred ? 'Reveal answer' : hasMore ? 'Toggle accepted and prompt answers' : undefined,
    onClick: handleClick,
    onKeyDown: handleKeyDown
  }, /*#__PURE__*/React.createElement("div", {
    className: "db-answer__row"
  }, /*#__PURE__*/React.createElement("span", {
    className: "db-answer__label"
  }, "ANSWER"), /*#__PURE__*/React.createElement("span", {
    className: "db-answer__text"
  }, /*#__PURE__*/React.createElement("span", {
    dangerouslySetInnerHTML: {
      __html: mainHtml
    }
  }), hasMore && !isBlurred && /*#__PURE__*/React.createElement("span", {
    className: "db-answer__more"
  }, othersOpen ? 'Hide alternates' : others.length ? `+${others.length} more` : 'Prompts')), isBlurred && /*#__PURE__*/React.createElement("span", {
    className: "db-answer__reveal-hint"
  }, "Click or press ", /*#__PURE__*/React.createElement("kbd", null, "A"))), hasMore && /*#__PURE__*/React.createElement("div", {
    className: "m-reveal db-answer__others-wrap",
    "data-open": !isBlurred && othersOpen ? 'true' : 'false'
  }, /*#__PURE__*/React.createElement("div", {
    className: "m-reveal__inner"
  }, /*#__PURE__*/React.createElement("div", {
    className: "db-answer__others"
  }, others.length > 0 && /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("span", {
    className: "db-answer__sub-label"
  }, "Also accept"), ' ', /*#__PURE__*/React.createElement("span", {
    dangerouslySetInnerHTML: {
      __html: others.map(formatAnswerline).join(' <span class="db-answer__sep">·</span> ')
    }
  })), prompts.length > 0 && /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("span", {
    className: "db-answer__sub-label"
  }, "Prompt on"), ' ', /*#__PURE__*/React.createElement("span", {
    dangerouslySetInnerHTML: {
      __html: prompts.map(formatAnswerline).join(' <span class="db-answer__sep">·</span> ')
    }
  }))))));
}

// ── Inline Icons ──────────────────────────────────────────────────────────
const StarIcon = ({
  filled
}) => filled ? /*#__PURE__*/React.createElement("svg", {
  width: "14",
  height: "14",
  viewBox: "0 0 16 16",
  fill: "currentColor",
  "aria-hidden": "true"
}, /*#__PURE__*/React.createElement("path", {
  d: "M3.612 15.443c-.386.198-.824-.149-.746-.592l.83-4.73L.173 6.765c-.329-.314-.158-.888.283-.95l4.898-.696L7.538.792c.197-.39.73-.39.927 0l2.184 4.327 4.898.696c.441.062.612.636.282.95l-3.522 3.356.83 4.73c.078.443-.36.79-.746.592L8 13.187l-4.389 2.256z"
})) : /*#__PURE__*/React.createElement("svg", {
  width: "14",
  height: "14",
  viewBox: "0 0 16 16",
  fill: "currentColor",
  "aria-hidden": "true"
}, /*#__PURE__*/React.createElement("path", {
  d: "M2.866 14.85c-.078.444.36.791.746.593l4.39-2.256 4.389 2.256c.386.198.824-.149.746-.592l-.83-4.73 3.522-3.356c.33-.314.16-.888-.282-.95l-4.898-.696L8.465.792a.513.513 0 0 0-.927 0L5.354 5.12l-4.898.696c-.441.062-.612.636-.283.95l3.523 3.356-.83 4.73zm4.905-2.767-3.686 1.894.694-3.957a.565.565 0 0 0-.163-.505L1.71 6.745l4.052-.576a.525.525 0 0 0 .393-.288L8 2.223l1.847 3.658a.525.525 0 0 0 .393.288l4.052.575-2.906 2.77a.565.565 0 0 0-.163.506l.694 3.957-3.686-1.894a.503.503 0 0 0-.461 0z"
}));
const CopyIcon = () => /*#__PURE__*/React.createElement("svg", {
  width: "14",
  height: "14",
  viewBox: "0 0 16 16",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: "1.5",
  "aria-hidden": "true"
}, /*#__PURE__*/React.createElement("rect", {
  x: "5.5",
  y: "5.5",
  width: "8",
  height: "8",
  rx: "1.5"
}), /*#__PURE__*/React.createElement("path", {
  d: "M3.5 10.5H3a1.5 1.5 0 0 1-1.5-1.5V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5"
}));
const CheckIcon = () => /*#__PURE__*/React.createElement("svg", {
  width: "14",
  height: "14",
  viewBox: "0 0 16 16",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: "2",
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": "true"
}, /*#__PURE__*/React.createElement("path", {
  d: "M3 8.5 6.5 12 13 4.5"
}));

// Toggles the shared Listen reader for one card. All cards use the same
// controller, so starting one question stops whichever question was reading.
function ListenButton({
  listenKey,
  title = 'Listen to question',
  onToggle,
  className = 'db-act-btn m-pressable'
}) {
  const [listening, setListening] = React.useState(() => activeListenKey() === listenKey);
  React.useEffect(() => {
    const update = () => setListening(activeListenKey() === listenKey);
    update();
    const unsubscribe = onListenChange(update);
    return () => {
      unsubscribe();
      if (activeListenKey() === listenKey) stopListening();
    };
  }, [listenKey]);
  if (!listenSupported()) return null;
  const label = listening ? 'Stop reading' : title;
  return /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: `${className} ${listening ? 'db-act-btn--accent' : ''}`.trim(),
    onClick: e => {
      e.preventDefault();
      e.stopPropagation();
      onToggle();
    },
    title: label,
    "aria-label": label,
    "aria-pressed": listening ? 'true' : 'false'
  }, /*#__PURE__*/React.createElement("span", null, listening ? 'Stop' : 'Listen'));
}
function RoundLink({
  question
}) {
  return /*#__PURE__*/React.createElement("a", {
    className: "db-card__round",
    href: roundPageUrl(question.set.name, question.packet.number),
    title: "Read the whole round"
  }, roundLabel(question.packet));
}

// ── Editorial Tossup Card ─────────────────────────────────────────────────
function Citations({
  sources
}) {
  return sources.length ? sources.map(s => /*#__PURE__*/React.createElement("span", {
    className: "db-sources__cite",
    key: s
  }, s)) : /*#__PURE__*/React.createElement("span", {
    className: "db-sources__none"
  }, "No source found");
}

// The book and page each clue was found on, from `clueSources` in the API.
function TossupSources({
  clues,
  open
}) {
  return /*#__PURE__*/React.createElement("div", {
    className: "m-reveal",
    "data-open": open ? 'true' : 'false'
  }, /*#__PURE__*/React.createElement("div", {
    className: "m-reveal__inner"
  }, /*#__PURE__*/React.createElement("ol", {
    className: "db-sources__list"
  }, clues.map(({
    text,
    sources
  }, i) => /*#__PURE__*/React.createElement("li", {
    key: i
  }, /*#__PURE__*/React.createElement("span", {
    className: "db-sources__clue"
  }, text), /*#__PURE__*/React.createElement(Citations, {
    sources: sources
  }))))));
}
function PartSources({
  bonus,
  part,
  open
}) {
  const clue = bonus.clueSources?.find(c => c.part === part);
  if (!clue) return null;
  return /*#__PURE__*/React.createElement("div", {
    className: "m-reveal",
    "data-open": open ? 'true' : 'false'
  }, /*#__PURE__*/React.createElement("div", {
    className: "m-reveal__inner"
  }, /*#__PURE__*/React.createElement("div", {
    className: "db-sources__part"
  }, /*#__PURE__*/React.createElement(Citations, {
    sources: clue.sources
  }))));
}
function SourcesToggle({
  open,
  onToggle
}) {
  return /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: "db-boni-toggle m-pressable",
    onClick: e => {
      e.preventDefault();
      e.stopPropagation();
      onToggle();
    },
    "aria-expanded": open ? 'true' : 'false'
  }, open ? 'Hide sources' : 'Show sources');
}
function TossupCard({
  tossup,
  highlightedTossup,
  hideAnswerline,
  revealGeneration,
  fontSize = 16,
  isFocused,
  onFocusCard,
  isStarred,
  onToggleStar,
  hasSearchQuery,
  cardRef,
  actionSignal
}) {
  const _id = tossup._id;
  const [copied, setCopied] = React.useState(false);
  const [revealed, setRevealed] = React.useState(false);
  const [othersOpen, setOthersOpen] = React.useState(false);
  const [sourcesOpen, setSourcesOpen] = React.useState(false);
  const [boniOpen, setBoniOpen] = React.useState(false);
  const [boniLoading, setBoniLoading] = React.useState(false);
  const [boniError, setBoniError] = React.useState(null);
  const [linkedBonus, setLinkedBonus] = React.useState(undefined); // undefined = not fetched, null = none
  const [boniRevealed, setBoniRevealed] = React.useState({});

  // Reset per-card reveal whenever global hideAnswerline toggles or "Reveal all" fires
  React.useEffect(() => {
    setRevealed(false);
    setBoniRevealed({});
    // Do not let already-queued answers play after Quiz mode turns on.
    if (hideAnswerline && activeListenKey() === `db-tossup-${_id}`) stopListening();
  }, [hideAnswerline]);
  React.useEffect(() => {
    if (revealGeneration > 0) {
      setRevealed(true);
      if (linkedBonus?.parts) {
        const all = {};
        linkedBonus.parts.forEach((_, idx) => {
          all[idx] = true;
        });
        setBoniRevealed(all);
      }
    }
  }, [revealGeneration]);

  // Keyboard action signals routed to this focused card
  React.useEffect(() => {
    if (!actionSignal || actionSignal.id !== _id) return;
    if (actionSignal.type === 'answer') {
      if (hideAnswerline && !revealed) {
        setRevealed(true);
      } else if (hideAnswerline && revealed) {
        setRevealed(false);
      } else {
        setOthersOpen(prev => !prev);
      }
    } else if (actionSignal.type === 'boni') {
      handleToggleBoni();
    } else if (actionSignal.type === 'copy') {
      handleCopy();
    }
  }, [actionSignal]);
  function handleCopy(e) {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    const textdata = stringifyTossup(tossup);
    navigator.clipboard.writeText(textdata).then(() => {
      setCopied(true);
      showToast('Tossup copied to clipboard', {
        type: 'success',
        duration: 2200
      });
      setTimeout(() => setCopied(false), 1600);
    }).catch(() => {
      showToast('Could not copy to clipboard', {
        type: 'error'
      });
    });
  }
  function handleReport(e) {
    e.preventDefault();
    e.stopPropagation();
    const idInput = document.getElementById('report-question-id');
    if (idInput) idInput.value = _id;
    const modalEl = document.getElementById('report-question-modal');
    if (modalEl && window.bootstrap?.Modal) {
      window.bootstrap.Modal.getOrCreateInstance(modalEl).show();
    }
  }
  function handleStats(e) {
    e.preventDefault();
    e.stopPropagation();
    const idInput = document.getElementById('tossup-stats-question-id');
    const bodyEl = document.getElementById('tossup-stats-body');
    if (idInput) idInput.value = _id;
    if (bodyEl) {
      bodyEl.innerHTML = '<div class="m-skeleton-stack"><span class="m-skeleton m-skeleton--line" style="width:85%"></span><span class="m-skeleton m-skeleton--line" style="width:70%"></span><span class="m-skeleton m-skeleton--line" style="width:60%"></span></div>';
    }
    const modalEl = document.getElementById('tossup-stats-modal');
    if (modalEl && window.bootstrap?.Modal) {
      window.bootstrap.Modal.getOrCreateInstance(modalEl).show();
    }
    fetch('/auth/question-stats/single-tossup?' + new URLSearchParams({
      tossup_id: _id
    })).then(response => {
      switch (response.status) {
        case 401:
          if (bodyEl) bodyEl.textContent = 'Sign in with a verified account to view question stats.';
          account.deleteUsername();
          throw new Error('Unauthenticated');
        case 403:
          if (bodyEl) bodyEl.textContent = 'Verify your account email to view question stats.';
          throw new Error('Forbidden');
      }
      return response.json();
    }).then(({
      stats
    }) => {
      if (!bodyEl) return;
      if (!stats) {
        bodyEl.textContent = 'No stats found for this question yet.';
        return;
      }
      const averageCelerity = stats.numCorrect > 0 ? stats.totalCorrectCelerity / stats.numCorrect : 0;
      bodyEl.innerHTML = `
          <ul class="list-group">
            <li class="list-group-item d-flex justify-content-between align-items-center">TUH<span>${stats.count}</span></li>
            <li class="list-group-item d-flex justify-content-between align-items-center">10s<span>${stats['10s']}</span></li>
            <li class="list-group-item d-flex justify-content-between align-items-center">Average celerity<span>${averageCelerity.toFixed(3)}</span></li>
            <li class="list-group-item d-flex justify-content-between align-items-center">Total points<span>${stats.totalPoints}</span></li>
            <li class="list-group-item d-flex justify-content-between align-items-center">PPTU<span>${stats.pptu.toFixed(2)}</span></li>
          </ul>`;
    }).catch(error => {
      if (error.message !== 'Unauthenticated' && error.message !== 'Forbidden' && bodyEl) {
        bodyEl.textContent = 'Could not load question stats.';
      }
    });
  }
  async function handleToggleBoni(e) {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    if (boniOpen) {
      setBoniOpen(false);
      return;
    }
    setBoniOpen(true);
    if (linkedBonus !== undefined) return;
    setBoniLoading(true);
    setBoniError(null);
    try {
      const b = await api.getBonusForTossup(tossup.set?.name, tossup.packet?.number, tossup.questionNumber ?? tossup.number);
      setLinkedBonus(b || null);
    } catch (err) {
      setBoniError('Could not load linked boni.');
    } finally {
      setBoniLoading(false);
    }
  }
  const diffLabel = LEVEL_NAMES[tossup.difficulty] || `L${tossup.difficulty}`;
  return /*#__PURE__*/React.createElement("article", {
    ref: cardRef,
    className: "db-card",
    "data-focused": isFocused ? 'true' : 'false',
    onClick: onFocusCard
  }, /*#__PURE__*/React.createElement("header", {
    className: "db-card__hdr"
  }, /*#__PURE__*/React.createElement("div", {
    className: "db-card__meta"
  }, tossup.category && /*#__PURE__*/React.createElement("span", {
    className: "cat-chip db-card__cat",
    "data-cat": tossup.category
  }, tossup.category), /*#__PURE__*/React.createElement("span", {
    className: "db-card__set"
  }, tossup.set?.name), /*#__PURE__*/React.createElement("span", {
    className: "db-card__dot",
    "aria-hidden": "true"
  }, "\xB7"), /*#__PURE__*/React.createElement(RoundLink, {
    question: tossup
  }), /*#__PURE__*/React.createElement("span", {
    className: "db-card__dot",
    "aria-hidden": "true"
  }, "\xB7"), /*#__PURE__*/React.createElement("span", {
    className: "db-card__num"
  }, "Q", tossup.number), /*#__PURE__*/React.createElement("span", {
    className: "db-card__diff",
    "data-d": tossup.difficulty
  }, diffLabel)), /*#__PURE__*/React.createElement("div", {
    className: "db-card__actions"
  }, /*#__PURE__*/React.createElement(ListenButton, {
    listenKey: `db-tossup-${_id}`,
    title: "Listen to question",
    onToggle: () => toggleTossupListen(`db-tossup-${_id}`, {
      question: tossup.question_sanitized || tossup.question,
      answer: !hideAnswerline || revealed ? tossup.answer_sanitized || tossup.answer : ''
    })
  }), /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: `db-act-btn m-pressable ${copied ? 'is-copied' : ''}`,
    onClick: handleCopy,
    title: "Copy tossup (C)",
    "aria-label": "Copy tossup"
  }, copied ? /*#__PURE__*/React.createElement(CheckIcon, null) : /*#__PURE__*/React.createElement(CopyIcon, null), /*#__PURE__*/React.createElement("span", null, copied ? 'Copied' : 'Copy')), /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: `db-act-btn m-pressable ${isStarred ? 'is-starred' : ''}`,
    onClick: e => {
      e.preventDefault();
      e.stopPropagation();
      onToggleStar(_id);
    },
    title: isStarred ? 'Unstar tossup (S)' : 'Star tossup (S)',
    "aria-label": isStarred ? 'Unstar tossup' : 'Star tossup',
    "aria-pressed": isStarred ? 'true' : 'false'
  }, /*#__PURE__*/React.createElement(StarIcon, {
    filled: isStarred
  }), /*#__PURE__*/React.createElement("span", null, isStarred ? 'Starred' : 'Star')), /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: "db-act-btn m-pressable",
    onClick: handleStats,
    title: "View question stats"
  }, "Stats"), /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: "db-act-btn m-pressable",
    onClick: handleReport,
    title: "Report an issue with this question"
  }, "Report"), /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: "db-act-btn db-act-btn--accent m-pressable",
    onClick: e => {
      e.preventDefault();
      e.stopPropagation();
      practiceSetInSingleplayer(tossup.set?.name);
    },
    title: `Practice ${tossup.set?.name} in Singleplayer`
  }, "Practice \u2197"))), /*#__PURE__*/React.createElement("div", {
    className: "db-card__body",
    style: {
      fontSize: `${fontSize}px`
    }
  }, /*#__PURE__*/React.createElement("p", {
    className: "db-card__q",
    dangerouslySetInnerHTML: {
      __html: highlightedTossup.question
    }
  }), /*#__PURE__*/React.createElement(AnswerLine, {
    rawAnswer: tossup.answer,
    highlightedAnswer: highlightedTossup.answer,
    acceptedAnswers: tossup.acceptedAnswers,
    promptAnswers: tossup.promptAnswers,
    hideAnswerline: hideAnswerline,
    revealed: revealed,
    onReveal: () => setRevealed(true),
    othersOpen: othersOpen,
    onToggleOthers: () => setOthersOpen(prev => !prev),
    hasSearchQuery: hasSearchQuery
  })), /*#__PURE__*/React.createElement("footer", {
    className: "db-card__foot"
  }, /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: "db-boni-toggle m-pressable",
    onClick: handleToggleBoni,
    "aria-expanded": boniOpen ? 'true' : 'false'
  }, /*#__PURE__*/React.createElement("span", null, boniOpen ? 'Hide linked boni' : 'Show linked boni'), /*#__PURE__*/React.createElement("span", {
    className: "db-boni-toggle__kbd"
  }, /*#__PURE__*/React.createElement("kbd", null, "B"))), tossup.clueSources && /*#__PURE__*/React.createElement(SourcesToggle, {
    open: sourcesOpen,
    onToggle: () => setSourcesOpen(prev => !prev)
  }), /*#__PURE__*/React.createElement("a", {
    className: "db-card__round-cta",
    href: roundPageUrl(tossup.set.name, tossup.packet.number)
  }, "Read whole round \u2192")), tossup.clueSources && /*#__PURE__*/React.createElement(TossupSources, {
    clues: tossup.clueSources,
    open: sourcesOpen
  }), /*#__PURE__*/React.createElement("div", {
    className: "m-reveal db-linked-boni",
    "data-open": boniOpen ? 'true' : 'false'
  }, /*#__PURE__*/React.createElement("div", {
    className: "m-reveal__inner"
  }, /*#__PURE__*/React.createElement("div", {
    className: "db-linked-boni__box"
  }, boniLoading && /*#__PURE__*/React.createElement("div", {
    className: "m-skeleton-stack",
    style: {
      gap: '0.45rem'
    }
  }, /*#__PURE__*/React.createElement("span", {
    className: "m-skeleton m-skeleton--line",
    style: {
      width: '90%'
    }
  }), /*#__PURE__*/React.createElement("span", {
    className: "m-skeleton m-skeleton--line",
    style: {
      width: '78%'
    }
  }), /*#__PURE__*/React.createElement("span", {
    className: "m-skeleton m-skeleton--line",
    style: {
      width: '55%'
    }
  })), !boniLoading && boniError && /*#__PURE__*/React.createElement("div", {
    className: "db-linked-boni__empty"
  }, /*#__PURE__*/React.createElement("span", null, boniError), /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: "btn btn-sm btn-outline-secondary ms-2",
    onClick: e => {
      e.stopPropagation();
      setLinkedBonus(undefined);
      setBoniError(null);
      setBoniOpen(false);
      setTimeout(() => handleToggleBoni(), 0);
    }
  }, "Retry")), !boniLoading && !boniError && linkedBonus === null && /*#__PURE__*/React.createElement("div", {
    className: "db-linked-boni__empty"
  }, "No linked boni stored for this tossup."), !boniLoading && !boniError && linkedBonus && /*#__PURE__*/React.createElement("div", {
    className: "db-linked-boni__parts",
    style: {
      fontSize: `${Math.max(13, fontSize - 1)}px`
    }
  }, linkedBonus.leadin && /*#__PURE__*/React.createElement("p", {
    className: "db-bonus-leadin",
    dangerouslySetInnerHTML: {
      __html: linkedBonus.leadin
    }
  }), linkedBonus.parts.map((part, idx) => /*#__PURE__*/React.createElement("div", {
    className: "db-bonus-part",
    key: `${linkedBonus._id}-p-${idx}`
  }, /*#__PURE__*/React.createElement("p", {
    className: "db-bonus-part__q"
  }, /*#__PURE__*/React.createElement("span", {
    className: "db-bonus-part__tag"
  }, "B", idx + 1, " ", getBonusPartLabel(linkedBonus, idx)), ' ', /*#__PURE__*/React.createElement("span", {
    dangerouslySetInnerHTML: {
      __html: part
    }
  })), /*#__PURE__*/React.createElement(AnswerLine, {
    rawAnswer: linkedBonus.answers[idx],
    highlightedAnswer: linkedBonus.answers[idx],
    acceptedAnswers: linkedBonus.acceptedAnswers?.[idx],
    promptAnswers: linkedBonus.promptAnswers?.[idx],
    hideAnswerline: hideAnswerline,
    revealed: Boolean(boniRevealed[idx]),
    onReveal: () => setBoniRevealed(prev => ({
      ...prev,
      [idx]: true
    })),
    othersOpen: Boolean(boniRevealed[`more-${idx}`]),
    onToggleOthers: () => setBoniRevealed(prev => ({
      ...prev,
      [`more-${idx}`]: !prev[`more-${idx}`]
    })),
    hasSearchQuery: false
  }), /*#__PURE__*/React.createElement(PartSources, {
    bonus: linkedBonus,
    part: idx,
    open: sourcesOpen
  }))))))));
}

// ── Editorial Bonus Card ──────────────────────────────────────────────────
function BonusCard({
  bonus,
  highlightedBonus,
  hideAnswerline,
  revealGeneration,
  fontSize = 16,
  isFocused,
  onFocusCard,
  isStarred,
  onToggleStar,
  hasSearchQuery,
  cardRef,
  actionSignal
}) {
  const _id = bonus._id;
  const [copied, setCopied] = React.useState(false);
  const [sourcesOpen, setSourcesOpen] = React.useState(false);
  const [revealedParts, setRevealedParts] = React.useState({});
  const [othersOpenParts, setOthersOpenParts] = React.useState({});
  React.useEffect(() => {
    setRevealedParts({});
    // Do not let already-queued answers play after Quiz mode turns on.
    if (hideAnswerline && activeListenKey() === `db-bonus-${_id}`) stopListening();
  }, [hideAnswerline]);
  React.useEffect(() => {
    if (revealGeneration > 0) {
      const all = {};
      bonus.parts.forEach((_, idx) => {
        all[idx] = true;
      });
      setRevealedParts(all);
    }
  }, [revealGeneration]);
  React.useEffect(() => {
    if (!actionSignal || actionSignal.id !== _id) return;
    if (actionSignal.type === 'answer') {
      if (hideAnswerline) {
        // Progressively reveal next hidden part, or hide all if all revealed
        const nextHidden = bonus.parts.findIndex((_, idx) => !revealedParts[idx]);
        if (nextHidden !== -1) {
          setRevealedParts(prev => ({
            ...prev,
            [nextHidden]: true
          }));
        } else {
          setRevealedParts({});
        }
      }
    } else if (actionSignal.type === 'copy') {
      handleCopy();
    }
  }, [actionSignal]);
  function handleCopy(e) {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    const textdata = stringifyBonus(bonus);
    navigator.clipboard.writeText(textdata).then(() => {
      setCopied(true);
      showToast('Bonus copied to clipboard', {
        type: 'success',
        duration: 2200
      });
      setTimeout(() => setCopied(false), 1600);
    }).catch(() => {
      showToast('Could not copy to clipboard', {
        type: 'error'
      });
    });
  }
  function handleReport(e) {
    e.preventDefault();
    e.stopPropagation();
    const idInput = document.getElementById('report-question-id');
    if (idInput) idInput.value = _id;
    const modalEl = document.getElementById('report-question-modal');
    if (modalEl && window.bootstrap?.Modal) {
      window.bootstrap.Modal.getOrCreateInstance(modalEl).show();
    }
  }
  function handleStats(e) {
    e.preventDefault();
    e.stopPropagation();
    const idInput = document.getElementById('bonus-stats-question-id');
    const bodyEl = document.getElementById('bonus-stats-body');
    if (idInput) idInput.value = _id;
    if (bodyEl) {
      bodyEl.innerHTML = '<div class="m-skeleton-stack"><span class="m-skeleton m-skeleton--line" style="width:85%"></span><span class="m-skeleton m-skeleton--line" style="width:70%"></span><span class="m-skeleton m-skeleton--line" style="width:60%"></span></div>';
    }
    const modalEl = document.getElementById('bonus-stats-modal');
    if (modalEl && window.bootstrap?.Modal) {
      window.bootstrap.Modal.getOrCreateInstance(modalEl).show();
    }
    fetch('/auth/question-stats/single-bonus?' + new URLSearchParams({
      bonus_id: _id
    })).then(response => {
      switch (response.status) {
        case 401:
          if (bodyEl) bodyEl.textContent = 'Sign in with a verified account to view question stats.';
          account.deleteUsername();
          throw new Error('Unauthenticated');
        case 403:
          if (bodyEl) bodyEl.textContent = 'Verify your account email to view question stats.';
          throw new Error('Forbidden');
      }
      return response.json();
    }).then(({
      stats
    }) => {
      if (!bodyEl) return;
      if (!stats) {
        bodyEl.textContent = 'No stats found for this bonus yet.';
        return;
      }
      bodyEl.innerHTML = `
          <ul class="list-group">
            <li class="list-group-item d-flex justify-content-between align-items-center">BH<span>${stats.count}</span></li>
            ${['1st', '2nd', '3rd'].slice(0, stats.partCount ?? 3).map((label, i) => `
              <li class="list-group-item d-flex justify-content-between align-items-center">${label} part<span>${(5 * stats[`part${i + 1}`]).toFixed(2)} pts</span></li>
            `).join('')}
            <li class="list-group-item d-flex justify-content-between align-items-center">Parts correct<span>${stats.partsCorrect}/${stats.count * (stats.partCount ?? 0)}</span></li>
            <li class="list-group-item d-flex justify-content-between align-items-center">Total points<span>${stats.totalPoints}</span></li>
            <li class="list-group-item d-flex justify-content-between align-items-center">PPB<span>${stats.ppb.toFixed(2)}</span></li>
          </ul>`;
    }).catch(error => {
      if (error.message !== 'Unauthenticated' && error.message !== 'Forbidden' && bodyEl) {
        bodyEl.textContent = 'Could not load bonus stats.';
      }
    });
  }
  const diffLabel = LEVEL_NAMES[bonus.difficulty] || `L${bonus.difficulty}`;
  return /*#__PURE__*/React.createElement("article", {
    ref: cardRef,
    className: "db-card",
    "data-focused": isFocused ? 'true' : 'false',
    onClick: onFocusCard
  }, /*#__PURE__*/React.createElement("header", {
    className: "db-card__hdr"
  }, /*#__PURE__*/React.createElement("div", {
    className: "db-card__meta"
  }, bonus.category && /*#__PURE__*/React.createElement("span", {
    className: "cat-chip db-card__cat",
    "data-cat": bonus.category
  }, bonus.category), /*#__PURE__*/React.createElement("span", {
    className: "db-card__set"
  }, bonus.set?.name), /*#__PURE__*/React.createElement("span", {
    className: "db-card__dot",
    "aria-hidden": "true"
  }, "\xB7"), /*#__PURE__*/React.createElement(RoundLink, {
    question: bonus
  }), /*#__PURE__*/React.createElement("span", {
    className: "db-card__dot",
    "aria-hidden": "true"
  }, "\xB7"), /*#__PURE__*/React.createElement("span", {
    className: "db-card__num"
  }, "B", bonus.number), /*#__PURE__*/React.createElement("span", {
    className: "db-card__diff",
    "data-d": bonus.difficulty
  }, diffLabel)), /*#__PURE__*/React.createElement("div", {
    className: "db-card__actions"
  }, /*#__PURE__*/React.createElement(ListenButton, {
    listenKey: `db-bonus-${_id}`,
    title: "Listen to bonus",
    onToggle: () => toggleBonusListen(`db-bonus-${_id}`, {
      leadin: bonus.leadin,
      parts: bonus.parts,
      answers: bonus.answers.map((answer, i) => !hideAnswerline || revealedParts[i] ? answer : '')
    })
  }), /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: `db-act-btn m-pressable ${copied ? 'is-copied' : ''}`,
    onClick: handleCopy,
    title: "Copy bonus (C)",
    "aria-label": "Copy bonus"
  }, copied ? /*#__PURE__*/React.createElement(CheckIcon, null) : /*#__PURE__*/React.createElement(CopyIcon, null), /*#__PURE__*/React.createElement("span", null, copied ? 'Copied' : 'Copy')), /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: `db-act-btn m-pressable ${isStarred ? 'is-starred' : ''}`,
    onClick: e => {
      e.preventDefault();
      e.stopPropagation();
      onToggleStar(_id);
    },
    title: isStarred ? 'Unstar bonus (S)' : 'Star bonus (S)',
    "aria-label": isStarred ? 'Unstar bonus' : 'Star bonus',
    "aria-pressed": isStarred ? 'true' : 'false'
  }, /*#__PURE__*/React.createElement(StarIcon, {
    filled: isStarred
  }), /*#__PURE__*/React.createElement("span", null, isStarred ? 'Starred' : 'Star')), /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: "db-act-btn m-pressable",
    onClick: handleStats,
    title: "View bonus stats"
  }, "Stats"), /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: "db-act-btn m-pressable",
    onClick: handleReport,
    title: "Report an issue"
  }, "Report"), /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: "db-act-btn db-act-btn--accent m-pressable",
    onClick: e => {
      e.preventDefault();
      e.stopPropagation();
      practiceSetInSingleplayer(bonus.set?.name);
    },
    title: `Practice ${bonus.set?.name} in Singleplayer`
  }, "Practice \u2197"))), /*#__PURE__*/React.createElement("div", {
    className: "db-card__body",
    style: {
      fontSize: `${fontSize}px`
    }
  }, highlightedBonus.leadin && /*#__PURE__*/React.createElement("p", {
    className: "db-bonus-leadin",
    dangerouslySetInnerHTML: {
      __html: highlightedBonus.leadin
    }
  }), bonus.parts.map((_, i) => /*#__PURE__*/React.createElement("div", {
    className: "db-bonus-part",
    key: `${_id}-${i}`
  }, /*#__PURE__*/React.createElement("p", {
    className: "db-bonus-part__q"
  }, /*#__PURE__*/React.createElement("span", {
    className: "db-bonus-part__tag"
  }, "B", i + 1, " ", getBonusPartLabel(bonus, i)), ' ', /*#__PURE__*/React.createElement("span", {
    dangerouslySetInnerHTML: {
      __html: highlightedBonus.parts[i]
    }
  })), /*#__PURE__*/React.createElement(AnswerLine, {
    rawAnswer: bonus.answers[i],
    highlightedAnswer: highlightedBonus.answers[i],
    acceptedAnswers: bonus.acceptedAnswers?.[i],
    promptAnswers: bonus.promptAnswers?.[i],
    hideAnswerline: hideAnswerline,
    revealed: Boolean(revealedParts[i]),
    onReveal: () => setRevealedParts(prev => ({
      ...prev,
      [i]: true
    })),
    othersOpen: Boolean(othersOpenParts[i]),
    onToggleOthers: () => setOthersOpenParts(prev => ({
      ...prev,
      [i]: !prev[i]
    })),
    hasSearchQuery: hasSearchQuery
  }), /*#__PURE__*/React.createElement(PartSources, {
    bonus: bonus,
    part: i,
    open: sourcesOpen
  })))), /*#__PURE__*/React.createElement("footer", {
    className: "db-card__foot"
  }, /*#__PURE__*/React.createElement("span", {
    className: "db-card__submeta"
  }, bonus.parts.length, " bonus parts"), bonus.clueSources && /*#__PURE__*/React.createElement(SourcesToggle, {
    open: sourcesOpen,
    onToggle: () => setSourcesOpen(prev => !prev)
  }), /*#__PURE__*/React.createElement("a", {
    className: "db-card__round-cta",
    href: roundPageUrl(bonus.set.name, bonus.packet.number)
  }, "Read whole round \u2192")));
}

// ── Pagination Strip ──────────────────────────────────────────────────────
function Pagination({
  page,
  totalPages,
  shift,
  onSelect,
  ariaLabel
}) {
  if (totalPages <= 1) return null;
  const pages = arrayBetween(shift, Math.min(shift + paginationShiftLength, totalPages));
  return /*#__PURE__*/React.createElement("nav", {
    className: "db-pagination",
    "aria-label": ariaLabel
  }, /*#__PURE__*/React.createElement("ul", {
    className: "pagination justify-content-center"
  }, /*#__PURE__*/React.createElement("li", {
    className: `page-item ${page <= 1 ? 'disabled' : ''}`
  }, /*#__PURE__*/React.createElement("a", {
    className: "page-link",
    href: "#",
    "aria-label": "First",
    onClick: e => onSelect(e, 'first')
  }, "\xAB")), /*#__PURE__*/React.createElement("li", {
    className: `page-item ${page <= 1 ? 'disabled' : ''}`
  }, /*#__PURE__*/React.createElement("a", {
    className: "page-link",
    href: "#",
    "aria-label": "Previous",
    onClick: e => onSelect(e, 'previous')
  }, "\u2039")), pages.map(i => {
    const num = i + 1;
    const isActive = page === num;
    return /*#__PURE__*/React.createElement("li", {
      key: `${ariaLabel}-${num}`,
      className: "page-item"
    }, /*#__PURE__*/React.createElement("a", {
      className: `page-link ${isActive ? 'active' : ''}`,
      href: "#",
      onClick: e => onSelect(e, num)
    }, num));
  }), /*#__PURE__*/React.createElement("li", {
    className: `page-item ${page >= totalPages ? 'disabled' : ''}`
  }, /*#__PURE__*/React.createElement("a", {
    className: "page-link",
    href: "#",
    "aria-label": "Next",
    onClick: e => onSelect(e, 'next')
  }, "\u203A")), /*#__PURE__*/React.createElement("li", {
    className: `page-item ${page >= totalPages ? 'disabled' : ''}`
  }, /*#__PURE__*/React.createElement("a", {
    className: "page-link",
    href: "#",
    "aria-label": "Last",
    onClick: e => onSelect(e, 'last')
  }, "\xBB"))));
}

// ── Keyboard Shortcuts Overlay ────────────────────────────────────────────
function ShortcutsDialog({
  open,
  onClose
}) {
  if (!open) return null;
  const rows = [['/', 'Focus search bar'], ['J / K', 'Move to next / previous card'], ['A', 'Reveal answer (or toggle alternates) on focused card'], ['B', 'Show / hide linked boni on focused tossup'], ['S', 'Star / unstar focused question'], ['C', 'Copy focused question to clipboard'], ['Shift + H', 'Toggle Quiz / Hide-answers mode'], ['?', 'Toggle this shortcuts guide'], ['Esc', 'Close guide or unfocus search']];
  return /*#__PURE__*/React.createElement("div", {
    className: "db-shortcuts-backdrop",
    role: "dialog",
    "aria-modal": "true",
    "aria-labelledby": "db-shortcuts-title",
    onClick: onClose
  }, /*#__PURE__*/React.createElement("div", {
    className: "db-shortcuts-dialog",
    onClick: e => e.stopPropagation()
  }, /*#__PURE__*/React.createElement("div", {
    className: "db-shortcuts-hdr"
  }, /*#__PURE__*/React.createElement("h2", {
    id: "db-shortcuts-title"
  }, "Keyboard shortcuts"), /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: "btn-close",
    "aria-label": "Close",
    onClick: onClose
  })), /*#__PURE__*/React.createElement("dl", {
    className: "db-shortcuts-list"
  }, rows.map(([key, desc]) => /*#__PURE__*/React.createElement("div", {
    className: "db-shortcuts-row",
    key: key
  }, /*#__PURE__*/React.createElement("dt", null, /*#__PURE__*/React.createElement("kbd", null, key)), /*#__PURE__*/React.createElement("dd", null, desc))))));
}

// ── Main Database QueryForm ───────────────────────────────────────────────
function QueryForm() {
  const initial = React.useMemo(() => parseStateFromUrl(window.location.search), []);

  // Search & filter state
  const [queryString, setQueryString] = React.useState(initial.queryString);
  const [scope, setScope] = React.useState(initial.scope);
  const [questionType, setQuestionType] = React.useState(initial.questionType);
  const [categories, setCategories] = React.useState(initial.categories);
  const [difficulties, setDifficulties] = React.useState(initial.difficulties);
  const [rounds, setRounds] = React.useState(initial.rounds);
  const [setNames, setSetNames] = React.useState(initial.setNames);
  const [minYear, setMinYear] = React.useState(initial.minYear);
  const [maxYear, setMaxYear] = React.useState(initial.maxYear);

  // Advanced options
  const [moreOpen, setMoreOpen] = React.useState(Boolean(initial.regex || initial.exactPhrase || initial.ignoreWordOrder || initial.randomize || initial.maxReturnLength));
  const [regex, setRegex] = React.useState(initial.regex);
  const [exactPhrase, setExactPhrase] = React.useState(initial.exactPhrase);
  const [ignoreWordOrder, setIgnoreWordOrder] = React.useState(initial.ignoreWordOrder);
  const [randomize, setRandomize] = React.useState(initial.randomize);
  const [maxReturnLength, setMaxReturnLength] = React.useState(initial.maxReturnLength);

  // View & quiz mode state
  const [hideAnswerlines, setHideAnswerlines] = React.useState(false);
  const [revealGeneration, setRevealGeneration] = React.useState(0);
  const [activeTab, setActiveTab] = React.useState(initial.activeTab);
  const [shortcutsOpen, setShortcutsOpen] = React.useState(false);

  // Results & pagination state
  const [tossups, setTossups] = React.useState([]);
  const [bonuses, setBonuses] = React.useState([]);
  const [highlightedTossups, setHighlightedTossups] = React.useState([]);
  const [highlightedBonuses, setHighlightedBonuses] = React.useState([]);
  const [tossupCount, setTossupCount] = React.useState(0);
  const [bonusCount, setBonusCount] = React.useState(0);
  const [lastQueryText, setLastQueryText] = React.useState('');
  const [tossupPage, setTossupPage] = React.useState(initial.tossupPagination);
  const [bonusPage, setBonusPage] = React.useState(initial.bonusPagination);
  const [tossupPageCount, setTossupPageCount] = React.useState(1);
  const [bonusPageCount, setBonusPageCount] = React.useState(1);
  const [tossupShift, setTossupShift] = React.useState(0);
  const [bonusShift, setBonusShift] = React.useState(0);
  const [currentlySearching, setCurrentlySearching] = React.useState(false);
  const [loadingTab, setLoadingTab] = React.useState(null); // 'tossups' | 'bonuses' | 'both'
  const [showSlowNote, setShowSlowNote] = React.useState(false);
  const [hasSearched, setHasSearched] = React.useState(false);
  const [queryTime, setQueryTime] = React.useState('0.00');
  const [errorMessage, setErrorMessage] = React.useState(null);
  const [recentSearches, setRecentSearches] = React.useState(() => loadRecentSearches());

  // Stars & keyboard focus state
  const [starredTossups, setStarredTossups] = React.useState(() => new Set());
  const [starredBonuses, setStarredBonuses] = React.useState(() => new Set());
  const [focusedIndex, setFocusedIndex] = React.useState(-1);
  const [actionSignal, setActionSignal] = React.useState(null);
  const searchInputRef = React.useRef(null);
  const resultsTopRef = React.useRef(null);
  const cardRefs = React.useRef([]);
  const requestSeqRef = React.useRef(0);
  const abortRef = React.useRef(null);
  const lastConfigRef = React.useRef(null);
  const fontSize = window.localStorage.getItem('database-font-size') === 'true' ? Number(window.localStorage.getItem('font-size') ?? 16) : 16;

  // Keep latest state accessible in event listeners cleanly
  const stateRef = React.useRef({});
  stateRef.current = {
    queryString,
    scope,
    questionType,
    categories,
    difficulties,
    rounds,
    setNames,
    minYear,
    maxYear,
    regex,
    exactPhrase,
    ignoreWordOrder,
    randomize,
    maxReturnLength,
    tossupPage,
    bonusPage,
    activeTab,
    hasSearched
  };
  function getMaxPagination(limitVal) {
    const perPage = Math.max(1, Number(limitVal) || 25);
    return Math.floor(10000 / perPage);
  }
  function syncSetPicker(filters) {
    const payload = Array.isArray(filters) ? {
      setNames: filters
    } : filters || {};
    window.__dbInitialFilters = {
      ...(window.__dbInitialFilters || {}),
      ...payload
    };
    if ('setNames' in payload) window.__dbInitialSetNames = payload.setNames;
    if (window.__dbSetPicker?.setFilters) {
      window.__dbSetPicker.setFilters(payload);
    } else if (window.__dbSetPicker && 'setNames' in payload) {
      window.__dbSetPicker.setNames(payload.setNames);
    } else {
      window.dispatchEvent(new CustomEvent('db-filters-sync', {
        detail: payload
      }));
    }
  }

  // Core query executor — supports full search OR single-tab pagination!
  const executeQuery = React.useCallback(async (cfg, {
    target = 'both',
    // 'both' | 'tossups' | 'bonuses'
    pushHistory = true,
    recordRecent = true
  } = {}) => {
    const seq = ++requestSeqRef.current;
    if (abortRef.current) abortRef.current.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const startTime = performance.now();
    const {
      searchType,
      strictAnswer
    } = scopeToApiParams(cfg.scope);
    const effectiveIgnoreOrder = !strictAnswer && !cfg.regex && cfg.ignoreWordOrder;
    const workingLimit = Math.max(1, Number(cfg.maxReturnLength) || 25);
    const apiQuestionType = target === 'tossups' ? 'tossup' : target === 'bonuses' ? 'bonus' : cfg.questionType || 'all';
    const apiParams = buildQueryParams(cfg, {
      overrideQuestionType: apiQuestionType
    });
    const urlParams = buildQueryParams(cfg);
    if (cfg.activeTab === 'bonuses') urlParams.set('tab', 'bonuses');
    lastConfigRef.current = cfg;
    setErrorMessage(null);
    setCurrentlySearching(true);
    setLoadingTab(target);
    setShowSlowNote(false);
    const slowTimer = setTimeout(() => {
      if (requestSeqRef.current === seq) setShowSlowNote(true);
    }, 3500);
    try {
      const response = await fetch(`/api/query?${apiParams.toString()}`, {
        signal: controller.signal
      });
      const data = await readQueryResponse(response);
      if (requestSeqRef.current !== seq) return;
      const {
        tossups: tuData,
        bonuses: bData,
        queryString: modifiedQueryString
      } = data;
      const elapsed = ((performance.now() - startTime) / 1000).toFixed(2);
      setQueryTime(elapsed);
      setLastQueryText(cfg.queryString || '');
      let nextTossups = null;
      let nextHighlightedTossups = null;
      let nextTossupCount = null;
      if (target === 'both' || target === 'tossups') {
        const tuArr = tuData?.questionArray || [];
        const tuCnt = tuData?.count || 0;
        nextTossups = tuArr;
        nextTossupCount = tuCnt;
        nextHighlightedTossups = buildHighlightedCopy(tuArr, 'tossup', {
          modifiedQueryString,
          queryString: cfg.queryString || '',
          searchType,
          ignoreWordOrder: effectiveIgnoreOrder
        });
        setTossups(nextTossups);
        setHighlightedTossups(nextHighlightedTossups);
        setTossupCount(nextTossupCount);
        setTossupPageCount(Math.max(1, Math.ceil(nextTossupCount / workingLimit)));
        setTossupShift(paginationShiftLength * Math.floor(((cfg.tossupPagination || 1) - 1) / paginationShiftLength));
      }
      let nextBonuses = null;
      let nextHighlightedBonuses = null;
      let nextBonusCount = null;
      if (target === 'both' || target === 'bonuses') {
        const bArr = bData?.questionArray || [];
        const bCnt = bData?.count || 0;
        nextBonuses = bArr;
        nextBonusCount = bCnt;
        nextHighlightedBonuses = buildHighlightedCopy(bArr, 'bonus', {
          modifiedQueryString,
          queryString: cfg.queryString || '',
          searchType,
          ignoreWordOrder: effectiveIgnoreOrder
        });
        setBonuses(nextBonuses);
        setHighlightedBonuses(nextHighlightedBonuses);
        setBonusCount(nextBonusCount);
        setBonusPageCount(Math.max(1, Math.ceil(nextBonusCount / workingLimit)));
        setBonusShift(paginationShiftLength * Math.floor(((cfg.bonusPagination || 1) - 1) / paginationShiftLength));
      }

      // Smart tab focus when doing a fresh search
      if (target === 'both') {
        if (cfg.questionType === 'bonus') {
          setActiveTab('bonuses');
        } else if (cfg.questionType === 'tossup') {
          setActiveTab('tossups');
        } else if ((nextTossupCount ?? 0) === 0 && (nextBonusCount ?? 0) > 0) {
          setActiveTab('bonuses');
        } else if (cfg.activeTab) {
          setActiveTab(cfg.activeTab);
        } else {
          setActiveTab('tossups');
        }
      }
      setHasSearched(true);
      setFocusedIndex(-1);
      if (pushHistory) {
        const nextUrl = '?' + urlParams.toString();
        window.history.pushState({
          dbSearch: true
        }, '', nextUrl);
      }
      if (recordRecent && target === 'both') {
        const parts = [];
        if (cfg.queryString?.trim()) parts.push(`“${cfg.queryString.trim()}”`);
        if (cfg.categories?.length) parts.push(cfg.categories.join(', '));
        if (cfg.setNames?.length) parts.push(selectionLabel(cfg.setNames));
        if (cfg.difficulties?.length) parts.push(cfg.difficulties.map(d => LEVEL_NAMES[d]).join('/'));
        if (cfg.minYear || cfg.maxYear) parts.push(`${cfg.minYear || '…'}–${cfg.maxYear || '…'}`);
        const label = parts.join(' · ');
        if (label) {
          const entry = {
            key: urlParams.toString(),
            label,
            search: '?' + urlParams.toString()
          };
          setRecentSearches(saveRecentSearch(entry));
        }
      }
    } catch (error) {
      if (error.name === 'AbortError' || error.message === 'Authentication required.') return;
      console.error('Database query error:', error);
      setErrorMessage(error.message || 'Could not complete search. Please check your parameters and try again.');
    } finally {
      clearTimeout(slowTimer);
      if (requestSeqRef.current === seq) {
        setCurrentlySearching(false);
        setLoadingTab(null);
        setShowSlowNote(false);
      }
    }
  }, []);
  function buildCurrentConfig(overrides = {}) {
    const cur = stateRef.current;
    return {
      queryString: cur.queryString,
      scope: cur.scope,
      questionType: cur.questionType,
      categories: cur.categories,
      difficulties: cur.difficulties,
      rounds: cur.rounds,
      setNames: cur.setNames,
      minYear: cur.minYear,
      maxYear: cur.maxYear,
      regex: cur.regex,
      exactPhrase: cur.exactPhrase,
      ignoreWordOrder: cur.ignoreWordOrder,
      randomize: cur.randomize,
      maxReturnLength: cur.maxReturnLength,
      tossupPagination: cur.tossupPage,
      bonusPagination: cur.bonusPage,
      activeTab: cur.activeTab,
      ...overrides
    };
  }
  function handleSubmit(event) {
    event.preventDefault();
    setTossupPage(1);
    setBonusPage(1);
    const nextTab = questionType === 'bonus' ? 'bonuses' : 'tossups';
    const cfg = buildCurrentConfig({
      tossupPagination: 1,
      bonusPagination: 1,
      activeTab: nextTab
    });
    executeQuery(cfg, {
      target: 'both',
      pushHistory: true,
      recordRecent: true
    });
  }
  function handlePageChange(kind, event, value) {
    event.preventDefault();
    const isTossup = kind === 'tossups';
    const current = isTossup ? tossupPage : bonusPage;
    const total = isTossup ? tossupPageCount : bonusPageCount;
    const maxP = getMaxPagination(maxReturnLength);
    let nextPage = current;
    switch (value) {
      case 'first':
        nextPage = 1;
        break;
      case 'previous':
        nextPage = Math.max(1, current - 1);
        break;
      case 'next':
        nextPage = Math.min(total, current + 1, maxP);
        break;
      case 'last':
        nextPage = Math.min(total, maxP);
        break;
      default:
        nextPage = Math.max(1, Math.min(Number(value) || 1, total, maxP));
        break;
    }
    if (nextPage === current) return;
    if (isTossup) {
      setTossupPage(nextPage);
      setTossupShift(paginationShiftLength * Math.floor((nextPage - 1) / paginationShiftLength));
      executeQuery(buildCurrentConfig({
        tossupPagination: nextPage,
        activeTab: 'tossups'
      }), {
        target: 'tossups',
        pushHistory: true,
        recordRecent: false
      });
    } else {
      setBonusPage(nextPage);
      setBonusShift(paginationShiftLength * Math.floor((nextPage - 1) / paginationShiftLength));
      executeQuery(buildCurrentConfig({
        bonusPagination: nextPage,
        activeTab: 'bonuses'
      }), {
        target: 'bonuses',
        pushHistory: true,
        recordRecent: false
      });
    }
    if (resultsTopRef.current) {
      const top = resultsTopRef.current.getBoundingClientRect().top + window.scrollY - 78;
      window.scrollTo({
        top: Math.max(0, top),
        behavior: 'smooth'
      });
    }
  }

  // Hydrate from URL on mount + subscribe to set-picker, popstate, report submit, and stars
  React.useEffect(() => {
    syncSetPicker({
      setNames: initial.setNames,
      difficulties: initial.difficulties,
      minYear: initial.minYear,
      maxYear: initial.maxYear
    });
    if (initial.hasAny) {
      executeQuery(initial, {
        target: 'both',
        pushHistory: false,
        recordRecent: false
      });
    }

    // Listen for Floating Bubble Set Picker changes (Sets, Level, Year range)
    const onFiltersChanged = event => {
      const detail = event.detail || {};
      if ('setNames' in detail) {
        setSetNames(Array.isArray(detail.setNames) ? detail.setNames : []);
      }
      if ('difficulties' in detail) {
        setDifficulties(Array.isArray(detail.difficulties) ? detail.difficulties.map(Number).filter(n => n === 1 || n === 5 || n === 10) : []);
      }
      if ('minYear' in detail) {
        setMinYear(detail.minYear ? String(detail.minYear) : '');
      }
      if ('maxYear' in detail) {
        setMaxYear(detail.maxYear ? String(detail.maxYear) : '');
      }
    };
    window.addEventListener('db-filters-changed', onFiltersChanged);

    // Wire report modal submit once
    const reportSubmit = document.getElementById('report-question-submit');
    const onReportSubmit = () => {
      api.reportQuestion(document.getElementById('report-question-id').value, document.getElementById('report-question-reason').value, document.getElementById('report-question-description').value);
    };
    reportSubmit?.addEventListener('click', onReportSubmit);

    // Popstate: re-hydrate from URL cleanly (no stale closures)
    const onPopState = () => {
      const parsed = parseStateFromUrl(window.location.search);
      setQueryString(parsed.queryString);
      setScope(parsed.scope);
      setQuestionType(parsed.questionType);
      setCategories(parsed.categories);
      setDifficulties(parsed.difficulties);
      setRounds(parsed.rounds);
      setSetNames(parsed.setNames);
      setMinYear(parsed.minYear);
      setMaxYear(parsed.maxYear);
      setRegex(parsed.regex);
      setExactPhrase(parsed.exactPhrase);
      setIgnoreWordOrder(parsed.ignoreWordOrder);
      setRandomize(parsed.randomize);
      setMaxReturnLength(parsed.maxReturnLength);
      setTossupPage(parsed.tossupPagination);
      setBonusPage(parsed.bonusPagination);
      setActiveTab(parsed.activeTab);
      syncSetPicker({
        setNames: parsed.setNames,
        difficulties: parsed.difficulties,
        minYear: parsed.minYear,
        maxYear: parsed.maxYear
      });
      if (parsed.hasAny) {
        executeQuery(parsed, {
          target: 'both',
          pushHistory: false,
          recordRecent: false
        });
      } else {
        setHasSearched(false);
        setTossups([]);
        setBonuses([]);
        setHighlightedTossups([]);
        setHighlightedBonuses([]);
        setTossupCount(0);
        setBonusCount(0);
        setErrorMessage(null);
      }
    };
    window.addEventListener('popstate', onPopState);

    // Pre-fetch starred IDs in bulk once (if signed in) to avoid N+1 fetches
    account.getUsername().then(async username => {
      if (!username) return;
      try {
        const [st, sb] = await Promise.all([star.getStarredTossups().catch(() => []), star.getStarredBonuses().catch(() => [])]);
        if (Array.isArray(st)) setStarredTossups(new Set(st.map(q => q._id)));
        if (Array.isArray(sb)) setStarredBonuses(new Set(sb.map(q => q._id)));
      } catch {/* ignore */}
    }).catch(() => {});
    return () => {
      window.removeEventListener('db-filters-changed', onFiltersChanged);
      window.removeEventListener('popstate', onPopState);
      reportSubmit?.removeEventListener('click', onReportSubmit);
      abortRef.current?.abort();
    };
  }, []);

  // Star toggles (optimistic + toast)
  async function toggleStarTossup(id) {
    const currently = starredTossups.has(id);
    setStarredTossups(prev => {
      const next = new Set(prev);
      if (currently) next.delete(id);else next.add(id);
      return next;
    });
    if (currently) {
      star.unstarTossup(id);
      showToast('Removed from starred tossups', {
        type: 'info',
        duration: 2000
      });
    } else {
      const ok = await star.starTossup(id);
      if (!ok) {
        setStarredTossups(prev => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      } else {
        showToast('Saved to starred tossups', {
          type: 'success',
          duration: 2000
        });
      }
    }
  }
  async function toggleStarBonus(id) {
    const currently = starredBonuses.has(id);
    setStarredBonuses(prev => {
      const next = new Set(prev);
      if (currently) next.delete(id);else next.add(id);
      return next;
    });
    if (currently) {
      star.unstarBonus(id);
      showToast('Removed from starred bonuses', {
        type: 'info',
        duration: 2000
      });
    } else {
      const ok = await star.starBonus(id);
      if (!ok) {
        setStarredBonuses(prev => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      } else {
        showToast('Saved to starred bonuses', {
          type: 'success',
          duration: 2000
        });
      }
    }
  }

  // Filter mutation helpers (re-run search automatically if results are already shown)
  function applyFilterPatch(patch) {
    const nextCfg = buildCurrentConfig({
      ...patch,
      tossupPagination: 1,
      bonusPagination: 1
    });
    if ('categories' in patch) setCategories(patch.categories);
    if ('difficulties' in patch) setDifficulties(patch.difficulties);
    if ('rounds' in patch) setRounds(patch.rounds);
    if ('setNames' in patch) setSetNames(patch.setNames);
    if ('minYear' in patch) setMinYear(patch.minYear);
    if ('maxYear' in patch) setMaxYear(patch.maxYear);
    if ('setNames' in patch || 'difficulties' in patch || 'minYear' in patch || 'maxYear' in patch) {
      const bubblePatch = {};
      if ('setNames' in patch) bubblePatch.setNames = patch.setNames;
      if ('difficulties' in patch) bubblePatch.difficulties = patch.difficulties;
      if ('minYear' in patch) bubblePatch.minYear = patch.minYear;
      if ('maxYear' in patch) bubblePatch.maxYear = patch.maxYear;
      syncSetPicker(bubblePatch);
    }
    if ('scope' in patch) setScope(patch.scope);
    if ('questionType' in patch) setQuestionType(patch.questionType);
    if ('regex' in patch) setRegex(patch.regex);
    if ('exactPhrase' in patch) setExactPhrase(patch.exactPhrase);
    if ('ignoreWordOrder' in patch) setIgnoreWordOrder(patch.ignoreWordOrder);
    if ('randomize' in patch) setRandomize(patch.randomize);
    if (stateRef.current.hasSearched) {
      setTossupPage(1);
      setBonusPage(1);
      executeQuery(nextCfg, {
        target: 'both',
        pushHistory: true,
        recordRecent: false
      });
    }
  }
  function clearAllFilters() {
    applyFilterPatch({
      categories: [],
      difficulties: [],
      rounds: [],
      setNames: [],
      minYear: '',
      maxYear: '',
      scope: 'all',
      questionType: 'all',
      regex: false,
      exactPhrase: false,
      ignoreWordOrder: false,
      randomize: false
    });
  }
  function runRecentSearch(item) {
    const parsed = parseStateFromUrl(item.search);
    setQueryString(parsed.queryString);
    setScope(parsed.scope);
    setQuestionType(parsed.questionType);
    setCategories(parsed.categories);
    setDifficulties(parsed.difficulties);
    setRounds(parsed.rounds);
    setSetNames(parsed.setNames);
    setMinYear(parsed.minYear);
    setMaxYear(parsed.maxYear);
    setRegex(parsed.regex);
    setExactPhrase(parsed.exactPhrase);
    setIgnoreWordOrder(parsed.ignoreWordOrder);
    setRandomize(parsed.randomize);
    setMaxReturnLength(parsed.maxReturnLength);
    setTossupPage(1);
    setBonusPage(1);
    syncSetPicker(parsed.setNames);
    executeQuery({
      ...parsed,
      tossupPagination: 1,
      bonusPagination: 1
    }, {
      target: 'both',
      pushHistory: true,
      recordRecent: true
    });
  }

  // Visible cards for keyboard navigation
  const visibleItems = activeTab === 'bonuses' ? bonuses : tossups;

  // Global keyboard shortcuts
  React.useEffect(() => {
    function onKeyDown(e) {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = document.activeElement?.tagName;
      const isEditing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.activeElement?.isContentEditable;
      if (e.key === 'Escape') {
        if (shortcutsOpen) {
          e.preventDefault();
          setShortcutsOpen(false);
          return;
        }
        if (document.activeElement === searchInputRef.current) {
          searchInputRef.current.blur();
        }
        return;
      }
      if (isEditing) return;
      if (document.querySelector('.modal.show')) return;
      if (e.key === '/') {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }
      if (e.key === '?') {
        e.preventDefault();
        setShortcutsOpen(prev => !prev);
        return;
      }
      if (e.shiftKey && (e.key === 'H' || e.key === 'h')) {
        e.preventDefault();
        setHideAnswerlines(prev => {
          const next = !prev;
          showToast(next ? 'Quiz mode: answerlines blurred' : 'Answerlines visible', {
            type: 'info',
            duration: 1800
          });
          return next;
        });
        return;
      }
      if (!hasSearched || visibleItems.length === 0) return;
      if (e.key === 'j' || e.key === 'J') {
        e.preventDefault();
        setFocusedIndex(prev => {
          const next = Math.min(visibleItems.length - 1, prev + 1);
          cardRefs.current[next]?.scrollIntoView({
            behavior: 'smooth',
            block: 'nearest'
          });
          return next;
        });
        return;
      }
      if (e.key === 'k' || e.key === 'K') {
        e.preventDefault();
        setFocusedIndex(prev => {
          const next = Math.max(0, prev <= 0 ? 0 : prev - 1);
          cardRefs.current[next]?.scrollIntoView({
            behavior: 'smooth',
            block: 'nearest'
          });
          return next;
        });
        return;
      }
      const activeItem = focusedIndex >= 0 ? visibleItems[focusedIndex] : null;
      if (!activeItem) return;
      if (e.key === 'a' || e.key === 'A') {
        e.preventDefault();
        setActionSignal({
          id: activeItem._id,
          type: 'answer',
          ts: Date.now()
        });
      } else if ((e.key === 'b' || e.key === 'B') && activeTab === 'tossups') {
        e.preventDefault();
        setActionSignal({
          id: activeItem._id,
          type: 'boni',
          ts: Date.now()
        });
      } else if (e.key === 'c' || e.key === 'C') {
        e.preventDefault();
        setActionSignal({
          id: activeItem._id,
          type: 'copy',
          ts: Date.now()
        });
      } else if (e.key === 's' || e.key === 'S') {
        e.preventDefault();
        if (activeTab === 'bonuses') toggleStarBonus(activeItem._id);else toggleStarTossup(activeItem._id);
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [hasSearched, visibleItems, focusedIndex, activeTab, shortcutsOpen, starredTossups, starredBonuses]);

  // Compute active filter chips
  const activeChips = [];
  for (const cat of categories) {
    activeChips.push({
      key: `cat-${cat}`,
      label: cat,
      cat,
      onRemove: () => applyFilterPatch({
        categories: categories.filter(c => c !== cat)
      })
    });
  }
  for (const d of difficulties) {
    activeChips.push({
      key: `diff-${d}`,
      label: LEVEL_NAMES[d] || `Level ${d}`,
      onRemove: () => applyFilterPatch({
        difficulties: difficulties.filter(x => x !== d)
      })
    });
  }
  if (setNames.length > 0 && setNames.length <= 3) {
    for (const s of setNames) {
      activeChips.push({
        key: `set-${s}`,
        label: s,
        onRemove: () => applyFilterPatch({
          setNames: setNames.filter(x => x !== s)
        })
      });
    }
  } else if (setNames.length > 3) {
    activeChips.push({
      key: 'sets-multi',
      label: `${setNames.length} sets`,
      onRemove: () => applyFilterPatch({
        setNames: []
      })
    });
  }
  if (minYear || maxYear) {
    activeChips.push({
      key: 'years',
      label: `${minYear || 'Any'}–${maxYear || 'Present'}`,
      onRemove: () => applyFilterPatch({
        minYear: '',
        maxYear: ''
      })
    });
  }
  for (const r of rounds) {
    activeChips.push({
      key: `round-${r}`,
      label: r,
      onRemove: () => applyFilterPatch({
        rounds: rounds.filter(x => x !== r)
      })
    });
  }
  if (scope !== 'all') {
    const label = SCOPE_OPTIONS.find(o => o.value === scope)?.label || scope;
    activeChips.push({
      key: 'scope',
      label: `Scope: ${label}`,
      onRemove: () => applyFilterPatch({
        scope: 'all'
      })
    });
  }
  if (questionType !== 'all') {
    const label = TYPE_OPTIONS.find(o => o.value === questionType)?.label || questionType;
    activeChips.push({
      key: 'type',
      label: `Type: ${label}`,
      onRemove: () => applyFilterPatch({
        questionType: 'all'
      })
    });
  }
  if (scope !== 'strict' && regex) {
    activeChips.push({
      key: 'regex',
      label: 'Regex',
      onRemove: () => applyFilterPatch({
        regex: false
      })
    });
  }
  if (scope !== 'strict' && !regex && exactPhrase) {
    activeChips.push({
      key: 'exact',
      label: 'Exact phrase',
      onRemove: () => applyFilterPatch({
        exactPhrase: false
      })
    });
  }
  if (scope !== 'strict' && !regex && ignoreWordOrder) {
    activeChips.push({
      key: 'iwo',
      label: 'Ignore word order',
      onRemove: () => applyFilterPatch({
        ignoreWordOrder: false
      })
    });
  }
  if (randomize) {
    activeChips.push({
      key: 'rand',
      label: 'Shuffled',
      onRemove: () => applyFilterPatch({
        randomize: false
      })
    });
  }
  const advancedCount = [scope !== 'strict' && regex, scope !== 'strict' && !regex && exactPhrase, scope !== 'strict' && !regex && ignoreWordOrder, randomize, Boolean(maxReturnLength && Number(maxReturnLength) !== 25)].filter(Boolean).length;
  const isStrict = scope === 'strict';
  const resultTabOptions = React.useMemo(() => {
    const opts = [];
    if (questionType !== 'bonus') opts.push({
      value: 'tossups',
      label: 'Tossups',
      count: tossupCount
    });
    if (questionType !== 'tossup') opts.push({
      value: 'bonuses',
      label: 'Bonuses',
      count: bonusCount
    });
    return opts;
  }, [questionType, tossupCount, bonusCount]);
  const activeCount = activeTab === 'bonuses' ? bonusCount : tossupCount;
  const activeLength = activeTab === 'bonuses' ? bonuses.length : tossups.length;
  const isTabLoading = currentlySearching && (loadingTab === 'both' || loadingTab === activeTab);
  cardRefs.current = [];
  return /*#__PURE__*/React.createElement("div", {
    className: "db-app"
  }, /*#__PURE__*/React.createElement("form", {
    className: "db-dock",
    onSubmit: handleSubmit
  }, /*#__PURE__*/React.createElement("div", {
    className: "db-search-row"
  }, /*#__PURE__*/React.createElement("div", {
    className: "db-search-box"
  }, /*#__PURE__*/React.createElement("svg", {
    className: "db-search-box__ico",
    width: "18",
    height: "18",
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "2",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": "true"
  }, /*#__PURE__*/React.createElement("circle", {
    cx: "11",
    cy: "11",
    r: "7.5"
  }), /*#__PURE__*/React.createElement("path", {
    d: "m20 20-3.8-3.8"
  })), /*#__PURE__*/React.createElement("label", {
    className: "visually-hidden",
    htmlFor: "query"
  }, "Search questions and answers"), /*#__PURE__*/React.createElement("input", {
    ref: searchInputRef,
    type: "search",
    className: "db-search-box__input",
    id: "query",
    placeholder: "Search clues, answerlines, Latin terms\u2026 (press /)",
    value: queryString,
    onChange: e => setQueryString(e.target.value),
    autoComplete: "off"
  }), queryString && /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: "db-search-box__clear",
    "aria-label": "Clear search text",
    onClick: () => {
      setQueryString('');
      searchInputRef.current?.focus();
    }
  }, "\xD7"), /*#__PURE__*/React.createElement("button", {
    type: "submit",
    className: "db-search-box__submit m-pressable",
    disabled: currentlySearching
  }, currentlySearching ? 'Searching…' : 'Search'))), /*#__PURE__*/React.createElement("div", {
    className: "db-seg-row"
  }, /*#__PURE__*/React.createElement("div", {
    className: "db-seg-group"
  }, /*#__PURE__*/React.createElement("span", {
    className: "db-seg-label"
  }, "Scope"), /*#__PURE__*/React.createElement(SegmentedControl, {
    options: SCOPE_OPTIONS,
    value: scope,
    onChange: val => setScope(val),
    ariaLabel: "Search scope"
  })), /*#__PURE__*/React.createElement("div", {
    className: "db-seg-group"
  }, /*#__PURE__*/React.createElement("span", {
    className: "db-seg-label"
  }, "Type"), /*#__PURE__*/React.createElement(SegmentedControl, {
    options: TYPE_OPTIONS,
    value: questionType,
    onChange: val => setQuestionType(val),
    ariaLabel: "Question type"
  }))), /*#__PURE__*/React.createElement("div", {
    className: "db-filters"
  }, /*#__PURE__*/React.createElement("div", {
    className: "dropdown db-filter-dropdown db-category"
  }, /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: `db-filter-btn dropdown-toggle ${categories.length ? 'is-active' : ''}`,
    id: "category-select-button",
    "data-bs-toggle": "dropdown",
    "data-bs-auto-close": "outside",
    "aria-expanded": "false"
  }, categories.length === 0 ? 'Any category' : categories.length === 1 ? categories[0] : `${categories.length} categories`), /*#__PURE__*/React.createElement("div", {
    className: "dropdown-menu db-category-menu",
    "aria-labelledby": "category-select-button"
  }, /*#__PURE__*/React.createElement("div", {
    className: "cat-grid"
  }, CATEGORIES.map(category => {
    const on = categories.includes(category);
    return /*#__PURE__*/React.createElement("button", {
      key: category,
      type: "button",
      className: "cat-chip",
      "data-cat": category,
      "data-on": on ? 'true' : 'false',
      "aria-pressed": on,
      onClick: () => {
        setCategories(prev => prev.includes(category) ? prev.filter(c => c !== category) : [...prev, category]);
      }
    }, category);
  })), categories.length > 0 && /*#__PURE__*/React.createElement("div", {
    className: "db-category-foot"
  }, /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: "ed-link",
    onClick: () => setCategories([])
  }, "Clear categories")))), /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: `db-filter-btn db-set-picker db-unified-bubble-btn ${setNames.length || difficulties.length || minYear || maxYear ? 'is-active' : ''}`,
    id: "db-set-picker",
    "data-bs-toggle": "modal",
    "data-bs-target": "#set-modal",
    "aria-label": "Filter by sets, level, and year"
  }, /*#__PURE__*/React.createElement("span", {
    className: `db-set-picker-label ${!(setNames.length || difficulties.length || minYear || maxYear) ? 'is-empty' : ''}`,
    id: "db-bubble-trigger-label"
  }, unifiedSetFilterSummary(setNames, difficulties, minYear, maxYear)), /*#__PURE__*/React.createElement("span", {
    className: "db-set-picker-cta"
  }, setNames.length || difficulties.length || minYear || maxYear ? 'Edit' : 'Filter')), /*#__PURE__*/React.createElement("div", {
    className: "dropdown db-filter-dropdown"
  }, /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: `db-filter-btn dropdown-toggle ${rounds.length ? 'is-active' : ''}`,
    id: "round-select-button",
    "data-bs-toggle": "dropdown",
    "data-bs-auto-close": "outside",
    "aria-expanded": "false"
  }, rounds.length === 0 ? 'Any round' : rounds.length === 1 ? rounds[0] : `${rounds.length} rounds`), /*#__PURE__*/React.createElement("ul", {
    className: "dropdown-menu db-check-menu",
    "aria-labelledby": "round-select-button"
  }, ROUNDS.map(round => /*#__PURE__*/React.createElement("li", {
    key: round,
    className: rounds.includes(round) ? 'active' : ''
  }, /*#__PURE__*/React.createElement("label", null, /*#__PURE__*/React.createElement("input", {
    type: "checkbox",
    checked: rounds.includes(round),
    onChange: () => {
      setRounds(prev => prev.includes(round) ? prev.filter(r => r !== round) : sanitizeRounds([...prev, round]));
    }
  }), /*#__PURE__*/React.createElement("span", null, round)))))), /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: `db-filter-btn db-more-btn m-pressable ${moreOpen || advancedCount > 0 ? 'is-active' : ''}`,
    "aria-expanded": moreOpen ? 'true' : 'false',
    "aria-controls": "db-advanced-drawer",
    onClick: () => setMoreOpen(prev => !prev)
  }, /*#__PURE__*/React.createElement("span", null, "More"), advancedCount > 0 && /*#__PURE__*/React.createElement("span", {
    className: "db-more-btn__badge"
  }, advancedCount), /*#__PURE__*/React.createElement("span", {
    className: `db-more-btn__chev ${moreOpen ? 'is-open' : ''}`,
    "aria-hidden": "true"
  }, "\u25BE"))), /*#__PURE__*/React.createElement("div", {
    id: "db-advanced-drawer",
    className: "m-reveal db-adv-drawer",
    "data-open": moreOpen ? 'true' : 'false'
  }, /*#__PURE__*/React.createElement("div", {
    className: "m-reveal__inner"
  }, /*#__PURE__*/React.createElement("div", {
    className: "db-adv-panel"
  }, /*#__PURE__*/React.createElement("div", {
    className: "db-adv-grid"
  }, /*#__PURE__*/React.createElement("div", {
    className: "db-adv-col"
  }, /*#__PURE__*/React.createElement("div", {
    className: "db-adv-title"
  }, "Matching"), /*#__PURE__*/React.createElement("div", {
    className: "form-check form-switch"
  }, /*#__PURE__*/React.createElement("input", {
    className: "form-check-input",
    type: "checkbox",
    role: "switch",
    id: "toggle-regex",
    checked: !isStrict && regex,
    disabled: isStrict,
    onChange: () => setRegex(prev => !prev)
  }), /*#__PURE__*/React.createElement("label", {
    className: "form-check-label",
    htmlFor: "toggle-regex"
  }, "Regular expression", /*#__PURE__*/React.createElement("a", {
    className: "ms-1 small",
    href: "https://www.sitepoint.com/learn-regex/",
    target: "_blank",
    rel: "noreferrer"
  }, "guide \u2197"))), /*#__PURE__*/React.createElement("div", {
    className: "form-check form-switch"
  }, /*#__PURE__*/React.createElement("input", {
    className: "form-check-input",
    type: "checkbox",
    role: "switch",
    id: "toggle-exact-phrase",
    checked: !isStrict && !regex && exactPhrase,
    disabled: isStrict || regex,
    onChange: () => setExactPhrase(prev => !prev)
  }), /*#__PURE__*/React.createElement("label", {
    className: "form-check-label",
    htmlFor: "toggle-exact-phrase"
  }, "Exact word boundaries")), /*#__PURE__*/React.createElement("div", {
    className: "form-check form-switch"
  }, /*#__PURE__*/React.createElement("input", {
    className: "form-check-input",
    type: "checkbox",
    role: "switch",
    id: "toggle-ignore-word-order",
    checked: !isStrict && !regex && ignoreWordOrder,
    disabled: isStrict || regex,
    onChange: () => setIgnoreWordOrder(prev => !prev)
  }), /*#__PURE__*/React.createElement("label", {
    className: "form-check-label",
    htmlFor: "toggle-ignore-word-order"
  }, "Ignore word order")), /*#__PURE__*/React.createElement("div", {
    className: "form-check form-switch"
  }, /*#__PURE__*/React.createElement("input", {
    className: "form-check-input",
    type: "checkbox",
    role: "switch",
    id: "toggle-randomize",
    checked: randomize,
    onChange: () => setRandomize(prev => !prev)
  }), /*#__PURE__*/React.createElement("label", {
    className: "form-check-label",
    htmlFor: "toggle-randomize"
  }, "Shuffle / random study order"))), /*#__PURE__*/React.createElement("div", {
    className: "db-adv-col"
  }, /*#__PURE__*/React.createElement("div", {
    className: "db-adv-title"
  }, "Display & export"), /*#__PURE__*/React.createElement("div", {
    className: "db-adv-field"
  }, /*#__PURE__*/React.createElement("label", {
    className: "db-field-label",
    htmlFor: "max-return-length"
  }, "Results per page"), /*#__PURE__*/React.createElement("input", {
    type: "number",
    min: "1",
    max: "200",
    className: "form-control db-adv-num",
    id: "max-return-length",
    placeholder: "25",
    value: maxReturnLength,
    onChange: e => setMaxReturnLength(e.target.value)
  })), /*#__PURE__*/React.createElement("div", {
    className: "db-adv-export"
  }, /*#__PURE__*/React.createElement("span", {
    className: "db-field-label"
  }, "Export this page"), /*#__PURE__*/React.createElement("div", {
    className: "db-adv-export__btns"
  }, /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: "db-act-btn m-pressable",
    disabled: tossups.length === 0 && bonuses.length === 0,
    onClick: () => downloadQuestionsAsText(tossups, bonuses)
  }, "TXT"), /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: "db-act-btn m-pressable",
    disabled: tossups.length === 0 && bonuses.length === 0,
    onClick: () => {
      if (tossups.length) downloadTossupsAsCSV(tossups);
      if (bonuses.length) downloadBonusesAsCSV(bonuses);
    }
  }, "CSV"), /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: "db-act-btn m-pressable",
    disabled: tossups.length === 0 && bonuses.length === 0,
    onClick: () => downloadQuestionsAsJSON(tossups, bonuses)
  }, "JSON")))))))), activeChips.length > 0 && /*#__PURE__*/React.createElement("div", {
    className: "db-active-chips",
    role: "list",
    "aria-label": "Active filters"
  }, activeChips.map(chip => /*#__PURE__*/React.createElement("span", {
    key: chip.key,
    role: "listitem",
    className: `db-chip ${chip.cat ? 'db-chip--cat' : ''}`,
    "data-cat": chip.cat || undefined
  }, /*#__PURE__*/React.createElement("span", null, chip.label), /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: "db-chip__x",
    "aria-label": `Remove ${chip.label}`,
    onClick: () => chip.onRemove()
  }, "\xD7"))), /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: "db-chip-clear",
    onClick: () => clearAllFilters()
  }, "Clear all"))), errorMessage && /*#__PURE__*/React.createElement("div", {
    className: "m-load-fallback db-error-banner",
    role: "alert"
  }, /*#__PURE__*/React.createElement("div", {
    className: "m-load-fallback__title"
  }, "Search could not complete"), /*#__PURE__*/React.createElement("p", {
    className: "m-load-fallback__msg"
  }, errorMessage), /*#__PURE__*/React.createElement("div", {
    className: "db-error-banner__actions"
  }, /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: "btn btn-sm btn-primary m-pressable",
    onClick: () => executeQuery(lastConfigRef.current || buildCurrentConfig(), {
      target: 'both',
      pushHistory: false,
      recordRecent: false
    })
  }, "Try again"), /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: "btn btn-sm btn-outline-secondary m-pressable",
    onClick: () => setErrorMessage(null)
  }, "Dismiss"))), !hasSearched && !currentlySearching && !errorMessage && /*#__PURE__*/React.createElement("section", {
    className: "db-presearch",
    "aria-label": "Recent searches and keyboard shortcuts"
  }, recentSearches.length > 0 && /*#__PURE__*/React.createElement("div", {
    className: "db-pre-block"
  }, /*#__PURE__*/React.createElement("div", {
    className: "db-pre-hdr"
  }, /*#__PURE__*/React.createElement("span", null, "Recent searches"), /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: "ed-link",
    onClick: () => setRecentSearches(clearRecentSearches())
  }, "Clear")), /*#__PURE__*/React.createElement("div", {
    className: "db-recent-list"
  }, recentSearches.map(item => /*#__PURE__*/React.createElement("button", {
    key: item.key,
    type: "button",
    className: "db-recent-pill m-pressable",
    onClick: () => runRecentSearch(item)
  }, /*#__PURE__*/React.createElement("span", null, item.label), /*#__PURE__*/React.createElement("span", {
    className: "db-recent-pill__go",
    "aria-hidden": "true"
  }, "\u2192"))))), /*#__PURE__*/React.createElement("div", {
    className: "db-kbd-strip"
  }, /*#__PURE__*/React.createElement("span", null, /*#__PURE__*/React.createElement("kbd", null, "/"), " Search"), /*#__PURE__*/React.createElement("span", null, /*#__PURE__*/React.createElement("kbd", null, "J"), " / ", /*#__PURE__*/React.createElement("kbd", null, "K"), " Navigate"), /*#__PURE__*/React.createElement("span", null, /*#__PURE__*/React.createElement("kbd", null, "A"), " Reveal answer"), /*#__PURE__*/React.createElement("span", null, /*#__PURE__*/React.createElement("kbd", null, "B"), " Linked boni"), /*#__PURE__*/React.createElement("span", null, /*#__PURE__*/React.createElement("kbd", null, "S"), " Star"), /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: "ed-link",
    onClick: () => setShortcutsOpen(true)
  }, "All shortcuts ", /*#__PURE__*/React.createElement("kbd", null, "?")))), !hasSearched && currentlySearching && /*#__PURE__*/React.createElement("div", {
    className: "db-results-loading"
  }, /*#__PURE__*/React.createElement(SkeletonCards, {
    count: 4,
    showSlowNote: showSlowNote
  })), hasSearched && /*#__PURE__*/React.createElement("section", {
    className: "db-results",
    ref: resultsTopRef,
    "aria-label": "Search results"
  }, /*#__PURE__*/React.createElement("div", {
    className: "db-results-bar"
  }, /*#__PURE__*/React.createElement("div", {
    className: "db-results-bar__left"
  }, resultTabOptions.length > 1 ? /*#__PURE__*/React.createElement(SegmentedControl, {
    options: resultTabOptions,
    value: activeTab,
    onChange: val => {
      setActiveTab(val);
      setFocusedIndex(-1);
    },
    ariaLabel: "Result type"
  }) : /*#__PURE__*/React.createElement("span", {
    className: "db-results-single-tab"
  }, resultTabOptions[0]?.label, /*#__PURE__*/React.createElement("span", {
    className: "m-segmented__count ms-2"
  }, resultTabOptions[0]?.count.toLocaleString())), /*#__PURE__*/React.createElement("span", {
    className: "db-results-meta"
  }, "Showing ", activeLength, " of ", activeCount.toLocaleString(), " \xB7 ", queryTime, "s")), /*#__PURE__*/React.createElement("div", {
    className: "db-results-bar__right"
  }, /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: `db-tool-btn m-pressable ${hideAnswerlines ? 'is-active' : ''}`,
    "aria-pressed": hideAnswerlines ? 'true' : 'false',
    onClick: () => setHideAnswerlines(prev => !prev),
    title: "Blur answerlines for self-quizzing (Shift+H)"
  }, hideAnswerlines ? 'Quiz mode: ON' : 'Hide answers'), hideAnswerlines && /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: "db-tool-btn m-pressable",
    onClick: () => setRevealGeneration(g => g + 1)
  }, "Reveal all"), /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: "db-tool-btn db-tool-btn--icon m-pressable",
    onClick: () => setShortcutsOpen(true),
    title: "Keyboard shortcuts (?)",
    "aria-label": "Keyboard shortcuts"
  }, "?"))), isTabLoading ? /*#__PURE__*/React.createElement(SkeletonCards, {
    count: 4,
    showSlowNote: showSlowNote
  }) : activeTab === 'tossups' ? /*#__PURE__*/React.createElement("div", {
    className: "db-card-list"
  }, tossups.length === 0 ? /*#__PURE__*/React.createElement("div", {
    className: "db-empty-results"
  }, /*#__PURE__*/React.createElement("strong", null, "No tossups match this query."), /*#__PURE__*/React.createElement("p", null, "Try widening your scope to ", /*#__PURE__*/React.createElement("em", null, "All text"), ", clearing a filter chip, or checking the Bonuses tab."), bonusCount > 0 && questionType === 'all' && /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: "btn btn-sm btn-primary m-pressable",
    onClick: () => setActiveTab('bonuses')
  }, "View ", bonusCount.toLocaleString(), " matching bonuses \u2192")) : tossups.map((tossup, idx) => /*#__PURE__*/React.createElement(TossupCard, {
    key: tossup._id,
    tossup: tossup,
    highlightedTossup: highlightedTossups[idx] || tossup,
    hideAnswerline: hideAnswerlines,
    revealGeneration: revealGeneration,
    fontSize: fontSize,
    isFocused: focusedIndex === idx,
    onFocusCard: () => setFocusedIndex(idx),
    isStarred: starredTossups.has(tossup._id),
    onToggleStar: toggleStarTossup,
    hasSearchQuery: Boolean(lastQueryText),
    cardRef: el => {
      cardRefs.current[idx] = el;
    },
    actionSignal: actionSignal
  })), /*#__PURE__*/React.createElement(Pagination, {
    page: tossupPage,
    totalPages: tossupPageCount,
    shift: tossupShift,
    onSelect: (e, val) => handlePageChange('tossups', e, val),
    ariaLabel: "Tossup pagination"
  })) : /*#__PURE__*/React.createElement("div", {
    className: "db-card-list"
  }, bonuses.length === 0 ? /*#__PURE__*/React.createElement("div", {
    className: "db-empty-results"
  }, /*#__PURE__*/React.createElement("strong", null, "No bonuses match this query."), /*#__PURE__*/React.createElement("p", null, "Try widening your scope to ", /*#__PURE__*/React.createElement("em", null, "All text"), ", clearing a filter chip, or checking the Tossups tab."), tossupCount > 0 && questionType === 'all' && /*#__PURE__*/React.createElement("button", {
    type: "button",
    className: "btn btn-sm btn-primary m-pressable",
    onClick: () => setActiveTab('tossups')
  }, "View ", tossupCount.toLocaleString(), " matching tossups \u2192")) : bonuses.map((bonus, idx) => /*#__PURE__*/React.createElement(BonusCard, {
    key: bonus._id,
    bonus: bonus,
    highlightedBonus: highlightedBonuses[idx] || bonus,
    hideAnswerline: hideAnswerlines,
    revealGeneration: revealGeneration,
    fontSize: fontSize,
    isFocused: focusedIndex === idx,
    onFocusCard: () => setFocusedIndex(idx),
    isStarred: starredBonuses.has(bonus._id),
    onToggleStar: toggleStarBonus,
    hasSearchQuery: Boolean(lastQueryText),
    cardRef: el => {
      cardRefs.current[idx] = el;
    },
    actionSignal: actionSignal
  })), /*#__PURE__*/React.createElement(Pagination, {
    page: bonusPage,
    totalPages: bonusPageCount,
    shift: bonusShift,
    onSelect: (e, val) => handlePageChange('bonuses', e, val),
    ariaLabel: "Bonus pagination"
  }))), /*#__PURE__*/React.createElement(ShortcutsDialog, {
    open: shortcutsOpen,
    onClose: () => setShortcutsOpen(false)
  }));
}
const root = ReactDOM.createRoot(document.getElementById('root'));
root.render(/*#__PURE__*/React.createElement(QueryForm, null));
