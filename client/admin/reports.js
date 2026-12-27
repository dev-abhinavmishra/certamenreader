import { renderLoadError, renderLoading, showToast } from '../utilities/motion.js';
import { roundLabel, roundPageUrl } from '../utilities/rounds.js';
import { sanitizeHTML } from '../utilities/strings.js';
import { esc, renderList, request } from './ui.js';

const REASONS = {
  'wrong-answer': 'Wrong answer',
  'answer-checking': 'Incorrect answer checking',
  'wrong-category': 'Wrong category',
  'wrong-difficulty': 'Wrong difficulty',
  'wrong-round': 'Wrong round',
  'text-error': 'Text error',
  'parsed-wrong': 'Parsed wrong',
  other: 'Other'
};
const reasonLabel = reason => REASONS[reason] ?? (reason || 'No reason given');

const list = document.getElementById('reports-list');
const search = document.getElementById('search-reports');
const reasonSelect = document.getElementById('reports-reason');
let reports = [];

function dateTime (raw) {
  const date = new Date(raw ?? NaN);
  return Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleString(undefined, {
      month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit'
    });
}

// Question text can come from user uploads, so it is sanitized before it goes
// into this admin page.
const parts = texts => texts.map((text, i) => `<b>${i + 1}.</b> ${sanitizeHTML(text)}`).join('<br>');

function questionHTML (r) {
  if (r.type === 'tossup' && r.question) return sanitizeHTML(r.question);
  if (r.type === 'bonus' && r.parts?.length) return parts(r.parts);
  return '<span class="admin-muted">This question has been deleted.</span>';
}

function answerHTML (r) {
  if (r.type === 'tossup' && r.answer) return sanitizeHTML(r.answer);
  if (r.type === 'bonus' && r.answers?.length) return parts(r.answers);
  return '';
}

function card (r) {
  const kind = r.kind === 'bonus' ? 'Bonus' : r.kind === 'tossup' ? 'Tossup' : '';
  const round = r.round || (r.packet?.number ? roundLabel(r.packet) : '');
  const where = [
    r.set?.name,
    round,
    r.number ? `${kind || (r.type === 'bonus' ? 'Bonus' : 'Tossup')} ${r.number}` : kind
  ].filter(Boolean).join(' · ');
  const answer = answerHTML(r);
  const created = dateTime(r.createdAt);
  return `<article class="c-card admin-report" data-report="${r.key}">
    <header class="admin-report__head">
      <span class="c-chip">${esc(reasonLabel(r.reason))}</span>
      <span class="admin-report__where">${esc(where)}</span>
      ${created ? `<time datetime="${esc(r.createdAt)}">${esc(created)}</time>` : ''}
    </header>
    <p class="admin-report__meta">Reported by ${esc(r.reporter || 'unknown')} · ID <code>${esc(r.questionID)}</code></p>
    ${r.description ? `<p class="admin-report__note">“${esc(r.description)}”</p>` : ''}
    <div class="admin-report__question">${questionHTML(r)}</div>
    ${answer ? `<div class="admin-report__answer"><b>Answer</b> ${answer}</div>` : ''}
    <footer class="admin-report__foot">
      ${r.set?.name && r.packet?.number ? `<a href="${esc(roundPageUrl(r.set.name, r.packet.number))}" target="_blank" rel="noopener">Open the round</a>` : ''}
      <button type="button" class="btn btn-sm btn-outline-secondary" data-dismiss>Dismiss</button>
    </footer>
  </article>`;
}

function renderReasons () {
  const chosen = reasonSelect.value;
  const totals = new Map();
  for (const r of reports) totals.set(r.reason, (totals.get(r.reason) ?? 0) + 1);
  const sorted = [...totals].sort((a, b) => b[1] - a[1]);
  reasonSelect.replaceChildren(
    new window.Option(`All reasons (${reports.length})`, ''),
    ...sorted.map(([reason, total]) => new window.Option(`${reasonLabel(reason)} (${total})`, reason ?? 'none'))
  );
  reasonSelect.value = totals.has(chosen) ? chosen : '';
}

function render () {
  const reason = reasonSelect.value;
  const term = search.value.trim().toLowerCase();
  const matches = reports.filter(r => (!reason || (r.reason ?? 'none') === reason) &&
    [r.question, r.answer, r.description, r.set?.name, r.round, r.kind, r.reporter, r.questionID,
      ...(r.parts ?? []), ...(r.answers ?? [])]
      .some(text => String(text ?? '').toLowerCase().includes(term)));
  renderList(list, matches, { row: card, empty: reports.length ? 'No reports match.' : 'No open reports.', pageSize: 10 });
}

export async function loadReports () {
  renderLoading(list, 'cards', 3);
  try {
    ({ reports } = await request('/api/admin/question-reports?limit=1000'));
    reports.forEach((r, i) => { r.key = i; });
    renderReasons();
    render();
  } catch {
    renderLoadError(list, { title: 'Could not load reports', onRetry: loadReports });
  }
}

search.addEventListener('input', render);
reasonSelect.addEventListener('change', render);

const sameReport = (a, b) => String(a.questionID) === String(b.questionID) &&
  a.reason === b.reason && (a.description || '') === (b.description || '');

list.addEventListener('click', async event => {
  const button = event.target.closest('[data-dismiss]');
  if (!button) return;
  const cardEl = button.closest('[data-report]');
  const report = reports.find(r => r.key === Number(cardEl.dataset.report));
  const url = report.source === 'collection' && report._id
    ? '/api/admin/question-reports/' + encodeURIComponent(report._id)
    : '/api/admin/question-reports?' + new URLSearchParams({
      questionID: report.questionID || '',
      reason: report.reason || '',
      description: report.description || ''
    });

  // Two clicks to dismiss: the first arms the button.
  if (!button.dataset.armed) {
    button.dataset.armed = 'true';
    button.textContent = 'Dismiss for good?';
    button.classList.replace('btn-outline-secondary', 'btn-outline-danger');
    return;
  }

  button.disabled = true;
  try {
    await request(url, { method: 'DELETE' });
    // Taken out in place, so the list keeps its scroll position.
    for (const r of reports.filter(r => sameReport(r, report))) {
      list.querySelector(`[data-report="${r.key}"]`)?.remove();
    }
    reports = reports.filter(r => !sameReport(r, report));
    renderReasons();
    if (!list.querySelector('[data-report]')) render();
  } catch (err) {
    button.disabled = false;
    showToast(err.message, { type: 'error' });
  }
});
