import account from './accounts.js';
import { showAnnouncementOnce } from './utilities/announcement.js';
import { watchMaintenance } from './utilities/maintenance-notice.js';

// Javascript code common to *all* pages of the site.

function isTouchDevice () {
  if ('ontouchstart' in window) return true;
  // eslint-disable-next-line no-undef
  return window.DocumentTouch && document instanceof DocumentTouch;
}

const tooltipTriggerList = [].slice.call(document.querySelectorAll('[data-bs-toggle="tooltip"]'));
for (const tooltipTriggerEl of tooltipTriggerList) {
  if (isTouchDevice()) continue;
  // eslint-disable-next-line no-new
  new bootstrap.Tooltip(tooltipTriggerEl);
}

// After a fresh Google login, clear the cached auth state so getUsername() re-fetches
if (new URLSearchParams(window.location.search).get('_loggedIn')) {
  window.sessionStorage.removeItem('account-username');
  const url = new URL(window.location.href);
  url.searchParams.delete('_loggedIn');
  window.history.replaceState({}, '', url);
}

function initials (name) {
  if (!name) return '?';
  const parts = name.trim().split(/\s+/);
  return (parts[0][0] + (parts[1]?.[0] ?? '')).toUpperCase();
}

// Sections that need an account (everything else in the navbar is public).
// Signed-out visitors see them grayed out with a hover note; the link itself
// still works and lands on the log-in page, which returns them here.
const MEMBERS_ONLY = ['/multiplayer', '/tournaments', '/db', '/source-check'];

function getOrCreateUtilityGroup (navbar) {
  let group = navbar.querySelector('.nav-utility-actions');
  if (group) return group;

  const container = navbar.querySelector('.container-fluid') || navbar;
  group = document.createElement('div');
  group.className = 'nav-utility-actions';
  const toggler = container.querySelector('.navbar-toggler');
  if (toggler) container.insertBefore(group, toggler);
  else container.appendChild(group);
  return group;
}

function routeMatches (pathname, href) {
  if (!href || href === '/') return pathname === '/';
  if (href === '/db') {
    return pathname === '/db' || pathname.startsWith('/db/') || pathname.startsWith('/database');
  }
  return pathname === href || pathname.startsWith(href + '/');
}

function ensureMobileSubLinks (navItem, label, links) {
  if (!navItem || navItem.querySelector('.nav-mobile-sub')) return;
  const sub = document.createElement('div');
  sub.className = 'nav-mobile-sub';
  sub.setAttribute('role', 'group');
  sub.setAttribute('aria-label', label);

  const path = window.location.pathname;
  for (const item of links) {
    const a = document.createElement('a');
    a.className = 'nav-mobile-sub__link';
    a.href = item.href;
    a.textContent = item.label;
    if (path === item.href || (item.href !== '/multiplayer' && item.href !== '/db' && path.startsWith(item.href + '/'))) {
      a.classList.add('is-active');
      a.setAttribute('aria-current', 'page');
    }
    sub.appendChild(a);
  }
  navItem.appendChild(sub);
}

