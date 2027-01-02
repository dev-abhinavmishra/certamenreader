import { renderLoadError, renderLoading } from '../../utilities/motion.js';
import { fetchStats, onFilters } from './filters.js';
import { createChart } from './line-chart.js';

// What the two progress pages share.

const LOW_DATA = 5;

/**
 * @param {object} page
 * @param {string} page.endpoint - under /auth/user-stats/
 * @param {Array<{ id: string, counts?: boolean, max?: number, format?: Function,
 *   series: Array<{ label: string, value: (day: object) => number }> }>} page.charts
 *   `counts` charts can be shown as a running total.
 */
export function initProgress ({ endpoint, charts }) {
  const status = document.getElementById('stats-status');
  const results = document.getElementById('stats-results');
  const running = document.getElementById('running-total');
  const drawn = new Map();
  let days = null;
  let latest = 0;

  function draw () {
    // Averages from a handful of questions swing wildly, so quiet days are
    // left out of them. The volume chart shows every day.
    const steady = days.filter(day => day.count >= LOW_DATA);
    results.hidden = days.length === 0;
    status.innerHTML = days.length === 0 ? '<div class="c-card c-empty">Nothing recorded for these filters yet.</div>' : '';
    if (days.length === 0) return;

    for (const config of charts) {
      const rows = config.counts ? days : steady;
      const plot = document.getElementById(config.id).parentElement;
      plot.classList.toggle('is-empty', rows.length === 0);
      if (!drawn.has(config.id)) drawn.set(config.id, createChart(config));
      const chart = drawn.get(config.id);
      chart.data.labels = rows.map(day => day._id);
      config.series.forEach(({ value }, i) => {
        let sum = 0;
        chart.data.datasets[i].data = rows.map(day => (config.counts && running.checked ? (sum += value(day)) : value(day)));
      });
      chart.update();
    }
  }

  async function load (filters) {
    const request = ++latest;
    if (!days) renderLoading(status, 'charts', 2);
    results.classList.toggle('is-refreshing', !!days);
    try {
      const { stats } = await fetchStats(endpoint, filters);
      if (request !== latest) return;
      days = stats;
      draw();
    } catch (error) {
      if (request !== latest) return;
      days = null;
      results.hidden = true;
      renderLoadError(status, { title: 'Could not load your progress', message: error.message, onRetry: () => load(filters) });
    } finally {
      if (request === latest) results.classList.remove('is-refreshing');
    }
  }

  running.addEventListener('change', () => { if (days) draw(); });
  onFilters(load);
}

export const asPercent = value => `${Math.round(value)}%`;
