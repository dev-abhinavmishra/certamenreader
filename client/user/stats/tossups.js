import { attachDropdownChecklist, getDropdownValues } from '../../utilities/dropdown-checklist.js';
import { clearLoadingTimer, renderLoadError, renderLoading } from '../../utilities/motion.js';
import { formatAnswerline } from '../../utilities/strings.js';
import { roundLabel, roundPageUrl } from '../../utilities/rounds.js';

const statusEl = document.getElementById('stats-status');
const tabContentEl = document.getElementById('myTabContent');

function fetchTossupStats (params = {}) {
  const { difficulties = '', setName = '', includeMultiplayer = true, includeSingleplayer = true, startDate = '', endDate = '' } = params;
  if (tabContentEl) tabContentEl.classList.add('d-none');
  if (statusEl) {
    statusEl.classList.remove('d-none');
    renderLoading(statusEl, 'table', 5, { slowText: 'Still calculating tossup stats…' });
  }

  fetch('/auth/user-stats/tossup?' + new URLSearchParams({ difficulties, setName, includeMultiplayer, includeSingleplayer, startDate, endDate }))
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

      const bestBuzz = data['best-buzz'];
      if (bestBuzz && bestBuzz.tossup) {
        const tossup = bestBuzz.tossup;
        const buzzPoint = Math.floor((1 - bestBuzz.celerity) * tossup.question.length);
        tossup.question = `${tossup.question.slice(0, buzzPoint)} <span class="text-highlight">(#)</span> ${tossup.question.slice(buzzPoint)}`;
        document.getElementById('best-buzz').innerHTML = `
          <p>Celerity: <strong>${bestBuzz.celerity}</strong></p>
          <div class="card mb-2">
            <div class="card-header">
              <b>${tossup.set.name} | ${tossup.category} | ${tossup.subcategory} ${tossup.alternate_subcategory ? ' (' + tossup.alternate_subcategory + ')' : ''} | ${tossup.difficulty}</b>
              <b class="float-end"><a href="${roundPageUrl(tossup.set.name, tossup.packet.number)}" title="Read the whole round">${roundLabel(tossup.packet)}</a> | Question ${tossup.number}</b>
            </div>
            <div class="card-container" id="question-${tossup._id}">
              <div class="card-body">
                <span>${tossup.question}</span>&nbsp;
                <hr>
                <div><b>ANSWER:</b> ${formatAnswerline(tossup.answer)}</div>
              </div>
              <div class="card-footer">
                <small class="text-muted">&nbsp;</small>
                <small class="text-muted float-end">
                  <a href="#" id="report-question-${tossup._id}" data-bs-toggle="modal" data-bs-target="#report-question-modal">
                    Report Question
                  </a>
                </small>
              </div>
            </div>
          </div>
        `;
      } else {
        document.getElementById('best-buzz').innerHTML = '<div class="c-empty">No correct buzzes recorded for this filter yet.</div>';
      }

      for (const type of ['category', 'subcategory', 'alternate-subcategory']) {
        if (!data[`${type}-stats`]) continue;

        let innerHTML = '';
        const totalStats = {};
        data[`${type}-stats`].forEach(stat => {
          const averageCelerity = stat.numCorrect > 0 ? (stat.totalCorrectCelerity / stat.numCorrect) : 0;
          innerHTML += `
            <tr>
              <th scope="row">${stat._id}</th>
              <td>${stat.count}</td>
              <td>${stat['10s']}</td>
              <td>${averageCelerity.toFixed(3)}</td>
              <td>${stat.totalPoints}</td>
              <td>${stat.pptu.toFixed(2)}</td>
            </tr>
          `;

          Object.keys(stat).forEach(key => {
            if (['_id', 'pptu'].includes(key)) return;
            if (totalStats[key]) totalStats[key] += stat[key];
            else totalStats[key] = stat[key];
          });
        });

        document.getElementById(`${type}-stats-body`).innerHTML = innerHTML ||
          '<tr><td colspan="6" class="text-center text-muted py-4">No tossup stats match these filters yet.</td></tr>';

        totalStats.pptu = totalStats.count > 0 ? totalStats.totalPoints / totalStats.count : 0;
        totalStats.averageCelerity = totalStats.numCorrect > 0 ? (totalStats.totalCorrectCelerity / totalStats.numCorrect) : 0;
        document.getElementById(`${type}-stats-foot`).innerHTML = `
          <tr>
            <th scope="col">Total</th>
            <th scope="col">${totalStats.count ?? 0}</th>
            <th scope="col">${totalStats['10s'] ?? 0}</th>
            <th scope="col">${totalStats.averageCelerity.toFixed(3)}</th>
            <th scope="col">${totalStats.totalPoints ?? 0}</th>
            <th scope="col">${totalStats.pptu.toFixed(2)}</th>
          </tr>
        `;
      }
    })
    .catch(error => {
      console.error('Error:', error);
      if (statusEl) {
        statusEl.classList.remove('d-none');
        renderLoadError(statusEl, {
          title: 'Could not load tossup stats',
          message: error.message === 'Unauthenticated'
            ? 'Please sign in to view your statistics.'
            : 'Check your connection and try again.',
          onRetry: () => fetchTossupStats(params)
        });
      }
    });
}

function onSubmit (event) {
  event.preventDefault();
  const setName = document.getElementById('set-name').value;
  const difficulties = getDropdownValues('difficulties');
  const includeMultiplayer = document.getElementById('include-multiplayer').checked;
  const includeSingleplayer = document.getElementById('include-singleplayer').checked;
  const startDate = document.getElementById('start-date').value;
  const endDate = document.getElementById('end-date').value;
  fetchTossupStats({ difficulties, setName, includeMultiplayer, includeSingleplayer, startDate, endDate });
}

document.getElementById('form').addEventListener('submit', onSubmit);

attachDropdownChecklist();
fetchTossupStats();
