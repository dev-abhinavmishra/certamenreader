/**
 * Shared Fluid Motion, FLIP Layout, Reveal, Segmented Control, Drawer,
 * Toast, and Skeleton Loading primitives for ScienceBowlReader.
 *
 * Keyboard-first contract:
 *  - DOM mutations and focus() ALWAYS execute synchronously inside flipLayout().
 *  - Running WAAPI animations are cancelled before starting a new pass so
 *    rapid Space -> Enter -> N sequences never stutter or drop keys.
 *  - prefers-reduced-motion skips animations cleanly while preserving all state.
 */

export function prefersReducedMotion () {
  return typeof window !== 'undefined' &&
    window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function hideTooltip (el) {
  if (!el || typeof window === 'undefined' || !window.bootstrap?.Tooltip) return;
  try {
    window.bootstrap.Tooltip.getInstance(el)?.hide();
  } catch { /* ignore */ }
}

/**
 * Interruptible WAAPI FLIP layout transition.
 * @param {HTMLElement[]} targets
 * @param {() => void} mutate  Synchronous DOM/state change
 * @param {{ duration?: number, easing?: string, scaleX?: boolean, scaleY?: boolean }} [opts]
 */
export function flipLayout (targets, mutate, opts = {}) {
  const els = (targets || []).filter(Boolean);
  if (prefersReducedMotion() || !els.length || typeof els[0].animate !== 'function') {
    mutate();
    return;
  }

  const duration = opts.duration ?? 300;
  const easing = opts.easing ?? 'cubic-bezier(0.22, 1, 0.36, 1)';
  const allowScaleX = opts.scaleX !== false;
  const allowScaleY = opts.scaleY !== false;

  const first = new Map();
  for (const el of els) {
    hideTooltip(el);
    for (const anim of el.getAnimations()) {
      if (anim.id === 'm-flip') anim.cancel();
    }
    const r = el.getBoundingClientRect();
    if (r.width > 0 || r.height > 0) first.set(el, r);
  }

  mutate();

  for (const el of els) {
    const f = first.get(el);
    if (!f) continue;
    const l = el.getBoundingClientRect();
    if (l.width === 0 && l.height === 0) continue;

    const dx = f.left - l.left;
    const dy = f.top - l.top;
    const sx = allowScaleX && l.width > 0 ? f.width / l.width : 1;
    const sy = allowScaleY && l.height > 0 ? f.height / l.height : 1;

    if (
      Math.abs(dx) < 0.5 &&
      Math.abs(dy) < 0.5 &&
      Math.abs(sx - 1) < 0.01 &&
      Math.abs(sy - 1) < 0.01
    ) {
      continue;
    }

    const anim = el.animate(
      [
        {
          transformOrigin: 'top left',
          transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`
        },
        {
          transformOrigin: 'top left',
          transform: 'translate(0, 0) scale(1, 1)'
        }
      ],
      { duration, easing, fill: 'none' }
    );
    anim.id = 'm-flip';
  }
}

/**
 * Crisp horizontal nudge for prompts or lost-buzzer-race feedback.
 */
export function nudgeElement (el, px = 7) {
  if (!el || prefersReducedMotion() || typeof el.animate !== 'function') return;
  for (const anim of el.getAnimations()) {
    if (anim.id === 'm-nudge') anim.cancel();
  }
  const anim = el.animate(
    [
      { transform: 'translateX(0)' },
      { transform: `translateX(${-px}px)` },
      { transform: `translateX(${px * 0.75}px)` },
      { transform: `translateX(${-px * 0.4}px)` },
      { transform: 'translateX(0)' }
    ],
    { duration: 220, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
  );
  anim.id = 'm-nudge';
}

/**
 * Smooth grid-row height reveal (replaces abrupt .d-none toggles).
 */
export function setReveal (el, open) {
  if (!el) return;
  const isOpen = Boolean(open);
  el.dataset.open = isOpen ? 'true' : 'false';
  el.inert = !isOpen;
  el.setAttribute('aria-hidden', isOpen ? 'false' : 'true');
}

/**
 * Initialize an animated segmented control (.m-segmented) with sliding pill thumb.
 */
export function initSegmented (container, onChange) {
  if (!container) return { sync: () => {}, setValue: () => {} };

  let thumb = container.querySelector('.m-segmented__thumb');
  if (!thumb) {
    thumb = document.createElement('span');
    thumb.className = 'm-segmented__thumb';
    thumb.setAttribute('aria-hidden', 'true');
    container.prepend(thumb);
  }

  let initialized = false;
  let animatingUntil = 0;
  let lastContainerWidth = container.clientWidth;

  const getButtons = () => Array.from(container.querySelectorAll('.m-segmented__btn'));

  function sync (instant = false) {
    const buttons = getButtons();
    const active = buttons.find(b => b.getAttribute('aria-selected') === 'true' || b.classList.contains('is-active')) || buttons[0];
    if (!active || active.offsetWidth === 0) {
      thumb.style.opacity = '0';
      return;
    }
    const skipAnim = instant || prefersReducedMotion() || !initialized;
    // On narrow screens the row scrolls sideways: keep the chosen one in view.
    if (container.scrollWidth > container.clientWidth) {
      container.scrollTo({
        left: active.offsetLeft - (container.clientWidth - active.offsetWidth) / 2,
        behavior: skipAnim ? 'instant' : 'smooth'
      });
    }
    if (skipAnim) thumb.style.transition = 'none';
    thumb.style.opacity = '1';
    thumb.style.width = `${active.offsetWidth}px`;
    thumb.style.height = `${active.offsetHeight}px`;
    thumb.style.transform = `translate3d(${active.offsetLeft}px, ${active.offsetTop}px, 0)`;
    if (skipAnim) {
      // Force layout before restoring transition
      thumb.getBoundingClientRect();
      thumb.style.transition = '';
      initialized = true;
    } else {
      animatingUntil = Date.now() + 340;
    }
  }

  function setValue (value, { silent = false } = {}) {
    const buttons = getButtons();
    for (const btn of buttons) {
      const match = btn.dataset.value === value;
      btn.setAttribute('aria-selected', match ? 'true' : 'false');
      btn.classList.toggle('is-active', match);
    }
    sync(false);
    if (!silent && typeof onChange === 'function') onChange(value);
  }

  container.addEventListener('click', (e) => {
    const btn = e.target.closest('.m-segmented__btn');
    if (!btn || !container.contains(btn)) return;
    setValue(btn.dataset.value);
  });

  if (typeof window.ResizeObserver !== 'undefined') {
    const ro = new window.ResizeObserver(() => {
      const w = container.clientWidth;
      const widthChanged = Math.abs(w - lastContainerWidth) > 2;
      lastContainerWidth = w;
      // Never snap mid-slide when a button's font-weight or badge count changes slightly
      if (Date.now() < animatingUntil) return;
      sync(widthChanged && initialized);
    });
    ro.observe(container);
  }
  window.addEventListener('resize', () => sync(true), { passive: true });
  window.requestAnimationFrame(() => sync(true));

  return { sync, setValue };
}

/**
 * Smooth slide-over drawer / mobile bottom-sheet controller.
 */
export function createDrawerController (drawerEl, backdropEl, { onOpen, onClose } = {}) {
  if (!drawerEl) return { open: () => {}, close: () => {}, toggle: () => {}, isOpen: () => false };

  let lastFocus = null;

  function isOpen () {
    return drawerEl.dataset.open === 'true';
  }

  function open () {
    if (isOpen()) return;
    lastFocus = document.activeElement;
    drawerEl.dataset.open = 'true';
    drawerEl.inert = false;
    drawerEl.setAttribute('aria-hidden', 'false');
    if (backdropEl) backdropEl.dataset.open = 'true';
    if (typeof onOpen === 'function') onOpen();
    // Move keyboard focus into the opened drawer so Tab starts inside it.
    const focusTarget = drawerEl.querySelector('[data-drawer-close], button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])');
    if (focusTarget) {
      try { focusTarget.focus({ preventScroll: true }); } catch { /* ignore */ }
    }
  }

  function close () {
    if (!isOpen()) return;
    drawerEl.dataset.open = 'false';
    drawerEl.inert = true;
    drawerEl.setAttribute('aria-hidden', 'true');
    if (backdropEl) backdropEl.dataset.open = 'false';
    if (typeof onClose === 'function') onClose();
    if (lastFocus && typeof lastFocus.focus === 'function') {
      try { lastFocus.focus({ preventScroll: true }); } catch { /* ignore */ }
    }
  }

  function toggle () {
    if (isOpen()) close();
    else open();
  }

  drawerEl.inert = drawerEl.dataset.open !== 'true';
  if (backdropEl) backdropEl.addEventListener('click', close);
  const closeBtn = drawerEl.querySelector('[data-drawer-close]');
  if (closeBtn) closeBtn.addEventListener('click', close);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isOpen()) {
      e.preventDefault();
      close();
    }
  });

  return { open, close, toggle, isOpen };
}

/* --- Skeleton Loading System ------------------------------------ */

const pills = widths => `<div class="m-skeleton-pills">${widths
  .map(width => `<span class="m-skeleton m-skeleton--pill" style="width:${width}px"></span>`).join('')}</div>`;

/**
 * Build editorial skeleton HTML for common ScienceBowlReader surfaces.
 * @param {'cards'|'rows'|'stage'|'table'|'table-rows'|'set-grid'|'pills'|'stats'|'breakdown'|'charts'|'tournament-cards'|'search'|'settings'|'profile'} variant
 * @param {number} [count=4]
 * The server draws these into the page too: an empty element marked
 * data-skeleton="rows 8" arrives already filled (renderPage() in
 * server/pages.js), so nothing is blank while the scripts load.
 */
export function skeletonMarkup (variant = 'cards', count = 4) {
  const n = Math.max(1, count);

  if (variant === 'stage') {
    return `
      <div class="m-skeleton-stage" role="status" aria-label="Loading question">
        <div class="m-skeleton-card__top">
          <span class="m-skeleton m-skeleton--pill" style="width: 110px"></span>
          <span class="m-skeleton m-skeleton--line" style="width: 160px"></span>
        </div>
        <span class="m-skeleton m-skeleton--line" style="width: 98%"></span>
        <span class="m-skeleton m-skeleton--line" style="width: 94%"></span>
        <span class="m-skeleton m-skeleton--line" style="width: 89%"></span>
        <span class="m-skeleton m-skeleton--line" style="width: 64%"></span>
        <div class="m-skeleton-status" data-skeleton-slow>Still loading — fetching questions…</div>
      </div>
    `;
  }

  if (variant === 'pills') {
    const widths = [78, 96, 68, 112, 84, 92, 74, 104];
    const items = Array.from({ length: n }, (_, i) =>
      `<span class="m-skeleton m-skeleton--pill" style="width:${widths[i % widths.length]}px"></span>`
    ).join('');
    return `<div class="m-skeleton-pills" role="status" aria-label="Loading options">${items}</div>`;
  }

  if (variant === 'rows') {
    const items = Array.from({ length: n }, (_, i) => `
      <div class="m-skeleton-row">
        <div style="display:flex;align-items:center;gap:0.75rem;flex:1">
          <span class="m-skeleton m-skeleton--circle" style="width:28px;height:28px;flex-shrink:0"></span>
          <div style="display:flex;flex-direction:column;gap:0.4rem;flex:1">
            <span class="m-skeleton m-skeleton--line" style="width:${42 + (i % 3) * 14}%"></span>
            <span class="m-skeleton m-skeleton--line" style="width:${26 + (i % 2) * 12}%;height:10px"></span>
          </div>
        </div>
        <span class="m-skeleton m-skeleton--pill" style="width:68px"></span>
      </div>
    `).join('');
    return `<div class="m-skeleton-stack" role="status" aria-label="Loading list">${items}<div class="m-skeleton-status" data-skeleton-slow>Still loading…</div></div>`;
  }

  if (variant === 'table') {
    const items = Array.from({ length: n }, (_, i) => `
      <div class="m-skeleton-row">
        <span class="m-skeleton m-skeleton--line" style="width:36px"></span>
        <span class="m-skeleton m-skeleton--line" style="width:${30 + (i % 4) * 8}%;flex:1;max-width:240px"></span>
        <span class="m-skeleton m-skeleton--line" style="width:72px"></span>
        <span class="m-skeleton m-skeleton--line" style="width:64px"></span>
      </div>
    `).join('');
    return `<div class="m-skeleton-stack" role="status" aria-label="Loading table">${items}<div class="m-skeleton-status" data-skeleton-slow>Still loading…</div></div>`;
  }

  if (variant === 'set-grid' || variant === 'tournament-cards') {
    const items = Array.from({ length: n }, (_, i) => `
      <div class="m-skeleton-card">
        <div class="m-skeleton-card__top">
          <span class="m-skeleton m-skeleton--title" style="width:${58 + (i % 3) * 10}%"></span>
          <span class="m-skeleton m-skeleton--pill" style="width:52px"></span>
        </div>
        <span class="m-skeleton m-skeleton--line" style="width:75%"></span>
        <div class="m-skeleton-pills" style="margin-top:0.25rem">
          <span class="m-skeleton m-skeleton--pill" style="width:66px;height:22px"></span>
          <span class="m-skeleton m-skeleton--pill" style="width:82px;height:22px"></span>
          <span class="m-skeleton m-skeleton--pill" style="width:70px;height:22px"></span>
        </div>
      </div>
    `).join('');
    return `<div class="m-skeleton-grid" role="status" aria-label="Loading items">${items}</div><div class="m-skeleton-status" data-skeleton-slow>Still loading…</div>`;
  }

  if (variant === 'stats') {
    const items = Array.from({ length: n }, () => `
      <div class="m-skeleton-card">
        <span class="m-skeleton m-skeleton--line" style="width:45%;height:11px"></span>
        <span class="m-skeleton m-skeleton--title" style="width:62%;height:28px"></span>
      </div>
    `).join('');
    return `<div class="m-skeleton-grid" role="status" aria-label="Loading stats">${items}</div>`;
  }

  // Rows for a <tbody> whose table is already on the page.
  if (variant === 'table-rows') {
    return Array.from({ length: n }, (_, i) => `
      <tr aria-hidden="true">
        <td><span class="m-skeleton m-skeleton--line" style="width:24px"></span></td>
        <td><span class="m-skeleton m-skeleton--line" style="width:${34 + (i % 4) * 12}%"></span></td>
        <td><span class="m-skeleton m-skeleton--line" style="width:40px"></span></td>
      </tr>
    `).join('');
  }

  // Stats pages: the totals, then the table under them.
  if (variant === 'breakdown') {
    return `${skeletonMarkup('stats', 4)}<div style="margin-top:0.85rem">${skeletonMarkup('table', n)}</div>`;
  }

  if (variant === 'charts') {
    const items = Array.from({ length: n }, () => `
      <div class="m-skeleton-card">
        <span class="m-skeleton m-skeleton--title" style="width:180px"></span>
        <span class="m-skeleton m-skeleton--block" style="height:240px"></span>
      </div>
    `).join('');
    return `<div class="m-skeleton-stack" role="status" aria-label="Loading charts">${items}<div class="m-skeleton-status" data-skeleton-slow>Still loading…</div></div>`;
  }

  if (variant === 'search') {
    return `
      <div class="m-skeleton-card" role="status" aria-label="Loading search">
        <span class="m-skeleton m-skeleton--block" style="height:42px"></span>
        ${pills([140, 96, 118, 84])}
        ${pills([120, 210, 110, 76])}
      </div>
    `;
  }

  if (variant === 'settings') {
    const items = Array.from({ length: n }, (_, i) => `
      <div class="m-skeleton-card">
        <span class="m-skeleton m-skeleton--title" style="width:${110 + (i % 3) * 24}px"></span>
        <span class="m-skeleton m-skeleton--line" style="width:88%"></span>
        <span class="m-skeleton m-skeleton--block" style="height:38px"></span>
        <span class="m-skeleton m-skeleton--line" style="width:46%"></span>
      </div>
    `).join('');
    return `<div class="settings-grid" role="status" aria-label="Loading settings">${items}</div>`;
  }

  if (variant === 'profile') {
    const statItems = Array.from({ length: 4 }, (_, i) => `
      <div class="profile-stat">
        <span class="m-skeleton m-skeleton--title" style="width:${64 - (i % 2) * 10}%;height:28px"></span>
        <span class="m-skeleton m-skeleton--line" style="width:${58 + (i % 2) * 8}%;height:17px;margin-top:.35rem"></span>
      </div>
    `).join('');
    return `
      <header class="c-page-head profile-page-head" role="status" aria-label="Loading profile">
        <span class="c-page-head__eyebrow">Player profile</span>
        <div class="profile-hdr-row">
          <div class="profile-hdr-left">
            <span class="m-skeleton m-skeleton--circle" style="width:64px;height:64px;flex-shrink:0"></span>
            <div style="display:flex;flex-direction:column;gap:0.45rem;min-width:160px">
              <span class="m-skeleton m-skeleton--title" style="width:180px"></span>
              <span class="m-skeleton m-skeleton--line" style="width:110px"></span>
            </div>
          </div>
          <div class="profile-hdr-links">
            <span class="m-skeleton m-skeleton--pill" style="width:92px;height:34px"></span>
            <span class="m-skeleton m-skeleton--line" style="width:168px;height:20px"></span>
          </div>
        </div>
      </header>
      <section class="profile-stats">${statItems}</section>
      <section class="profile-section">
        <div class="profile-section-hdr">
          <span class="m-skeleton m-skeleton--line" style="width:105px;height:14px"></span>
          <span class="m-skeleton m-skeleton--line" style="width:135px;height:14px"></span>
        </div>
        ${skeletonMarkup('cards', n)}
      </section>
    `;
  }

  // Default: 'cards' (question cards, database results, starred items)
  const items = Array.from({ length: n }, (_, i) => `
    <div class="m-skeleton-card">
      <div class="m-skeleton-card__top">
        <span class="m-skeleton m-skeleton--pill" style="width:${95 + (i % 3) * 20}px"></span>
        <span class="m-skeleton m-skeleton--line" style="width:120px"></span>
      </div>
      <span class="m-skeleton m-skeleton--line" style="width:96%"></span>
      <span class="m-skeleton m-skeleton--line" style="width:91%"></span>
      <span class="m-skeleton m-skeleton--line" style="width:72%"></span>
      <div style="display:flex;justify-content:space-between;align-items:center;margin-top:0.25rem">
        <span class="m-skeleton m-skeleton--line" style="width:38%"></span>
        <span class="m-skeleton m-skeleton--pill" style="width:74px;height:22px"></span>
      </div>
    </div>
  `).join('');
  return `<div class="m-skeleton-stack" role="status" aria-label="Loading results">${items}<div class="m-skeleton-status" data-skeleton-slow>Taking longer than usual — still loading…</div></div>`;
}

const slowTimers = new WeakMap();

/**
 * Render skeleton markup into a container and automatically surface a subtle
 * "still loading" note if the operation exceeds `slowMs`.
 */
export function renderLoading (container, variant = 'cards', count = 4, { slowMs = 3500, slowText } = {}) {
  if (!container) return () => {};
  clearLoadingTimer(container);
  // Keep the one the page arrived with, so the shimmer doesn't start over.
  const drawn = container.dataset.skeleton === `${variant} ${count}` && container.querySelector('.m-skeleton');
  if (!drawn) container.innerHTML = skeletonMarkup(variant, count);
  const note = container.querySelector('[data-skeleton-slow]');
  if (note && slowText) note.textContent = slowText;
  const timer = setTimeout(() => {
    if (note && container.contains(note)) note.classList.add('is-visible');
  }, slowMs);
  slowTimers.set(container, timer);
  return () => clearLoadingTimer(container);
}

export function clearLoadingTimer (container) {
  if (!container) return;
  const prev = slowTimers.get(container);
  if (prev) {
    clearTimeout(prev);
    slowTimers.delete(container);
  }
}

/**
 * Render a clean, non-blank error/timeout fallback with an optional Retry button.
 */
export function renderLoadError (container, {
  title = 'Could not load right now',
  message = 'Check your connection or try again in a moment.',
  retryLabel = 'Try again',
  onRetry = null
} = {}) {
  if (!container) return;
  clearLoadingTimer(container);
  const wrap = document.createElement('div');
  wrap.className = 'm-load-fallback';
  wrap.setAttribute('role', 'alert');

  const h = document.createElement('div');
  h.className = 'm-load-fallback__title';
  h.textContent = title;
  wrap.appendChild(h);

  const p = document.createElement('p');
  p.className = 'm-load-fallback__msg';
  p.textContent = message;
  wrap.appendChild(p);

  if (typeof onRetry === 'function') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-sm btn-primary m-pressable';
    btn.textContent = retryLabel;
    btn.addEventListener('click', onRetry);
    wrap.appendChild(btn);
  }

  container.replaceChildren(wrap);
}

/* --- Non-blocking Editorial Toast ------------------------------- */

let toastStack = null;

export function showToast (message, { type = 'info', duration = 3200 } = {}) {
  if (typeof document === 'undefined') return;
  if (!toastStack || !document.body.contains(toastStack)) {
    toastStack = document.createElement('div');
    toastStack.className = 'm-toast-stack';
    toastStack.setAttribute('aria-live', 'polite');
    document.body.appendChild(toastStack);
  }

  const toast = document.createElement('div');
  toast.className = `m-toast m-toast--${type}`;
  toast.textContent = message;
  toastStack.appendChild(toast);

  window.requestAnimationFrame(() => toast.classList.add('is-shown'));

  setTimeout(() => {
    toast.classList.remove('is-shown');
    setTimeout(() => toast.remove(), 220);
  }, duration);
}
