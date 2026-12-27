import star from '../../auth/star.js';
import api from '../../api/index.js';
import { getBonusPartLabel } from '../../utilities/index.js';
import { listenButtonHTML, toggleTossupListen } from '../../utilities/listen.js';
import { clearLoadingTimer, renderLoadError, renderLoading, setReveal, showToast, skeletonMarkup } from '../../utilities/motion.js';
import { formatAnswerline } from '../../utilities/strings.js';
import { roundLabel, roundPageUrl } from '../../utilities/rounds.js';

const STAR_FILLED = `
  <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="currentColor" class="bi bi-star-fill" viewBox="0 0 16 16" aria-hidden="true">
    <path d="M3.612 15.443c-.386.198-.824-.149-.746-.592l.83-4.73L.173 6.765c-.329-.314-.158-.888.283-.95l4.898-.696L7.538.792c.197-.39.73-.39.927 0l2.184 4.327 4.898.696c.441.062.612.636.282.95l-3.522 3.356.83 4.73c.078.443-.36.79-.746.592L8 13.187l-4.389 2.256z"/>
  </svg>`;

const STAR_EMPTY = `
  <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="currentColor" class="bi bi-star" viewBox="0 0 16 16" aria-hidden="true">
    <path d="M2.866 14.85c-.078.444.36.791.746.593l4.39-2.256 4.389 2.256c.386.198.824-.149.746-.592l-.83-4.73 3.522-3.356c.33-.314.16-.888-.282-.95l-4.898-.696L8.465.792a.513.513 0 0 0-.927 0L5.354 5.12l-4.898.696c-.441.062-.612.636-.283.95l3.523 3.356-.83 4.73zm4.905-2.767-3.686 1.894.694-3.957a.565.565 0 0 0-.163-.505L1.71 6.745l4.052-.576a.525.525 0 0 0 .393-.288L8 2.223l1.847 3.658a.525.525 0 0 0 .393.288l4.052.575-2.906 2.77a.565.565 0 0 0-.163.506l.694 3.957-3.686-1.894a.503.503 0 0 0-.461 0z"/>
  </svg>`;

const tossupList = document.getElementById('tossup-list');

function renderBonus (bonus) {
  if (!bonus || !bonus.parts || bonus.parts.length === 0) {
    return '<div class="text-muted">No bonus is linked to this tossup.</div>';
  }

  let cardBody = '';
  for (let i = 0; i < bonus.parts.length; i++) {
    cardBody += `
      <hr>
      <p>${getBonusPartLabel(bonus, i)} ${bonus.parts[i]}</p>
      <div><strong>ANSWER:</strong> ${formatAnswerline(bonus.answers[i])}</div>
    `;
  }

  return `
    <div class="card">
      <div class="card-body">
        ${bonus.leadin ? `<p>${bonus.leadin}</p>` : ''}
        ${cardBody}
      </div>
    </div>
  `;
}