function enhanceNavbar () {
  const navbar = document.getElementById('navbar') || document.querySelector('.navbar');
  if (!navbar) return;

  const primaryNav = navbar.querySelector('#navbarSupportedContent > .navbar-nav') ||
    navbar.querySelector('.navbar-nav');
  if (primaryNav) {
    // 1. Ensure Tournaments nav item exists right after Multiplayer
    if (!primaryNav.querySelector('a.nav-link[href="/tournaments"]')) {
      const li = document.createElement('li');
      li.className = 'nav-item nav-tournaments';
      li.innerHTML = '<a class="nav-link" href="/tournaments">Tournaments</a>';

      const mpItem = primaryNav.querySelector('.nav-multiplayer') ||
        primaryNav.querySelector('a.nav-link[href="/multiplayer"]')?.closest('li');
      if (mpItem && mpItem.parentElement === primaryNav) {
        mpItem.insertAdjacentElement('afterend', li);
      } else {
        primaryNav.appendChild(li);
      }
    }

    // 2. Render accessible mobile/touch sub-links inside the collapsed drawer
    const mpItem = primaryNav.querySelector('.nav-multiplayer') ||
      primaryNav.querySelector('a.nav-link[href="/multiplayer"]')?.closest('li');
    ensureMobileSubLinks(mpItem, 'Multiplayer sections', [
      { href: '/multiplayer', label: 'Solo Rooms' },
      { href: '/multiplayer/team', label: 'Team Mode' }
    ]);

    const dbItem = primaryNav.querySelector('.nav-database') ||
      primaryNav.querySelector('a.nav-link[href="/db"]')?.closest('li');
    const hasTopLevelSourceCheck = Boolean(primaryNav.querySelector(':scope > .nav-item > a.nav-link[href="/source-check"]'));
    const dbSubLinks = [
      { href: '/db', label: 'Search' },
      { href: '/db/sets', label: 'Browse sets' }
    ];
    if (!hasTopLevelSourceCheck) {
      dbSubLinks.push({ href: '/source-check', label: 'Source check' });
    }
    ensureMobileSubLinks(dbItem, 'Database sections', dbSubLinks);

    // 3. Mark the active route cleanly across all pages
    const path = window.location.pathname;
    const links = Array.from(primaryNav.querySelectorAll(':scope > .nav-item > .nav-link'));
    for (const link of links) {
      const href = link.getAttribute('href');
      const isActive = routeMatches(path, href);
      link.classList.toggle('active', isActive);
      if (isActive) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
  }

  // 4. Mount global Quick Search button into the top utility bar
  mountQuickSearch(navbar);
}

/* --- Global Quick Search (Cmd/Ctrl + K) -------------------------- */

const QUICK_JUMP_ITEMS = [
  { label: 'Singleplayer Tossups', meta: 'Practice solo', href: '/singleplayer/tossups' },
  { label: 'Singleplayer Bonuses', meta: 'Practice boni', href: '/singleplayer/bonuses' },
  { label: 'Multiplayer Solo Rooms', meta: 'Live buzzer rooms', href: '/multiplayer' },
  { label: 'Team Mode', meta: '4v4 team rooms', href: '/multiplayer/team' },
  { label: 'Tournaments', meta: 'Live & scheduled events', href: '/tournaments' },
  { label: 'Browse Question Sets', meta: 'All packets & rounds', href: '/db/sets' },
  { label: 'Source Check', meta: 'Verify question sources', href: '/source-check' },
  { label: 'Leaderboards', meta: 'PP & celerity rankings', href: '/leaderboards' },
  { label: 'Upload Packet', meta: 'Import custom sets', href: '/upload' }
];

const SEARCH_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.6-3.6"/></svg>';

function isLiveLockdownPage () {
  const p = window.location.pathname || '';
  return p.startsWith('/tournaments/play') || p.startsWith('/tournaments/room');
}

function isEditableTarget (target) {
  if (!target || target.nodeType !== 1) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  return false;
}

function isGameplayActivelyBusy () {
  if (isLiveLockdownPage()) return true;
  const busyBar = document.querySelector(
    '[data-bar-state="answering"], [data-bar-state="checking"], [data-bar-state="bonus-input"]'
  );
  if (busyBar) return true;
  const answerInput = document.getElementById('answer-input');
  if (answerInput && document.activeElement === answerInput) return true;
  return false;
}

function mountQuickSearch (navbar) {
  if (isLiveLockdownPage()) return;
  if (document.getElementById('nav-quick-search-btn')) return;

  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
  const shortcutLabel = isMac ? '⌘K' : 'Ctrl K';

  const btn = document.createElement('button');
  btn.id = 'nav-quick-search-btn';
  btn.type = 'button';
  btn.className = 'nav-qsearch-btn m-pressable';
  btn.setAttribute('aria-label', `Quick search questions (${shortcutLabel})`);
  btn.setAttribute('title', `Quick search (${shortcutLabel})`);
  btn.innerHTML =
    `<span class="nav-qsearch-btn__icon">${SEARCH_ICON}</span>` +
    '<span class="nav-qsearch-btn__text">Search</span>' +
    `<kbd class="nav-qsearch-btn__kbd">${shortcutLabel}</kbd>`;

  const group = getOrCreateUtilityGroup(navbar);
  const themeBtn = group.querySelector('#color-theme-toggle');
  if (themeBtn) group.insertBefore(btn, themeBtn);
  else group.prepend(btn);

  let modal = null;
  let input = null;
  let listEl = null;
  let lastFocus = null;
  let activeIdx = 0;
  let renderedItems = [];

  function buildModal () {
    if (modal) return modal;
    modal = document.createElement('div');
    modal.id = 'quick-search-modal';
    modal.className = 'qsearch-backdrop';
    modal.dataset.open = 'false';
    modal.setAttribute('aria-hidden', 'true');
    modal.innerHTML = `
      <div class="qsearch-dialog" role="dialog" aria-modal="true" aria-labelledby="qsearch-dialog-title">
        <h2 class="visually-hidden" id="qsearch-dialog-title">Quick search</h2>
        <form class="qsearch-form" id="qsearch-form" autocomplete="off">
          <span class="qsearch-form__icon">${SEARCH_ICON}</span>
          <input type="search" id="qsearch-input" class="qsearch-input" placeholder="Search questions, answers, or jump to a page…" aria-label="Search questions or jump to a page">
          <button type="button" class="qsearch-close" id="qsearch-close" aria-label="Close quick search">Esc</button>
        </form>
        <div class="qsearch-results" id="qsearch-results" role="listbox" aria-label="Quick search suggestions"></div>
        <div class="qsearch-foot">
          <span><kbd>↑</kbd> <kbd>↓</kbd> navigate</span>
          <span><kbd>↵</kbd> open</span>
          <span><kbd>Esc</kbd> close</span>
        </div>
      </div>
    `;
    document.body.appendChild(modal);

    input = modal.querySelector('#qsearch-input');
    listEl = modal.querySelector('#qsearch-results');

    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeModal();
    });
    modal.querySelector('#qsearch-close').addEventListener('click', closeModal);

    modal.querySelector('#qsearch-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const target = renderedItems[activeIdx];
      if (target) {
        window.location.href = target.href;
        return;
      }
      const q = input.value.trim();
      if (q) window.location.href = `/db?queryString=${encodeURIComponent(q)}`;
    });

    input.addEventListener('input', () => {
      activeIdx = 0;
      renderSuggestions();
    });

    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (renderedItems.length) {
          activeIdx = (activeIdx + 1) % renderedItems.length;
          syncActiveItem();
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (renderedItems.length) {
          activeIdx = (activeIdx - 1 + renderedItems.length) % renderedItems.length;
          syncActiveItem();
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeModal();
      }
    });

    return modal;
  }

  function renderSuggestions () {
    const q = (input?.value || '').trim();
    const ql = q.toLowerCase();
    renderedItems = [];

    if (q) {
      renderedItems.push({
        label: `Search database for "${q}"`,
        meta: 'Questions & answers',
        href: `/db?queryString=${encodeURIComponent(q)}`,
        primary: true
      });
      renderedItems.push({
        label: `Search answerlines for "${q}"`,
        meta: 'Answers only',
        href: `/db?queryString=${encodeURIComponent(q)}&searchType=answer`
      });
      renderedItems.push({
        label: `Search question text for "${q}"`,
        meta: 'Questions only',
        href: `/db?queryString=${encodeURIComponent(q)}&searchType=question`
      });
    }

    const matchingPages = QUICK_JUMP_ITEMS.filter(item =>
      !ql || item.label.toLowerCase().includes(ql) || item.meta.toLowerCase().includes(ql)
    );
    renderedItems.push(...matchingPages.slice(0, q ? 4 : 7));

    if (activeIdx >= renderedItems.length) activeIdx = 0;

    listEl.replaceChildren();
    renderedItems.forEach((item, idx) => {
      const a = document.createElement('a');
      a.className = 'qsearch-item' + (idx === activeIdx ? ' is-active' : '') + (item.primary ? ' is-primary' : '');
      a.href = item.href;
      a.setAttribute('role', 'option');
      a.setAttribute('aria-selected', idx === activeIdx ? 'true' : 'false');

      const lbl = document.createElement('span');
      lbl.className = 'qsearch-item__label';
      lbl.textContent = item.label;
      const meta = document.createElement('span');
      meta.className = 'qsearch-item__meta';
      meta.textContent = item.meta;

      a.append(lbl, meta);
      a.addEventListener('mouseenter', () => {
        activeIdx = idx;
        syncActiveItem();
      });
      listEl.appendChild(a);
    });
  }

  function syncActiveItem () {
    const items = listEl.querySelectorAll('.qsearch-item');
    items.forEach((el, idx) => {
      const active = idx === activeIdx;
      el.classList.toggle('is-active', active);
      el.setAttribute('aria-selected', active ? 'true' : 'false');
      if (active) el.scrollIntoView({ block: 'nearest' });
    });
  }

  function openModal () {
    buildModal();
    lastFocus = document.activeElement;
    modal.dataset.open = 'true';
    modal.setAttribute('aria-hidden', 'false');
    modal.inert = false;
    activeIdx = 0;
    renderSuggestions();
    window.requestAnimationFrame(() => {
      input.focus();
      input.select();
    });
  }

  function closeModal () {
    if (!modal || modal.dataset.open !== 'true') return;
    modal.dataset.open = 'false';
    modal.setAttribute('aria-hidden', 'true');
    modal.inert = true;
    if (lastFocus && typeof lastFocus.focus === 'function') {
      try { lastFocus.focus({ preventScroll: true }); } catch { /* ignore */ }
    }
  }

  btn.addEventListener('click', openModal);

  document.addEventListener('keydown', (e) => {
    const isModK = (e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k';
    if (isModK) {
      if (modal && modal.dataset.open === 'true') {
        e.preventDefault();
        closeModal();
        return;
      }
      if (isEditableTarget(e.target) || isGameplayActivelyBusy()) return;
      e.preventDefault();
      openModal();
      return;
    }
    if (e.key === 'Escape' && modal && modal.dataset.open === 'true') {
      e.preventDefault();
      closeModal();
    }
  });
}

