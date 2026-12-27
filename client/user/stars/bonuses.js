import star from '../../auth/star.js';
import { getBonusPartLabel } from '../../utilities/index.js';
import { clearLoadingTimer, renderLoadError, renderLoading, showToast } from '../../utilities/motion.js';
import { formatAnswerReveal } from '../../utilities/strings.js';
import { roundLabel } from '../../utilities/rounds.js';

const STAR_FILLED = `
  <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="currentColor" class="bi bi-star-fill" viewBox="0 0 16 16" aria-hidden="true">
    <path d="M3.612 15.443c-.386.198-.824-.149-.746-.592l.83-4.73L.173 6.765c-.329-.314-.158-.888.283-.95l4.898-.696L7.538.792c.197-.39.73-.39.927 0l2.184 4.327 4.898.696c.441.062.612.636.282.95l-3.522 3.356.83 4.73c.078.443-.36.79-.746.592L8 13.187l-4.389 2.256z"/>
  </svg>`;

const STAR_EMPTY = `
  <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="currentColor" class="bi bi-star" viewBox="0 0 16 16" aria-hidden="true">
    <path d="M2.866 14.85c-.078.444.36.791.746.593l4.39-2.256 4.389 2.256c.386.198.824-.149.746-.592l-.83-4.73 3.522-3.356c.33-.314.16-.888-.282-.95l-4.898-.696L8.465.792a.513.513 0 0 0-.927 0L5.354 5.12l-4.898.696c-.441.062-.612.636-.283.95l3.523 3.356-.83 4.73zm4.905-2.767-3.686 1.894.694-3.957a.565.565 0 0 0-.163-.505L1.71 6.745l4.052-.576a.525.525 0 0 0 .393-.288L8 2.223l1.847 3.658a.525.525 0 0 0 .393.288l4.052.575-2.906 2.77a.565.565 0 0 0-.163.506l.694 3.957-3.686-1.894a.503.503 0 0 0-.461 0z"/>
  </svg>`;

const bonusList = document.getElementById('bonus-list');

async function loadStarredBonuses () {
  renderLoading(bonusList, 'cards', 4, { slowText: 'Still loading your starred bonuses…' });
  try {
    const bonuses = await star.getStarredBonuses();
    clearLoadingTimer(bonusList);

    if (!Array.isArray(bonuses) || bonuses.length === 0) {
      bonusList.innerHTML = `
        <div class="c-empty">
          <div>
            <p class="mb-2">You haven't starred any bonuses yet.</p>
            <p class="mb-3" style="font-size:0.85rem">Press <kbd>T</kbd> while practicing bonuses to save them for later.</p>
            <a class="btn btn-sm btn-primary" href="/singleplayer/bonuses">Practice bonuses</a>
          </div>
        </div>`;
      return;
    }

    bonusList.innerHTML = bonuses.map(bonus => {
      let cardBody = '';
      for (let i = 0; i < bonus.parts.length; i++) {
        cardBody += `
          <div class="hist-bonus-part">
            <div class="hist-section">
              <span class="hist-label">Bonus part ${i + 1} ${getBonusPartLabel(bonus, i)}</span>
              <div class="hist-question-text">${bonus.parts[i]}</div>
            </div>
            <div class="hist-section hist-section--correct">
              <span class="hist-label">Correct answer</span>
              <div class="hist-answer-text">${formatAnswerReveal(bonus.answers[i], bonus.acceptedAnswers?.[i])}</div>
            </div>
          </div>
        `;
      }

      return `
        <div class="card my-2 hist-card hist-card--bonus">
          <div class="card-header d-flex justify-content-between align-items-center gap-2">
            <b class="clickable hist-card__head" data-bs-toggle="collapse" data-bs-target="#question-${bonus._id}" aria-expanded="true">
              <span class="hist-kind hist-kind--bonus">Bonus</span>
              <span class="hist-preview">${bonus.set.name} | ${bonus.category} | ${bonus.subcategory} ${bonus.alternate_subcategory ? ' (' + bonus.alternate_subcategory + ')' : ''} | ${bonus.difficulty}</span>
            </b>
            <button type="button" class="btn btn-link p-1 clickable selected star-toggle-btn" id="star-bonus-${bonus._id}" aria-label="Unstar bonus">
              ${STAR_FILLED}
            </button>
          </div>
          <div class="card-container collapse show" id="question-${bonus._id}">
            <div class="card-body hist-card__body">
              ${bonus.leadin ? `<div class="hist-section"><span class="hist-label">Lead-in</span><div class="hist-question-text">${bonus.leadin}</div></div>` : ''}
              ${cardBody}
            </div>
            <div class="card-footer">
              <small class="text-muted">&nbsp;</small>
              <small class="text-muted float-end">
                ${roundLabel(bonus.packet)} / Question ${bonus.number}
              </small>
            </div>
          </div>
        </div>
      `;
    }).join('');

    for (const bonus of bonuses) {
      document.getElementById(`star-bonus-${bonus._id}`).addEventListener('click', async function () {
        if (this.classList.contains('selected')) {
          this.innerHTML = STAR_EMPTY;
          this.setAttribute('aria-label', 'Star bonus');
          star.unstarBonus(bonus._id);
          this.classList.toggle('selected');
          showToast('Removed from starred bonuses.', { type: 'info', duration: 2200 });
        } else if (await star.starBonus(bonus._id)) {
          this.innerHTML = STAR_FILLED;
          this.setAttribute('aria-label', 'Unstar bonus');
          this.classList.toggle('selected');
          showToast('Saved to starred bonuses.', { type: 'success', duration: 2200 });
        }
      });
    }
  } catch (_err) {
    renderLoadError(bonusList, {
      title: 'Could not load starred bonuses',
      message: 'Check your connection and try again.',
      onRetry: loadStarredBonuses
    });
  }
}

loadStarredBonuses();
