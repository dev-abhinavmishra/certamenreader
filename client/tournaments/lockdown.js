// Lockdown for the tournament play page and the team room.
//
// A browser cannot stop a screenshot, a screen recording or a phone camera,
// and anything the page does can be undone by someone who edits the page's
// own JavaScript. So this module does two things, neither of which is a hard
// guarantee on its own:
//
//   1. Removes the easy paths: selecting, copying, dragging, printing, saving,
//      view-source and the developer-tools shortcuts are blocked, and in
//      fullscreen the Keyboard Lock API (Chromium only) makes Esc a
//      press-and-hold and keeps shortcuts such as Ctrl+T / Ctrl+W / Alt+Tab
//      (Windows) inside the page.
//   2. Detects and reports what it can: the tab being hidden, the window
//      losing focus, leaving fullscreen, copy / print / devtools shortcut
//      attempts and PrintScreen. While the page is not focused, visible and
//      (where supported) fullscreen, the question is concealed straight away,
//      without waiting for the server.
//
// Spectator mode (coaches, substitutes and staff watching a team room) keeps
// the blocking in 1. but has no fullscreen requirement, does not watch focus
// or visibility, and reports nothing.
//
// A player lockdown can also be disarmed (setArmed(false)) for stretches where
// leaving the page does not matter, such as a room's lobby or challenge
// window: blocking and concealment continue, but leaving is not reported.
// Arming it again reports straight away if the page is not secure at that
// moment, as recheck() does.
//
// No devtools-open heuristic is included. The usual ones either misfire on
// ordinary windows (outer/inner size differences from zoom, browser sidebars
// and docked download bars), pause the page (`debugger` timing traps), or rely
// on console formatting quirks that browsers have already changed. Docked
// devtools are caught anyway: using them takes focus away from the page
// (reported as 'blur') and opening them shrinks or leaves fullscreen.

const SHORTCUT_REPORT_INTERVAL_MS = 5000;
const AWAY_SETTLE_MS = 350; // merge blur + hidden + fullscreen-exit from one tab switch
const DEFAULT_GRACE_MS = 2000;
const POLL_MS = 1000;
const PRINTSCREEN_CONCEAL_MS = 1500;

// When one "away" episode produces several events, report the most specific.
const AWAY_PRIORITY = ['hidden', 'fullscreen-exit', 'blur'];

export function fullscreenSupported () {
  return Boolean(document.fullscreenEnabled || document.webkitFullscreenEnabled);
}

function fullscreenElement () {
  return document.fullscreenElement || document.webkitFullscreenElement || null;
}

/**
 * @param {object} options
 * @param {(kind: string, detail: string) => void} [options.onViolation]
 *   kind is one of the protocol's violation kinds.
 * @param {(concealed: boolean, reasons: string[]) => void} [options.onConcealChange]
 * @param {(el: Element) => boolean} [options.isAnswerField] true for the answer input,
 *   where typing, selecting, copying, cutting and pasting the player's own text is allowed.
 * @param {boolean} [options.requireFullscreen] defaults to whether the browser supports it;
 *   always false for a spectator.
 * @param {boolean} [options.spectator] block only: no fullscreen, no focus or
 *   visibility tracking, no reports.
 * @param {boolean} [options.armed] whether leaving the page is reported (default true).
 */
