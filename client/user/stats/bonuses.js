import { attachDropdownChecklist, getDropdownValues } from '../../utilities/dropdown-checklist.js';
import { clearLoadingTimer, renderLoadError, renderLoading } from '../../utilities/motion.js';

const statusEl = document.getElementById('stats-status');
const tabContentEl = document.getElementById('myTabContent');

// Each bonus part is worth 5, so the share of parts answered is the
// certamen counterpart to quizbowl's 30/20/10/0 breakdown.
function partPercent ({ parts = 0, partsCorrect = 0 }) {
  return parts > 0 ? (100 * partsCorrect / parts).toFixed(1) : '0.0';
}

function fetchBonusStats (params = {}) {
  const { difficulties = '', setName = '', includeMultiplayer = true, includeSingleplayer = true, startDate = '', endDate = '' } = params;
  if (tabContentEl) tabContentEl.classList.add('d-none');
  if (statusEl) {
    statusEl.classList.remove('d-none');
    renderLoading(statusEl, 'table', 5, { slowText: 'Still calculating bonus stats…' });
  }

  fetch('/auth/user-stats/bonus?' + new URLSearchParams({ difficulties, setName, includeMultiplayer, includeSingleplayer, startDate, endDate }))
    .then(response => {
      if (response.status === 401) throw new Error('Unauthenticated');
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json();
    })
    .then(data => {
      if (statusEl) {
        clearLoadingTimer(statusEl);
        statusEl.replaceChildren();
        statusEl.classList.add('d-none');
      }
      if (tabContentEl) tabContentEl.classList.remove('d-none');

      for (const type of ['category', 'subcategory', 'alternate-subcategory']) {
        if (!data[`${type}-stats`]) continue;

        let innerHTML = '';
        const totalStats = {};
        data[`${type}-stats`].forEach(stat => {
          innerHTML += `
            <tr>
              <th scope="row">${stat._id}</th>
              <td>${stat.count}</td>
              <td>${stat.parts}</td>
              <td>${stat.partsCorrect}</td>
              <td>${partPercent(stat)}</td>
              <td>${stat.totalPoints}</td>
              <td>${stat.ppb.toFixed(2)}</td>
            </tr>
          `;

          Object.keys(stat).forEach(key => {
            if (['_id', 'ppb'].includes(key)) return;
            if (totalStats[key]) totalStats[key] += stat[key];
            else totalStats[key] = stat[key];
          });
        });

        document.getElementById(`${type}-stats-body`).innerHTML = innerHTML ||
          '<tr><td colspan="7" class="text-center text-muted py-4">No bonus stats match these filters yet.</td></tr>';

        totalStats.ppb = totalStats.count > 0 ? totalStats.totalPoints / totalStats.count : 0;
        document.getElementById(`${type}-stats-foot`).innerHTML = `
          <tr>
            <th scope="col">Total</th>
            <th scope="col">${totalStats.count ?? 0}</th>
            <th scope="col">${totalStats.parts ?? 0}</th>
            <th scope="col">${totalStats.partsCorrect ?? 0}</th>
            <th scope="col">${partPercent(totalStats)}</th>
            <th scope="col">${totalStats.totalPoints ?? 0}</th>
            <th scope="col">${totalStats.ppb.toFixed(2)}</th>
          </tr>
        `;
      }
    })
    .catch(error => {
      console.error('Error:', error);
      if (statusEl) {
        statusEl.classList.remove('d-none');
        renderLoadError(statusEl, {
          title: 'Could not load bonus stats',
          message: error.message === 'Unauthenticated'
            ? 'Please sign in to view your statistics.'
            : 'Check your connection and try again.',
          onRetry: () => fetchBonusStats(params)
        });
      }
    });
}

function onSubmit (event) {
  event.preventDefault();
  const setName = document.getElementById('set-name').value;
  const difficulties = getDropdownValues('difficulties');
  const startDate = document.getElementById('start-date').value;
  const endDate = document.getElementById('end-date').value;
  fetchBonusStats({ difficulties, setName, startDate, endDate });
}

document.getElementById('form').addEventListener('submit', onSubmit);

attachDropdownChecklist();
fetchBonusStats();
