import { escapeHTML } from '../utilities/strings.js';

export const esc = value => escapeHTML(String(value ?? ''));
export const count = (n, noun, plural = noun + 's') => `${n.toLocaleString()} ${n === 1 ? noun : plural}`;

export function shortDate (raw) {
  const date = new Date(raw ?? NaN);
  return Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

/** Fetches JSON (or nothing), throwing the server's error message on failure. */
export async function request (url, { method = 'GET', body } = {}) {
  const response = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await response.text();
  let data = {};
  try { data = JSON.parse(text); } catch { /* "OK" and other plain replies */ }
  if (!response.ok) throw new Error(data.error || 'That didn\'t work. Try again.');
  return data;
}

/**
 * Renders a long list a page at a time, with a "Show more" button.
 * @param {HTMLElement} container
 * @param {Array} items
 * @param {{ row: (item: any) => string, empty: string, pageSize?: number }} options
 */
export function renderList (container, items, { row, empty, pageSize = 30 }) {
  if (items.length === 0) {
    container.innerHTML = `<div class="c-empty">${esc(empty)}</div>`;
    return;
  }
  let shown = 0;
  container.innerHTML = '';
  const more = document.createElement('button');
  more.type = 'button';
  more.className = 'admin-more';
  const showNext = () => {
    more.remove();
    container.insertAdjacentHTML('beforeend', items.slice(shown, shown + pageSize).map(row).join(''));
    shown = Math.min(shown + pageSize, items.length);
    if (shown < items.length) {
      more.textContent = `Show more (${(items.length - shown).toLocaleString()} left)`;
      container.append(more);
    }
  };
  more.addEventListener('click', showNext);
  showNext();
}

/**
 * Asks before doing something. A native dialog, so it also works on top of an
 * open Bootstrap modal.
 * @returns {Promise<boolean>}
 */
export function confirmDialog ({ title, body, action, danger = false }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'admin-confirm';
  dialog.innerHTML = `
    <form method="dialog">
      <h2>${esc(title)}</h2>
      <p>${esc(body)}</p>
      <div class="admin-confirm__actions">
        <button class="btn btn-outline-secondary" value="no">Cancel</button>
        <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" value="yes">${esc(action)}</button>
      </div>
    </form>`;
  // Inside the open modal, so Bootstrap's focus trap leaves it alone.
  (document.querySelector('.modal.show') ?? document.body).append(dialog);
  dialog.addEventListener('keydown', event => event.stopPropagation());
  dialog.showModal();
  return new Promise(resolve => {
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(dialog.returnValue === 'yes');
    });
  });
}