async function loadStarredTossups () {
  renderLoading(tossupList, 'cards', 4, { slowText: 'Still loading your starred tossups…' });
  try {
    const tossups = await star.getStarredTossups();
    clearLoadingTimer(tossupList);

    if (!Array.isArray(tossups) || tossups.length === 0) {
      tossupList.innerHTML = `
        <div class="c-empty">
          <div>
            <p class="mb-2">You haven't starred any tossups yet.</p>
            <p class="mb-3" style="font-size:0.85rem">Press <kbd>T</kbd> while reading in Singleplayer or Multiplayer to save questions for review.</p>
            <a class="btn btn-sm btn-primary" href="/singleplayer/tossups">Start reading</a>
          </div>
        </div>`;
      return;
    }

    tossupList.innerHTML = tossups.map(tossup => `
      <div class="card mb-2">
        <div class="card-header d-flex justify-content-between align-items-center gap-2">
          <b class="clickable" data-bs-toggle="collapse" data-bs-target="#question-${tossup._id}" aria-expanded="true">
            ${tossup.set.name} | ${tossup.category} | ${tossup.subcategory} ${tossup.alternate_subcategory ? ' (' + tossup.alternate_subcategory + ')' : ''} | ${tossup.difficulty}
          </b>
          <div class="d-flex align-items-center gap-1">
            ${listenButtonHTML({ key: `star-tossup-${tossup._id}`, className: 'btn btn-sm btn-outline-secondary m-pressable' })}
            <button type="button" class="btn btn-link p-1 clickable selected star-toggle-btn" id="star-tossup-${tossup._id}" aria-label="Unstar tossup">
              ${STAR_FILLED}
            </button>
          </div>
        </div>
        <div class="card-container collapse show" id="question-${tossup._id}">
          <div class="card-body">
            <span>${tossup.question}</span>&nbsp;
            <hr>
            <div><b>ANSWER:</b> ${formatAnswerline(tossup.formatted_answer ?? tossup.answer)}</div>
            <div class="mt-3">
              <button type="button" class="btn btn-sm btn-outline-secondary m-pressable" id="show-boni-${tossup._id}" aria-expanded="false">Show boni</button>
              <div class="m-reveal mt-2" id="bonus-reveal-${tossup._id}" data-open="false" aria-hidden="true">
                <div class="m-reveal__inner">
                  <div class="pt-1" id="bonus-for-${tossup._id}"></div>
                </div>
              </div>
            </div>
          </div>
          <div class="card-footer">
            <small class="text-muted"><a href="${roundPageUrl(tossup.set.name, tossup.packet.number)}">Read the whole round →</a></small>
            <small class="text-muted float-end">
              ${roundLabel(tossup.packet)} / Question ${tossup.number}
            </small>
          </div>
        </div>
      </div>
    `).join('');

    for (const tossup of tossups) {
      const listenKey = `star-tossup-${tossup._id}`;
      tossupList.querySelector(`[data-listen-key="${listenKey}"]`)?.addEventListener('click', () => {
        toggleTossupListen(listenKey, {
          question: tossup.question_sanitized || tossup.question,
          answer: tossup.answer_sanitized || tossup.answer
        });
      });

      const starBtn = document.getElementById(`star-tossup-${tossup._id}`);
      starBtn.addEventListener('click', async function () {
        if (this.classList.contains('selected')) {
          this.innerHTML = STAR_EMPTY;
          this.setAttribute('aria-label', 'Star tossup');
          star.unstarTossup(tossup._id);
          this.classList.toggle('selected');
          showToast('Removed from starred tossups.', { type: 'info', duration: 2200 });
        } else if (await star.starTossup(tossup._id)) {
          this.innerHTML = STAR_FILLED;
          this.setAttribute('aria-label', 'Unstar tossup');
          this.classList.toggle('selected');
          showToast('Saved to starred tossups.', { type: 'success', duration: 2200 });
        }
      });

      const button = document.getElementById(`show-boni-${tossup._id}`);
      const reveal = document.getElementById(`bonus-reveal-${tossup._id}`);
      const container = document.getElementById(`bonus-for-${tossup._id}`);
      setReveal(reveal, false);
      let loaded = false;

      button.addEventListener('click', async function () {
        if (loaded) {
          const opening = reveal.dataset.open !== 'true';
          setReveal(reveal, opening);
          button.textContent = opening ? 'Hide boni' : 'Show boni';
          button.setAttribute('aria-expanded', opening ? 'true' : 'false');
          return;
        }

        button.disabled = true;
        container.innerHTML = skeletonMarkup('cards', 1);
        setReveal(reveal, true);
        button.setAttribute('aria-expanded', 'true');

        try {
          const bonus = await api.getBonusForTossup(
            tossup.set?.name,
            tossup.packet?.number,
            tossup.questionNumber ?? tossup.number
          );
          container.innerHTML = renderBonus(bonus);
          loaded = true;
          button.textContent = 'Hide boni';
        } catch (_error) {
          renderLoadError(container, {
            title: 'Could not load linked bonus',
            message: 'Try again in a moment.',
            onRetry: () => {
              loaded = false;
              button.click();
            }
          });
          button.textContent = 'Hide boni';
        } finally {
          button.disabled = false;
        }
      });
    }
  } catch (_err) {
    renderLoadError(tossupList, {
      title: 'Could not load starred tossups',
      message: 'Check your connection and try again.',
      onRetry: loadStarredTossups
    });
  }
}

loadStarredTossups();