export function createLockdown ({
  onViolation = () => {},
  onConcealChange = () => {},
  isAnswerField = () => false,
  spectator = false,
  requireFullscreen = !spectator && fullscreenSupported(),
  armed: initiallyArmed = true
}) {
  if (spectator) requireFullscreen = false;
  let active = false;
  let armed = Boolean(initiallyArmed);
  let away = false;
  let settleTimer = null;
  const pendingAwayKinds = new Set();
  let graceUntil = 0;
  let graceTimer = null;
  let pollTimer = null;
  const concealReasons = new Set();
  const lastShortcutReport = {};
  let lastReport = null;
  let cleanups = [];

  function listen (target, type, handler, options = true) {
    target.addEventListener(type, handler, options);
    cleanups.push(() => target.removeEventListener(type, handler, options));
  }

  function report (kind, detail) {
    if (spectator) return;
    lastReport = { kind, detail, at: Date.now() };
    try {
      onViolation(kind, detail);
    } catch (_e) {
      // A failing reporter must never break the guards themselves.
    }
  }

  function reportThrottled (kind, detail) {
    const now = Date.now();
    if (now - (lastShortcutReport[kind] || 0) < SHORTCUT_REPORT_INTERVAL_MS) return;
    lastShortcutReport[kind] = now;
    report(kind, detail);
  }

  // ---- concealment -------------------------------------------------------

  function setConceal (reason, on) {
    const before = concealReasons.size > 0;
    if (on) concealReasons.add(reason);
    else concealReasons.delete(reason);
    const after = concealReasons.size > 0;
    if (before !== after) onConcealChange(after, [...concealReasons]);
  }

  // ---- focus / visibility / fullscreen -----------------------------------

  function isSecure () {
    return document.visibilityState === 'visible' &&
      document.hasFocus() &&
      (!requireFullscreen || Boolean(fullscreenElement()));
  }

  function awayKindFromState () {
    if (document.visibilityState !== 'visible') return 'hidden';
    if (requireFullscreen && !fullscreenElement()) return 'fullscreen-exit';
    return 'blur';
  }

  function inGrace () {
    return Date.now() < graceUntil;
  }

  function noteAway (kind) {
    if (!active || spectator) return;
    setConceal('away', true);
    if (!armed || inGrace() || away) return; // one report per episode; grace is re-checked when it ends
    pendingAwayKinds.add(kind);
    if (!settleTimer) settleTimer = setTimeout(flushAway, AWAY_SETTLE_MS);
  }

  function flushAway () {
    settleTimer = null;
    if (!active || !armed || pendingAwayKinds.size === 0) {
      pendingAwayKinds.clear();
      return;
    }
    const kinds = [...pendingAwayKinds];
    pendingAwayKinds.clear();
    const kind = AWAY_PRIORITY.find(k => kinds.includes(k)) || kinds[0];
    away = true;
    // Even a brief glance away is reported: half a second is enough to read a
    // note on another window.
    report(kind, kinds.join('+') + (isSecure() ? ' (brief)' : ''));
    noteMaybeBack();
  }

  function noteMaybeBack () {
    if (!active || spectator || settleTimer) return;
    if (isSecure()) {
      away = false;
      setConceal('away', false);
    }
  }

  // Ignore focus/fullscreen churn caused by the page itself (its fullscreen
  // request, the leave-page dialog), then look again: if the page still is not
  // secure when the grace ends, that counts.
  function expectTransition (ms = DEFAULT_GRACE_MS) {
    graceUntil = Math.max(graceUntil, Date.now() + ms);
    clearTimeout(graceTimer);
    graceTimer = setTimeout(() => {
      graceTimer = null;
      if (!active) return;
      if (isSecure()) noteMaybeBack();
      else noteAway(awayKindFromState());
    }, graceUntil - Date.now() + 50);
  }

  function onVisibility () {
    if (document.visibilityState !== 'visible') noteAway('hidden');
    else noteMaybeBack();
  }

  function onFullscreenChange () {
    if (requireFullscreen && !fullscreenElement()) {
      unlockKeys();
      noteAway('fullscreen-exit');
    } else {
      noteMaybeBack();
    }
  }

  function onPageHide () {
    if (active && armed) report('hidden', 'pagehide');
  }

  function poll () {
    // Backstop for focus changes that fire no event (an extension popup, an
    // OS overlay, focus moving into undocked devtools on some platforms).
    if (!active) return;
    if (isSecure()) noteMaybeBack();
    else if (!concealReasons.has('away')) noteAway(awayKindFromState());
  }

  // ---- fullscreen + keyboard lock ----------------------------------------

  function lockKeys () {
    // Chromium only, fullscreen only, secure contexts only. With every key
    // locked, Esc must be held to leave fullscreen and browser shortcuts are
    // delivered to the page instead of opening tabs or windows.
    try {
      const p = navigator.keyboard?.lock?.();
      if (p && p.catch) p.catch(() => {});
    } catch (_e) { /* unsupported */ }
  }

  function unlockKeys () {
    try { navigator.keyboard?.unlock?.(); } catch (_e) { /* unsupported */ }
  }

  function waitForFullscreen (ms) {
    return new Promise(resolve => {
      if (fullscreenElement()) return resolve(true);
      const done = () => {
        clearTimeout(timer);
        document.removeEventListener('fullscreenchange', done);
        document.removeEventListener('webkitfullscreenchange', done);
        resolve(Boolean(fullscreenElement()));
      };
      const timer = setTimeout(done, ms);
      document.addEventListener('fullscreenchange', done);
      document.addEventListener('webkitfullscreenchange', done);
    });
  }

  /** Must be called from a user gesture. Resolves true once in fullscreen. */
  async function enterFullscreen () {
    if (!fullscreenSupported()) return false;
    expectTransition();
    if (!fullscreenElement()) {
      const el = document.documentElement;
      try {
        // Some embedded browsers never settle the promise; don't hang on it.
        if (el.requestFullscreen) {
          const request = el.requestFullscreen({ navigationUI: 'hide' });
          await Promise.race([request, new Promise(resolve => setTimeout(resolve, 3000))]);
        } else if (el.webkitRequestFullscreen) {
          el.webkitRequestFullscreen();
        }
      } catch (_e) {
        return false;
      }
    }
    const ok = await waitForFullscreen(1500);
    if (ok) {
      lockKeys();
      expectTransition(); // restart the grace from the moment the animation ends
    }
    return ok;
  }

  async function exitFullscreen () {
    unlockKeys();
    if (!fullscreenElement()) return;
    try {
      if (document.exitFullscreen) await document.exitFullscreen();
      else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
    } catch (_e) { /* already out */ }
  }

  // ---- clipboard, selection, keys, print ----------------------------------

  function inAnswerField (target) {
    return target instanceof window.Element && isAnswerField(target);
  }

  function onCopyOrCut (e) {
    if (inAnswerField(e.target)) return;
    e.preventDefault();
    try { e.clipboardData?.setData('text/plain', ''); } catch (_e) { /* read-only */ }
    reportThrottled('copy', e.type);
  }

  function blockOutsideAnswer (e) {
    if (!inAnswerField(e.target)) e.preventDefault();
  }

  function blockAlways (e) {
    e.preventDefault();
  }

  function onKeyDown (e) {
    if (e.metaKey && e.shiftKey) {
      // macOS Cmd+Shift+3/4/5 and Windows Win+Shift+S: the OS takes the final
      // key, but the modifiers usually reach the page first, so hide the
      // question while both are held.
      setConceal('screenshot-keys', true);
    }

    // Match a letter by its printed key (non-QWERTY layouts) or its physical
    // position (macOS Option turns e.key into a symbol).
    const typed = e.key && e.key.length === 1 ? e.key.toLowerCase() : '';
    const physical = /^Key[A-Z]$/.test(e.code) ? e.code.slice(3).toLowerCase() : '';
    const letter = (/^[a-z]$/.test(typed) ? typed : '') || physical;
    const mod = e.ctrlKey || e.metaKey;
    const answer = inAnswerField(e.target);

    if (e.key === 'F12' || e.code === 'F12' ||
        (mod && e.shiftKey && 'ijck'.includes(letter) && letter) ||
        (e.metaKey && e.altKey && 'ijcu'.includes(letter) && letter) ||
        (mod && letter === 'u')) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) reportThrottled('devtools', `shortcut ${e.key === 'F12' ? 'F12' : letter}`);
      return;
    }
    if (!mod || !letter) return;
    switch (letter) {
      case 'p':
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) reportThrottled('print', 'shortcut');
        return;
      case 's':
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) reportThrottled('copy', 'save shortcut');
        return;
      case 'c':
      case 'x':
        if (answer) return;
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) reportThrottled('copy', 'copy shortcut');
        return;
      case 'a':
      case 'v':
        if (answer) return;
        e.preventDefault();
        return;
      case 'f':
      case 'g':
        e.preventDefault();
        e.stopPropagation();
    }
  }

  function onKeyUp (e) {
    if (!(e.metaKey && e.shiftKey)) setConceal('screenshot-keys', false);
    if (e.key === 'PrintScreen' || e.code === 'PrintScreen') {
      // Windows delivers only keyup for PrintScreen, after the capture is
      // taken: blank the question, try to overwrite the clipboard (works only
      // where the browser allows clipboard writes without a fresh gesture),
      // and report it.
      setConceal('printscreen', true);
      setTimeout(() => setConceal('printscreen', false), PRINTSCREEN_CONCEAL_MS);
      try {
        const p = navigator.clipboard?.writeText?.(' ');
        if (p && p.catch) p.catch(() => {});
      } catch (_e) { /* not allowed */ }
      reportThrottled('copy', 'printscreen');
    }
  }

  function onPointerMove (e) {
    if (!(e.metaKey && e.shiftKey)) setConceal('screenshot-keys', false);
  }

  function onBeforePrint () {
    document.documentElement.setAttribute('data-printing', 'true');
    setConceal('print', true);
    reportThrottled('print', 'beforeprint');
  }

  function onAfterPrint () {
    document.documentElement.removeAttribute('data-printing');
    setConceal('print', false);
  }

  // ---- lifecycle ---------------------------------------------------------

  function start () {
    if (active) return;
    active = true;
    away = false;
    cleanups = [];

    listen(document, 'copy', onCopyOrCut);
    listen(document, 'cut', onCopyOrCut);
    listen(document, 'paste', blockOutsideAnswer);
    listen(document, 'selectstart', blockOutsideAnswer);
    listen(document, 'contextmenu', blockAlways);
    listen(document, 'dragstart', blockAlways);
    listen(document, 'drop', blockAlways);
    listen(window, 'keydown', onKeyDown);
    listen(window, 'keyup', onKeyUp);
    listen(window, 'pointermove', onPointerMove, { passive: true });
    listen(window, 'beforeprint', onBeforePrint);
    listen(window, 'afterprint', onAfterPrint);
    if (spectator) return;
    listen(document, 'visibilitychange', onVisibility);
    // Window-level only: element focus/blur events also pass through window in
    // the capture phase (focus moving from the buzz button to the answer box).
    listen(window, 'blur', e => { if (e.target === window) noteAway('blur'); }, false);
    listen(window, 'focus', e => { if (e.target === window) noteMaybeBack(); }, false);
    listen(document, 'fullscreenchange', onFullscreenChange);
    listen(document, 'webkitfullscreenchange', onFullscreenChange);
    listen(window, 'pagehide', onPageHide);

    pollTimer = setInterval(poll, POLL_MS);

    if (!isSecure() && !inGrace()) noteAway(awayKindFromState());
  }

  // Report now if the page is not secure, even when this away episode was
  // already reported (or happened while disarmed): a new question has begun
  // and the player is still not on it.
  function recheck () {
    if (!active || spectator || !armed) return;
    if (isSecure()) {
      noteMaybeBack();
      return;
    }
    away = false;
    if (inGrace()) {
      setConceal('away', true);
      return; // the grace timer looks again when it ends
    }
    noteAway(awayKindFromState());
  }

  function setArmed (on) {
    on = Boolean(on);
    if (on === armed) return;
    armed = on;
    if (!on) {
      clearTimeout(settleTimer);
      settleTimer = null;
      pendingAwayKinds.clear();
      return;
    }
    recheck();
  }

  function stop () {
    if (!active) return;
    active = false;
    for (const fn of cleanups) fn();
    cleanups = [];
    clearTimeout(settleTimer);
    clearTimeout(graceTimer);
    clearInterval(pollTimer);
    settleTimer = graceTimer = pollTimer = null;
    pendingAwayKinds.clear();
    document.documentElement.removeAttribute('data-printing');
    concealReasons.clear();
    onConcealChange(false, []);
  }

  return {
    start,
    stop,
    enterFullscreen,
    exitFullscreen,
    expectTransition,
    isSecure,
    isFullscreen: () => Boolean(fullscreenElement()),
    isConcealed: () => concealReasons.size > 0,
    lastReport: () => lastReport,
    setArmed,
    isArmed: () => armed,
    recheck,
    spectator,
    requireFullscreen
  };
}
