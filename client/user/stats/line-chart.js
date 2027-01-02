/* global Chart */

// Line charts by day, in the site's colors. Series colors come from --chart-1
// and --chart-2 (scss/_stats-admin.scss), which are checked for color-blind
// separation in both themes.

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

/**
 * @param {object} config
 * @param {string} config.id - of the canvas
 * @param {Array<{ label: string, reference?: boolean }>} config.series
 *   A `reference` series is a dashed level to compare with, left out of the tooltip.
 * @param {number[]} [config.rank] - the ranks to be drawn. 1 is best, so it sits at the top.
 */
export function createChart ({ id, series, max, rank, format = value => value.toLocaleString() }) {
  const ink = token('--ink');
  const muted = token('--ink-muted');
  const grid = token('--border-soft');
  const font = { family: token('--font-sans') || 'sans-serif', size: 12 };
  return new Chart(id, {
    type: 'line',
    plugins: [crosshair],
    data: {
      labels: [],
      datasets: series.map(({ label, reference }, i) => ({
        label,
        data: [],
        reference,
        borderColor: reference ? muted : token(`--chart-${i + 1}`),
        backgroundColor: reference ? muted : token(`--chart-${i + 1}`),
        borderWidth: reference ? 1 : 2,
        borderDash: reference ? [5, 4] : [],
        borderCapStyle: 'round',
        borderJoinStyle: 'round',
        pointRadius: context => (!reference && context.dataset.data.length === 1 ? 4 : 0),
        pointHoverRadius: reference ? 0 : 4,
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
          filter: item => !item.dataset.reference,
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
          beginAtZero: !rank,
          reverse: Boolean(rank),
          ...(rank && { min: Math.max(1, Math.min(...rank) - 2), max: Math.max(...rank) + 2 }),
          suggestedMax: max,
          grid: { color: grid },
          border: { display: false },
          ticks: { color: muted, font, maxTicksLimit: 5, precision: 0, callback: value => format(value) }
        }
      }
    }
  });
}