function lockMembersOnlyNav () {
  document.querySelectorAll('#navbar .navbar-nav .nav-item > .nav-link').forEach((link, i) => {
    if (!MEMBERS_ONLY.includes(link.getAttribute('href'))) return;
    const item = link.parentElement;
    if (item.classList.contains('nav-locked')) return;
    item.classList.add('nav-locked');
    link.setAttribute('aria-describedby', `nav-lock-tip-${i}`);
    item.insertAdjacentHTML('beforeend', `<span class="nav-lock-tip" id="nav-lock-tip-${i}" role="tooltip">Sign up / Log in to access</span>`);
  });
}

function buildAccountDropdown ({ authed, name, username, admin }) {
  const loginLink = document.getElementById('login-link');
  if (!loginLink) return;
  const parentLi = loginLink.closest('li');
  if (!parentLi) return;

  // Signed out: Log in / Sign up buttons that return to the current page, and
  // the sections that need an account grayed out.
  if (!authed) {
    const here = window.location.pathname + window.location.search;
    const back = here === '/' || here.startsWith('/user/') ? '' : here;
    const loginHref = '/user/login' + (back ? '?redirect=' + encodeURIComponent(back) : '');
    const signupHref = '/user/login?mode=signup' + (back ? '&redirect=' + encodeURIComponent(back) : '');
    parentLi.outerHTML = `
      <li class="nav-item ed-nav-auth ed-nav-auth--fade" id="account-nav">
        <a class="btn btn-sm btn-outline-secondary" id="login-link" href="${loginHref}">Log in</a>
        <a class="btn btn-sm btn-primary" href="${signupHref}">Sign up</a>
      </li>
    `;
    lockMembersOnlyNav();
    document.body.classList.add('account-nav-ready');
    return;
  }

  const display = username || name || 'Account';
  const avatar = initials(display);

  // Your profile and starred questions live on the home page now, which the
  // logo links to, so the menu only carries what isn't there.
  const authedItems = `
    <li class="ed-user-menu-hdr">Signed in as <b>${display}</b></li>
    <li><a class="dropdown-item" href="/user/stats/tossups">Stats &amp; progress</a></li>
    <li><a class="dropdown-item" href="/upload">Upload packet</a></li>
    <li><a class="dropdown-item" href="/settings">Settings</a></li>
    ${admin ? '<li><a class="dropdown-item" href="/admin">Admin console</a></li>' : ''}
    <li><hr class="dropdown-divider"></li>
    <li><a class="dropdown-item" id="nav-logout" href="#">Log out</a></li>
  `;

  parentLi.outerHTML = `
    <li class="nav-item dropdown ed-nav-auth--fade" id="account-nav">
      <a class="ed-user-pill dropdown-toggle" id="login-link" href="#" role="button"
         data-bs-toggle="dropdown" aria-expanded="false">
        <span class="ed-avatar">${avatar}</span>
        <span>${display}</span>
        <span class="ed-caret">▾</span>
      </a>
      <ul class="dropdown-menu dropdown-menu-end ed-user-menu" aria-labelledby="login-link">
        ${authedItems}
      </ul>
    </li>
  `;

  const toggle = document.getElementById('login-link');
  if (toggle && window.bootstrap?.Dropdown) {
    // eslint-disable-next-line no-new
    new window.bootstrap.Dropdown(toggle);
  }

  const logout = document.getElementById('nav-logout');
  if (logout) {
    logout.addEventListener('click', (e) => {
      e.preventDefault();
      fetch('/auth/logout', { method: 'POST' })
        .finally(() => {
          account.deleteUsername();
          window.location.href = '/';
        });
    });
  }

  document.body.classList.add('account-nav-ready');
}

