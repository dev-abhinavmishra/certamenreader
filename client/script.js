import account from './accounts.js';
import { showAnnouncementOnce } from './utilities/announcement.js';
import { avatarHTML } from './utilities/avatar.js';
import { watchMaintenance } from './utilities/maintenance-notice.js';
import { showSearchButton } from './utilities/site-search.js';
import { escapeHTML } from './utilities/strings.js';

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

// Sections that need an account (everything else in the navbar is public).
// Signed-out visitors see them grayed out with a hover note; the link itself
// still works and lands on the log-in page, which returns them here.
const MEMBERS_ONLY = ['/multiplayer', '/db', '/source-check'];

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
    // 1. Sub-pages, shown beside their section in the collapsed menu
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

    // 2. Mark the active route cleanly across all pages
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

  closeMenuOnDismiss(navbar);
}

// The collapsed menu lies over the page, so Escape or a click elsewhere
// closes it, like any other popup.
function closeMenuOnDismiss (navbar) {
  const menu = navbar.querySelector('.navbar-collapse');
  const toggler = navbar.querySelector('.navbar-toggler');
  if (!menu || !toggler) return;

  const close = () => window.bootstrap?.Collapse.getInstance(menu)?.hide();

  document.addEventListener('click', (e) => {
    if (menu.classList.contains('show') && !menu.contains(e.target) && !toggler.contains(e.target)) close();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !menu.classList.contains('show')) return;
    const hadFocus = menu.contains(document.activeElement);
    close();
    if (hadFocus) toggler.focus();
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

// Tournaments beta: the tab, and anything marked data-admin-only, is for admins.
// The server turns everyone else away; this keeps it out of sight.
function showAdminOnly (admin) {
  document.documentElement.toggleAttribute('data-admin', admin);
  const shown = document.querySelector('#navbar .nav-tournaments');
  if (!admin) {
    shown?.remove();
    return;
  }
  const multiplayer = document.querySelector('#navbar .nav-link[href="/multiplayer"]')?.closest('li');
  if (shown || !multiplayer) return;
  const active = routeMatches(window.location.pathname, '/tournaments');
  multiplayer.insertAdjacentHTML('afterend', `
    <li class="nav-item nav-tournaments">
      <a class="nav-link${active ? ' active' : ''}" href="/tournaments"${active ? ' aria-current="page"' : ''}>Tournaments</a>
    </li>`);
}

function buildAccountDropdown ({ authed, name, username, admin, picture }) {
  showAdminOnly(authed && admin === true);
  const parentLi = document.getElementById('account-nav') ?? document.getElementById('login-link')?.closest('li');
  if (!parentLi) return;

  // Signed out: Log in / Sign up buttons that return to the current page, and
  // the sections that need an account grayed out.
  if (!authed) {
    const here = window.location.pathname + window.location.search;
    const back = here === '/' || here.startsWith('/user/') ? '' : here;
    const loginHref = '/user/login' + (back ? '?redirect=' + encodeURIComponent(back) : '');
    const signupHref = '/user/login?mode=signup' + (back ? '&redirect=' + encodeURIComponent(back) : '');
    parentLi.outerHTML = `
      <li class="nav-item ed-nav-auth" id="account-nav">
        <p class="ed-nav-auth__note">Sections with a lock need an account.</p>
        <a class="btn btn-sm btn-outline-secondary" id="login-link" href="${loginHref}">Log in</a>
        <a class="btn btn-sm btn-primary" href="${signupHref}">Sign up</a>
      </li>
    `;
    showSearchButton(false);
    lockMembersOnlyNav();
    document.body.classList.add('account-nav-ready');
    return;
  }

  const label = username || name || 'Account';
  const display = escapeHTML(label);

  // Starred questions live on the home page, which the logo links to, so the
  // menu only carries what isn't there.
  const authedItems = `
    <li class="ed-user-menu-hdr">Signed in as <b>${display}</b></li>
    ${username ? `<li><a class="dropdown-item" href="/user/profile/${encodeURIComponent(username)}">Your profile</a></li>` : ''}
    <li><a class="dropdown-item" href="/user/stats/tossups">Stats &amp; progress</a></li>
    <li><a class="dropdown-item" href="/upload">Upload packet</a></li>
    <li><a class="dropdown-item" href="/settings">Settings</a></li>
    ${admin ? '<li><a class="dropdown-item" href="/admin">Admin console</a></li>' : ''}
    <li><hr class="dropdown-divider"></li>
    <li><a class="dropdown-item" id="nav-logout" href="#">Log out</a></li>
  `;

  parentLi.outerHTML = `
    <li class="nav-item dropdown" id="account-nav">
      <a class="ed-user-pill dropdown-toggle" id="login-link" href="#" role="button"
         data-bs-toggle="dropdown" aria-expanded="false">
        ${avatarHTML('ed-avatar', label, picture)}
        <span class="ed-user-pill__name">${display}</span>
        <span class="ed-caret">▾</span>
      </a>
      <ul class="dropdown-menu dropdown-menu-end ed-user-menu" aria-labelledby="login-link">
        ${authedItems}
      </ul>
    </li>
  `;

  showSearchButton(true);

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
          rememberNav(null);
          window.location.href = '/';
        });
    });
  }

  document.body.classList.add('account-nav-ready');
}

