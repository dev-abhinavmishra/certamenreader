/* global Chart */

import { renderLoadError, renderLoading } from '../../utilities/motion.js';
import { fetchStats, onFilters } from './filters.js';

// What the two progress pages share: line charts by day, in the site's colors.
// Series colors come from --chart-1 and --chart-2 (scss/_stats-admin.scss),
// which are checked for color-blind separation in both themes.

const LOW_DATA = 5;

const token = name => window.getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** A vertical line under the pointer, so any day can be read off. */
const crosshair = {
  id: 'crosshair',
  afterDraw (chart) {
    const x = chart.tooltip?.getActiveElements()?.[0]?.element.x;
    if (x === undefined) return;
    const { ctx, chartArea } = chart;
    ctx.save();
    ctx.strokeStyle = token('--ink-muted');
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, chartArea.top);
    ctx.lineTo(x, chartArea.bottom);
    ctx.stroke();
    ctx.restore();
  }
};

function createChart ({ id, series, max, format = value => value.toLocaleString() }) {
  const ink = token('--ink');
  const muted = token('--ink-muted');
  const grid = token('--border-soft');
  const font = { family: token('--font-sans') || 'sans-serif', size: 12 };
  return new Chart(id, {
    type: 'line',
    plugins: [crosshair],
    data: {
      labels: [],
      datasets: series.map(({ label }, i) => ({
        label,
        data: [],
        borderColor: token(`--chart-${i + 1}`),
        backgroundColor: token(`--chart-${i + 1}`),
        borderWidth: 2,
        borderCapStyle: 'round',
        borderJoinStyle: 'round',
        pointRadius: context => (context.dataset.data.length === 1 ? 4 : 0),
        pointHoverRadius: 4,
        pointHoverBorderWidth: 2,
        pointHoverBorderColor: token('--bg-card')
      }))
    },
    options: {
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: {
          display: series.length > 1,
          align: 'start',
          labels: { color: muted, font, boxWidth: 14, boxHeight: 2, padding: 14 }
        },
        tooltip: {
          backgroundColor: token('--bg-sunken'),
          borderColor: token('--border'),
          borderWidth: 1,
          titleColor: muted,
          bodyColor: ink,
          titleFont: { ...font, weight: 'normal' },
          bodyFont: font,
          padding: 10,
          boxWidth: 12,
          boxHeight: 2,
          callbacks: { label: item => ` ${format(item.parsed.y)}  ${item.dataset.label}` }
        }
      },
      scales: {
        x: {
          type: 'time',
          time: { tooltipFormat: 'MMM d, yyyy', minUnit: 'day' },
          grid: { display: false },
          border: { color: grid },
          ticks: { color: muted, font, maxTicksLimit: 6, maxRotation: 0 }
        },
        y: {
          beginAtZero: true,
          suggestedMax: max,
          grid: { color: grid },
          border: { display: false },
          ticks: { color: muted, font, maxTicksLimit: 5, callback: value => format(value) }
        }
      }
    }
  });
}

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
