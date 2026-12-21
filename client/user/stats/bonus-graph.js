import { attachDropdownChecklist, getDropdownValues } from '../../utilities/dropdown-checklist.js';
import { clearLoadingTimer, renderLoadError, renderLoading } from '../../utilities/motion.js';

const statusEl = document.getElementById('graph-status');
const chartsEl = document.getElementById('graph-charts');

function showBonusGraphStats (params = {}) {
  const { cumulative = false, difficulties = '', filterLowData = true, setName = '', includeMultiplayer = true, includeSingleplayer = true, startDate = '', endDate = '' } = params;
  if (chartsEl) chartsEl.classList.add('d-none');
  if (statusEl) {
    statusEl.classList.remove('d-none');
    renderLoading(statusEl, 'cards', 3, { slowText: 'Still loading graph data…' });
  }

  fetch('/auth/user-stats/bonus-graph?' + new URLSearchParams({ difficulties, setName, includeMultiplayer, includeSingleplayer, startDate, endDate }))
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

      let { stats = [] } = data;
      if (filterLowData) {
        stats = stats.filter(stat => stat.count >= 5);
      }

      if (stats.length === 0) {
        if (statusEl) {
          statusEl.classList.remove('d-none');
          statusEl.innerHTML = '<div class="c-empty">Not enough bonus data points match these filters yet. Try unchecking the 5-question minimum or widening the date range.</div>';
        }
        return;
      }

      if (chartsEl) chartsEl.classList.remove('d-none');

      if (cumulative) {
        questionCountChart.data = {
          labels: stats.map(stat => stat._id),
          datasets: [
            { data: accumulate(stats.map(stat => stat.count)), label: 'Bonuses', borderColor: '#3e95cd', fill: false },
            { data: accumulate(stats.map(stat => stat.parts)), label: 'Parts heard', borderColor: '#8e5ea2', fill: false },
            { data: accumulate(stats.map(stat => stat.partsCorrect)), label: 'Parts correct', borderColor: '#3cba9f', fill: false }
          ]
        };
      } else {
        questionCountChart.data = {
          labels: stats.map(stat => stat._id),
          datasets: [
            { data: stats.map(stat => stat.count), label: 'Bonuses', borderColor: '#3e95cd', fill: false },
            { data: stats.map(stat => stat.parts), label: 'Parts heard', borderColor: '#8e5ea2', fill: false },
            { data: stats.map(stat => stat.partsCorrect), label: 'Parts correct', borderColor: '#3cba9f', fill: false }
          ]
        };
      }

      ppbChart.data = {
        labels: stats.map(stat => stat._id),
        datasets: [
          { data: stats.map(stat => stat.ppb), label: 'Points per Bonus', borderColor: '#3e95cd', fill: false }
        ]
      };

      resultPerBonus.data = {
        labels: stats.map(stat => stat._id),
        datasets: [
          { data: stats.map(stat => stat.parts > 0 ? 100 * stat.partsCorrect / stat.parts : 0), label: 'Parts correct %', borderColor: '#3cba9f', fill: false }
        ]
      };

      questionCountChart.update();
      ppbChart.update();
      resultPerBonus.update();
    })
    .catch(error => {
      console.error('Error:', error);
      if (statusEl) {
        statusEl.classList.remove('d-none');
        renderLoadError(statusEl, {
          title: 'Could not load bonus graph',
          message: error.message === 'Unauthenticated'
            ? 'Please sign in to view your progress graphs.'
            : 'Check your connection and try again.',
          onRetry: () => showBonusGraphStats(params)
        });
      }
    });
}

function accumulate (array) {
  for (let i = 1; i < array.length; i++) {
    array[i] += array[i - 1];
  }
  return array;
}

function onSubmit (event = null) {
  if (event) {
    event.preventDefault();
  }

  const setName = document.getElementById('set-name').value;
  const difficulties = getDropdownValues('difficulties');
  const includeMultiplayer = document.getElementById('include-multiplayer').checked;
  const includeSingleplayer = document.getElementById('include-singleplayer').checked;
  const startDate = document.getElementById('start-date').value;
  const endDate = document.getElementById('end-date').value;
  const cumulative = document.getElementById('cumulative').checked;
  const filter = document.getElementById('filter').checked;
  showBonusGraphStats({ cumulative, difficulties, filterLowData: filter, setName, includeMultiplayer, includeSingleplayer, startDate, endDate });
}

document.getElementById('cumulative').addEventListener('change', onSubmit);
document.getElementById('filter').addEventListener('change', onSubmit);
document.getElementById('form').addEventListener('submit', onSubmit);

// eslint-disable-next-line no-undef
const questionCountChart = new Chart('question-count', {
  type: 'line',
  data: { },
  options: {
    scales: {
      x: {
        type: 'time',
        time: { unit: 'month' }
      }
    }
  }
});

// eslint-disable-next-line no-undef
const ppbChart = new Chart('ppb', {
  type: 'line',
  data: { },
  options: {
    scales: {
      x: {
        type: 'time',
        time: { unit: 'month' }
      },
      y: {
        min: 0,
        suggestedMax: 10
      }
    }
  }
});

// eslint-disable-next-line no-undef
const resultPerBonus = new Chart('result-per-bonus', {
  type: 'line',
  data: { },
  options: {
    scales: {
      x: {
        type: 'time',
        time: { unit: 'month' }
      },
      y: {
        min: 0,
        max: 100
      }
    }
  }
});

attachDropdownChecklist();
showBonusGraphStats();