// ── Universal Smooth Sliding Indicator for Connected Button / Tab Groups ──
const SLIDE_GROUP_SPECS = [
  { selector: '.db-tabs', itemSelector: '.db-tab' },
  { selector: '.user-subnav', itemSelector: '.user-subnav__link' },
  { selector: '.about-tabs', itemSelector: '.nav-link' },
  { selector: '.auth-tabs', itemSelector: '.auth-tab' },
  { selector: '.nav-tabs:not(.about-tabs)', itemSelector: '.nav-link' },
  { selector: '.mt-tabs', itemSelector: 'button' },
  { selector: '.sb-scope-group', itemSelector: '.sb-scope-btn' },
  { selector: '.btn-group[role="group"]', itemSelector: 'button, .btn' }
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
    // At most one scan per frame: a tossup being read adds a word at a time.
    let queued = false;
    const bodyObserver = new window.MutationObserver((mutations) => {
      if (queued || !mutations.some(m => m.addedNodes.length)) return;
      queued = true;
      window.requestAnimationFrame(() => {
        queued = false;
        scanSlidingGroups(document);
      });
    });
    bodyObserver.observe(document.body, { childList: true, subtree: true });
  }
}

enhanceNavbar();
initAllSlidingGroups();

// The account button is drawn straight away from what the last page showed, then
// checked with the server and redrawn only if something changed. Waiting for the
// server first made it pop in late on every page.
const NAV_KEY = 'nav-account';
const GUEST = JSON.stringify({ authed: false });

function rememberNav (state) {
  try {
    if (state) window.localStorage.setItem(NAV_KEY, state);
    else window.localStorage.removeItem(NAV_KEY);
  } catch { /* storage is off: the button just appears a moment later */ }
}

function recallNav () {
  try {
    const state = window.localStorage.getItem(NAV_KEY);
    return state && typeof JSON.parse(state).authed === 'boolean' ? state : null;
  } catch {
    return null;
  }
}

let shownNav = recallNav();
if (shownNav) buildAccountDropdown(JSON.parse(shownNav));

function showNav (state) {
  if (state !== shownNav) buildAccountDropdown(JSON.parse(state));
  shownNav = state;
  rememberNav(state);
}

// The settings page changed the picture.
document.addEventListener('picture-changed', ({ detail }) => {
  if (shownNav) showNav(JSON.stringify({ ...JSON.parse(shownNav), picture: detail.picture ?? undefined }));
});

account.getUsername().then(async username => {
  if (!username) {
    showNav(GUEST);
    return;
  }
  if (account.needsUsername() && window.location.pathname !== '/user/setup-username') {
    window.location.href = '/user/setup-username';
    return;
  }
  const response = await fetch('/auth/get-profile');
  if (response.status === 401) {
    account.deleteUsername();
    showNav(GUEST);
    return;
  }
  if (!response.ok) throw new Error(`Profile request failed: ${response.status}`);
  const { user } = await response.json();
  showNav(JSON.stringify({ authed: true, name: user?.name, username, admin: user?.admin === true, picture: user?.picture }));
  showAnnouncementOnce(user);
}).catch(() => {
  // Offline or a server hiccup: keep what is showing.
  if (!shownNav) buildAccountDropdown({ authed: false });
});

watchMaintenance();