// ── Universal Smooth Sliding Indicator for Connected Button / Tab Groups ──
const SLIDE_GROUP_SPECS = [
  { selector: '.db-tabs', itemSelector: '.db-tab', navDelay: true },
  { selector: '.user-subnav', itemSelector: '.user-subnav__link', navDelay: true },
  { selector: '.about-tabs', itemSelector: '.nav-link', navDelay: true },
  { selector: '.auth-tabs', itemSelector: '.auth-tab', navDelay: false },
  { selector: '.nav-tabs:not(.about-tabs)', itemSelector: '.nav-link', navDelay: false },
  { selector: '.mt-tabs', itemSelector: 'button', navDelay: false },
  { selector: '.sb-scope-group', itemSelector: '.sb-scope-btn', navDelay: false },
  { selector: '.btn-group[role="group"]', itemSelector: 'button, .btn', navDelay: false }
];

function isSlideItemActive (el) {
  if (!el) return false;
  return (
    el.classList.contains('is-active') ||
    el.classList.contains('active') ||
    el.getAttribute('aria-selected') === 'true' ||
    el.getAttribute('aria-current') === 'page' ||
    el.dataset.on === 'true' ||
    el.dataset.active === 'true' ||
    el.getAttribute('aria-pressed') === 'true'
  );
}

