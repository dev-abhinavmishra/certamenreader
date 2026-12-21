// Helpers shared by the tournament list, lobby and manage pages.
//
// Everything user-supplied (tournament names, descriptions, usernames, typed
// answers) goes into the page through h() / textContent, never raw innerHTML.

const API = '/api/tournaments';

export class ApiError extends Error {
  constructor (message, status) {
    super(message);
    this.status = status;
  }
}

const FALLBACK_MESSAGES = {
  400: 'That request was not accepted.',
  401: 'Your session has expired. Please log in again.',
  403: "You don't have access to this tournament.",
  404: 'That tournament could not be found. It may have been deleted.',
  429: 'Too many requests. Please wait a moment and try again.'
};

// fetch() wrapper for /api/tournaments. Resolves with the parsed JSON body (or
// {} for an empty 200) and rejects with an ApiError carrying the server's
// { error } message when the response is not ok.
export async function api (path = '', { method = 'GET', body, query } = {}) {
  let url = API + path;
  if (query) {
    const qs = new URLSearchParams(query).toString();
    if (qs) url += '?' + qs;
  }
  const init = { method, headers: { Accept: 'application/json' }, credentials: 'same-origin' };
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetch(url, init);
  } catch (_e) {
    throw new ApiError('Could not reach the server. Check your connection and try again.', 0);
  }

  let data = {};
  const text = await response.text();
  if (text) {
    try { data = JSON.parse(text); } catch (_e) { data = {}; }
  }

  if (response.status === 401) {
    window.location.href = '/user/login?redirect=' + encodeURIComponent(window.location.pathname + window.location.search);
  }
  if (!response.ok) {
    const message = (data && typeof data.error === 'string' && data.error) ||
      FALLBACK_MESSAGES[response.status] ||
      `Something went wrong (HTTP ${response.status}).`;
    throw new ApiError(message, response.status);
  }
  return data || {};
}

// Small DOM builder. Props: class, text, dataset, style (string), on<Event>
// handlers, booleans (true → empty attribute), anything else → attribute.
export function h (tag, props, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key === 'value' && 'value' in node) node.value = value;
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (value === true) node.setAttribute(key, '');
    else node.setAttribute(key, String(value));
  }
  append(node, children);
  return node;
}

function append (node, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof window.Node ? child : String(child));
  }
}

export function clear (node, ...children) {
  node.replaceChildren();
  append(node, children);
  return node;
}

export function escapeHtml (value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

export function plural (n, one, many = one + 's') {
  return `${n} ${n === 1 ? one : many}`;
}

// ── Time ────────────────────────────────────────────────────────────────

// The server reports its clock as serverTime (ISO string or epoch ms). The
// offset corrects countdowns for a client whose clock is a few minutes out.
let clockOffset = 0;
export function syncClock (serverTime, requestStartedAt) {
  if (serverTime === undefined || serverTime === null) return;
  const server = new Date(serverTime).getTime();
  if (!Number.isFinite(server)) return;
  const now = Date.now();
  const midpoint = requestStartedAt ? (requestStartedAt + now) / 2 : now;
  clockOffset = server - midpoint;
}
export function serverNow () {
  return Date.now() + clockOffset;
}
export function clockSkewSeconds () {
  return Math.round(clockOffset / 1000);
}

export function timeZoneName () {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'your local time';
  } catch (_e) {
    return 'your local time';
  }
}

const dateTimeFmt = new Intl.DateTimeFormat(undefined, {
  weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short'
});
const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' });
const shortDateFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

export function formatDateTime (value) {
  const d = new Date(value);
  return Number.isFinite(d.getTime()) ? dateTimeFmt.format(d) : '—';
}
export function formatTime (value) {
  const d = new Date(value);
  return Number.isFinite(d.getTime()) ? timeFmt.format(d) : '—';
}
export function formatDate (value) {
  const d = new Date(value);
  return Number.isFinite(d.getTime()) ? shortDateFmt.format(d) : '—';
}

