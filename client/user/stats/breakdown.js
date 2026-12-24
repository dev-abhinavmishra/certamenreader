import { initSegmented, renderLoadError, renderLoading } from '../../utilities/motion.js';
import { escapeHTML } from '../../utilities/strings.js';
import { fetchStats, onFilters } from './filters.js';

// What the tossup and bonus stats pages share: summary tiles over one sortable
// table, grouped by category or subcategory.

const GROUPS = ['category', 'subcategory', 'alternate-subcategory'];

export const percent = (part, whole) => (whole > 0 ? 100 * part / whole : 0);

export const percentCell = value => `${value.toFixed(0)}%<span class="stats-meter" aria-hidden="true"><span style="width:${value}%"></span></span>`;

function total (rows) {
  const sums = {};
  for (const row of rows) {
    for (const [key, value] of Object.entries(row)) {
      if (typeof value === 'number') sums[key] = (sums[key] ?? 0) + value;
    }
  }
  return sums;
}

const tile = ({ label, value, sub = '' }) => `<div class="dash-tile">
    <div class="dash-tile-lbl">${label}</div>
    <div class="dash-tile-val">${value}</div>
    <div class="dash-tile-sub">${sub}</div>
  </div>`;

/**
 * @param {object} page
 * @param {string} page.endpoint - under /auth/user-stats/
 * @param {(totals: object) => Array<{ label: string, value: string, sub?: string }>} page.tiles
 * @param {Array<{ label: string, cell: (row: object) => string }>} page.columns
 * @param {(data: object) => void} [page.onData]
 */
export function initBreakdown ({ endpoint, tiles, columns, onData }) {
  const status = document.getElementById('stats-status');
  const results = document.getElementById('stats-results');
  const table = document.getElementById('stats-table');
  const picker = document.getElementById('stats-group');
  let data = null;
  let group = 'category';
  let latest = 0;

  function drawTable () {
    const rows = data[`${group}-stats`] ?? [];
    const cells = row => columns.map(column => column.cell(row));
    table.innerHTML = `<thead><tr>
        <th scope="col" data-sort="text" tabindex="0">${group === 'category' ? 'Category' : 'Subcategory'}</th>
        ${columns.map(column => `<th scope="col" data-sort="number" tabindex="0">${column.label}</th>`).join('')}
      </tr></thead>
      <tbody>${rows.map(row => `<tr><th scope="row">${escapeHTML(String(row._id))}</th>${cells(row).map(cell => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody>
      <tfoot><tr><th scope="row">Total</th>${cells(total(rows)).map(cell => `<th>${cell}</th>`).join('')}</tr></tfoot>`;
  }

  const groups = initSegmented(picker, value => {
    group = value;
    if (data) drawTable();
  });

  async function load (filters) {
    const request = ++latest;
    // Only the first load shows a skeleton. After that the old numbers stay
    // up until the new ones arrive, so changing a filter doesn't flash.
    if (!data) renderLoading(status, 'breakdown', 5);
    results.classList.toggle('is-refreshing', !!data);
    try {
      const fresh = await fetchStats(endpoint, filters);
      if (request !== latest) return;
      data = fresh;
      const rows = data['category-stats'] ?? [];
      results.hidden = rows.length === 0;
      status.innerHTML = rows.length === 0 ? '<div class="c-card c-empty">Nothing recorded for these filters yet.</div>' : '';
      if (rows.length > 0) {
        document.getElementById('stats-tiles').innerHTML = tiles(total(rows)).map(tile).join('');
        // Some players have no subcategories recorded at all.
        for (const button of picker.querySelectorAll('[data-value]')) {
          button.hidden = !data[`${button.dataset.value}-stats`]?.length;
        }
        if (!data[`${group}-stats`]?.length) {
          group = GROUPS[0];
          groups.setValue(group, { silent: true });
        }
        drawTable();
        groups.sync(true);
      }
      onData?.(data);
    } catch (error) {
      if (request !== latest) return;
      data = null;
      results.hidden = true;
      renderLoadError(status, { title: 'Could not load your stats', message: error.message, onRetry: () => load(filters) });
    } finally {
      if (request === latest) results.classList.remove('is-refreshing');
    }
  }

  onFilters(load);
}