function attachSlidingGroup (container, spec) {
  if (!container || container.dataset.mSlideInit === 'true') return;
  if (container.classList.contains('m-segmented')) return;
  if (container.classList.contains('dropdown-checklist')) return;

  const getItems = () => Array.from(container.querySelectorAll(spec.itemSelector))
    .filter(el => !el.hidden && el.offsetParent !== null);

  if (container.querySelectorAll(spec.itemSelector).length < 2) return;

  container.dataset.mSlideInit = 'true';
  container.classList.add('m-slide-group');

  let thumb = container.querySelector(':scope > .m-slide-thumb');
  if (!thumb) {
    thumb = document.createElement('span');
    thumb.className = 'm-slide-thumb';
    thumb.setAttribute('aria-hidden', 'true');
    container.prepend(thumb);
  }

  let initialized = false;
  let animatingUntil = 0;
  let lastWidth = container.clientWidth;

  function moveThumb (target, instant = false) {
    if (!target || target.offsetWidth === 0) {
      thumb.style.opacity = '0';
      return;
    }
    const cRect = container.getBoundingClientRect();
    const tRect = target.getBoundingClientRect();
    const left = (tRect.left - cRect.left) + container.scrollLeft;
    const top = (tRect.top - cRect.top) + container.scrollTop;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    const skip = instant || reduced || !initialized;

    if (skip) thumb.style.transition = 'none';
    thumb.style.opacity = '1';
    thumb.style.width = `${tRect.width}px`;
    thumb.style.height = `${tRect.height}px`;
    thumb.style.transform = `translate3d(${left}px, ${top}px, 0)`;

    if (skip) {
      thumb.getBoundingClientRect();
      thumb.style.transition = '';
      initialized = true;
    } else {
      animatingUntil = Date.now() + 340;
    }
  }

  function sync (instant = false) {
    const items = getItems();
    const active = items.find(isSlideItemActive);
    if (!active) {
      thumb.style.opacity = '0';
      return;
    }
    moveThumb(active, instant);
  }

  container.addEventListener('click', (e) => {
    const item = e.target.closest(spec.itemSelector);
    if (!item || !container.contains(item)) return;

    // Cross-page link tabs: slide smoothly to the clicked tab before navigating
    if (
      spec.navDelay &&
      item.tagName === 'A' &&
      item.getAttribute('href') &&
      !e.defaultPrevented &&
      e.button === 0 &&
      !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey
    ) {
      const href = item.getAttribute('href');
      const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
      if (!isSlideItemActive(item) && !reduced) {
        e.preventDefault();
        for (const other of getItems()) {
          other.classList.remove('is-active', 'active');
          other.removeAttribute('aria-current');
        }
        item.classList.add('is-active', 'active');
        moveThumb(item, false);
        window.setTimeout(() => { window.location.href = href; }, 195);
        return;
      }
    }

    // Immediate slide for in-page button groups; MutationObserver / Bootstrap tab event also syncs
    window.requestAnimationFrame(() => sync(false));
  });

  container.addEventListener('shown.bs.tab', () => sync(false));

  if (typeof window.MutationObserver !== 'undefined') {
    const mo = new window.MutationObserver(() => sync(false));
    mo.observe(container, {
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'aria-selected', 'aria-current', 'aria-pressed', 'data-on', 'data-active', 'hidden']
    });
  }

  if (typeof window.ResizeObserver !== 'undefined') {
    const ro = new window.ResizeObserver(() => {
      const w = container.clientWidth;
      const changed = Math.abs(w - lastWidth) > 2;
      lastWidth = w;
      if (Date.now() < animatingUntil) return;
      sync(changed && initialized);
    });
    ro.observe(container);
  }

  window.addEventListener('resize', () => sync(true), { passive: true });
  window.requestAnimationFrame(() => sync(true));
  if (document.fonts?.ready) {
    document.fonts.ready.then(() => sync(true)).catch(() => {});
  }
}