// "2d 4h", "3h 05m", "12:04", "0:09"
export function formatCountdown (ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

// Start/end of a round's join window, in ms.
export function roundWindow (round) {
  const start = new Date(round.startsAt).getTime();
  const minutes = Number(round.joinWindowMinutes ?? 10);
  return { start, end: start + minutes * 60 * 1000 };
}

// 'upcoming' | 'open' | 'closed' by the clock alone.
export function windowState (round, now = serverNow()) {
  const { start, end } = roundWindow(round);
  if (!Number.isFinite(start)) return 'upcoming';
  if (now < start) return 'upcoming';
  if (now < end) return 'open';
  return 'closed';
}

// <input type="datetime-local"> works in the browser's zone with no offset.
export function toLocalInputValue (value) {
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return '';
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export function fromLocalInputValue (value) {
  if (!value) return null;
  // A date-time string without an offset is parsed as local time.
  const d = new Date(value);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

// ── UI bits ─────────────────────────────────────────────────────────────

const STATUS_LABELS = { draft: 'Draft', open: 'Open', closed: 'Closed' };
export function statusPill (status) {
  return h('span', { class: 'tn-pill', dataset: { status: status || 'draft' }, text: STATUS_LABELS[status] || status || 'Draft' });
}

export function modeLabel (mode) {
  return mode === 'voice' ? 'Voice' : 'Text';
}

export function spinner (label = 'Loading…') {
  return h('div', { class: 'empty-state tn-loading', role: 'status' },
    h('span', { class: 'spinner-border spinner-border-sm me-2', 'aria-hidden': 'true' }),
    h('span', { text: label }));
}

export function emptyState (text) {
  return h('div', { class: 'empty-state', text });
}

// A readable error panel for a failed page load.
export function errorPanel (err, { backHref = '/tournaments', backLabel = 'Back to tournaments' } = {}) {
  const status = err && err.status;
  const title = status === 403
    ? 'No access'
    : status === 404 ? 'Not found' : 'Something went wrong';
  return h('div', { class: 'tn-error', role: 'alert' },
    h('h2', { text: title }),
    h('p', { text: (err && err.message) || 'An unexpected error occurred.' }),
    h('a', { class: 'btn btn-outline-secondary btn-sm', href: backHref, text: backLabel }));
}

// Inline alert used next to forms. kind: 'danger' | 'success' | 'warning' | 'info'
export function flash (container, kind, message) {
  if (!container) return;
  if (!message) {
    clear(container);
    return;
  }
  clear(container, h('div', { class: `alert alert-${kind} tn-flash`, role: kind === 'danger' ? 'alert' : 'status', text: message }));
}

export function setBusy (button, busy, busyLabel = 'Saving…') {
  if (!button) return;
  if (busy) {
    button.dataset.label = button.textContent;
    button.disabled = true;
    clear(button, h('span', { class: 'spinner-border spinner-border-sm me-1', 'aria-hidden': 'true' }), busyLabel);
  } else {
    button.disabled = false;
    if (button.dataset.label) button.textContent = button.dataset.label;
  }
}

export async function copyText (text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (_e) {
    const ta = h('textarea', { class: 'tn-offscreen', readonly: true });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (_err) { ok = false; }
    ta.remove();
    return ok;
  }
}

export function inviteLink (tournamentId, joinCode) {
  return `${window.location.origin}/tournaments/${encodeURIComponent(tournamentId)}?code=${encodeURIComponent(joinCode || '')}`;
}

// Promise-based confirmation dialog built on Bootstrap's modal.
//   body: string or Node(s) explaining what will happen.
//   input: { label, type, value, min, max, hint } → resolves with its value.
//   typed: a phrase the user must type exactly before confirming.
// Resolves false (or null when input is used) on cancel.
export function confirmDialog ({ title, body, confirmLabel = 'Confirm', cancelLabel = 'Cancel', danger = false, input = null, typed = null }) {
  const Modal = window.bootstrap && window.bootstrap.Modal;
  if (!Modal) {
    const text = typeof body === 'string' ? body : (title || 'Are you sure?');
    if (typed) {
      // eslint-disable-next-line no-alert
      const answer = window.prompt(`${text}\n\nType "${typed}" to confirm.`);
      return Promise.resolve(answer === typed);
    }
    if (input) {
      // eslint-disable-next-line no-alert
      const answer = window.prompt(`${text}\n\n${input.label}`, input.value ?? '');
      return Promise.resolve(answer === null ? null : answer);
    }
    return Promise.resolve(window.confirm(text));
  }

  return new Promise(resolve => {
    let settled = false;
    let result = input ? null : false;
    const fieldId = 'tn-confirm-field-' + Math.random().toString(36).slice(2);
    const field = input || typed
      ? h('input', {
        class: 'form-control',
        id: fieldId,
        type: input ? (input.type || 'text') : 'text',
        min: input?.min,
        max: input?.max,
        value: input ? String(input.value ?? '') : '',
        autocomplete: 'off',
        spellcheck: 'false'
      })
      : null;
    const confirmBtn = h('button', { type: 'submit', class: `btn ${danger ? 'btn-danger' : 'btn-primary'}`, text: confirmLabel });
    if (typed) confirmBtn.disabled = true;

    const bodyNodes = Array.isArray(body) ? body : [typeof body === 'string' ? h('p', { text: body }) : body];
    const form = h('form', { class: 'modal-content' },
      h('div', { class: 'modal-header' },
        h('h5', { class: 'modal-title', text: title || 'Are you sure?' }),
        h('button', { type: 'button', class: 'btn-close', 'data-bs-dismiss': 'modal', 'aria-label': 'Close' })),
      h('div', { class: 'modal-body tn-confirm-body' },
        bodyNodes,
        field && h('div', { class: 'mt-3' },
          h('label', { class: 'form-label', for: fieldId, text: input ? input.label : `Type ${typed} to confirm` }),
          field,
          input?.hint && h('div', { class: 'form-text', text: input.hint }))),
      h('div', { class: 'modal-footer' },
        cancelLabel && h('button', { type: 'button', class: 'btn btn-outline-secondary', 'data-bs-dismiss': 'modal', text: cancelLabel }),
        confirmBtn));
    const modalEl = h('div', { class: 'modal fade tn-modal', tabindex: '-1', 'aria-hidden': 'true' },
      h('div', { class: 'modal-dialog modal-dialog-centered' }, form));

    if (typed) {
      field.addEventListener('input', () => { confirmBtn.disabled = field.value.trim() !== typed; });
    }
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (typed && field.value.trim() !== typed) return;
      result = input ? field.value : true;
      settled = true;
      modal.hide();
    });
    modalEl.addEventListener('shown.bs.modal', () => (field || confirmBtn).focus());
    modalEl.addEventListener('hidden.bs.modal', () => {
      modal.dispose();
      modalEl.remove();
      resolve(settled ? result : (input ? null : false));
    });

    document.body.append(modalEl);
    const modal = new Modal(modalEl);
    modal.show();
  });
}

// One-button message dialog for errors from an action.
export function alertDialog (title, message) {
  return confirmDialog({ title, body: message, confirmLabel: 'OK', cancelLabel: null });
}

// A modal holding an arbitrary form; returns { el, show, hide }.
export function formModal ({ title, body, submitLabel = 'Save', onSubmit }) {
  const Modal = window.bootstrap && window.bootstrap.Modal;
  const errorBox = h('div', { class: 'tn-modal-error' });
  const submitBtn = h('button', { type: 'submit', class: 'btn btn-primary', text: submitLabel });
  const form = h('form', { class: 'modal-content', novalidate: true },
    h('div', { class: 'modal-header' },
      h('h5', { class: 'modal-title', text: title }),
      h('button', { type: 'button', class: 'btn-close', 'data-bs-dismiss': 'modal', 'aria-label': 'Close' })),
    h('div', { class: 'modal-body' }, body, errorBox),
    h('div', { class: 'modal-footer' },
      h('button', { type: 'button', class: 'btn btn-outline-secondary', 'data-bs-dismiss': 'modal', text: 'Cancel' }),
      submitBtn));
  const modalEl = h('div', { class: 'modal fade tn-modal', tabindex: '-1', 'aria-hidden': 'true' },
    h('div', { class: 'modal-dialog modal-dialog-centered modal-dialog-scrollable' }, form));
  document.body.append(modalEl);
  const modal = Modal ? new Modal(modalEl) : null;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    flash(errorBox, null);
    setBusy(submitBtn, true);
    try {
      const done = await onSubmit();
      if (done !== false) hide();
    } catch (err) {
      flash(errorBox, 'danger', err.message);
    } finally {
      setBusy(submitBtn, false);
    }
  });
  modalEl.addEventListener('hidden.bs.modal', () => {
    modal?.dispose();
    modalEl.remove();
  });

  function show () {
    if (modal) modal.show();
    else modalEl.classList.add('show', 'd-block');
  }
  function hide () {
    if (modal) modal.hide();
    else modalEl.remove();
  }
  return { el: modalEl, show, hide, errorBox };
}