function scanSlidingGroups (root = document) {
  for (const spec of SLIDE_GROUP_SPECS) {
    root.querySelectorAll?.(spec.selector).forEach(el => attachSlidingGroup(el, spec));
  }
}

function initAllSlidingGroups () {
  scanSlidingGroups(document);
  if (typeof window.MutationObserver !== 'undefined' && document.body) {
    const bodyObserver = new window.MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.addedNodes.length) {
          scanSlidingGroups(document);
          break;
        }
      }
    });
    bodyObserver.observe(document.body, { childList: true, subtree: true });
  }
}

enhanceNavbar();
initAllSlidingGroups();

account.getUsername().then(username => {
  if (!username) {
    buildAccountDropdown({ authed: false });
    return;
  }
  if (account.needsUsername() && window.location.pathname !== '/user/setup-username') {
    window.location.href = '/user/setup-username';
    return;
  }
  fetch('/auth/get-profile')
    .then(r => {
      if (!r.ok) throw new Error('Session no longer valid');
      return r.json();
    })
    .then(data => {
      buildAccountDropdown({ authed: true, name: data?.user?.name, username, admin: data?.user?.admin === true });
      showAnnouncementOnce(data?.user);
    })
    .catch(() => {
      account.deleteUsername();
      buildAccountDropdown({ authed: false });
    });
}).catch(() => {
  buildAccountDropdown({ authed: false });
});

watchMaintenance();
