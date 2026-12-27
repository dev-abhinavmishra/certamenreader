import { formatAnswerReveal, escapeHTML, sanitizeHTML } from '../../utilities/strings.js';
import { roundLabel, roundPageUrl } from '../../utilities/rounds.js';
import { initBreakdown, percent, percentCell } from './breakdown.js';

const correctCelerity = row => (row.numCorrect > 0 ? row.totalCorrectCelerity / row.numCorrect : 0);
const perTossup = row => (row.count > 0 ? row.totalPoints / row.count : 0);

function showBestBuzz (buzz) {
  const card = document.getElementById('best-buzz-card');
  card.hidden = !buzz?.tossup;
  if (card.hidden) return;

  const { tossup, celerity } = buzz;
  const at = Math.floor((1 - celerity) * tossup.question.length);
  document.getElementById('best-buzz').innerHTML = `
    <p class="stats-best__meta">${[
      escapeHTML(tossup.set.name),
      `<a href="${escapeHTML(roundPageUrl(tossup.set.name, tossup.packet.number))}">${escapeHTML(roundLabel(tossup.packet))}</a>`,
      `Tossup ${Number(tossup.number)}`,
      escapeHTML(tossup.category),
      `Read position ${Number(celerity).toFixed(3)}`
    ].join(' · ')}</p>
    <div class="stats-best__question">${sanitizeHTML(tossup.question.slice(0, at))} <span class="text-highlight">(#)</span> ${sanitizeHTML(tossup.question.slice(at))}</div>
    <div class="stats-best__answer"><b>Correct answer</b> ${formatAnswerReveal(tossup.answer, tossup.acceptedAnswers)}</div>`;
}

initBreakdown({
  endpoint: 'tossup',
  tiles: sum => [
    { label: 'Toss-ups heard', value: sum.count.toLocaleString() },
    { label: 'Correct', value: `${percent(sum.numCorrect, sum.count).toFixed(0)}%`, sub: `${sum.numCorrect.toLocaleString()} tossups` },
    { label: 'Points per tossup', value: perTossup(sum).toFixed(2), sub: `${sum.totalPoints.toLocaleString()} points` },
    { label: 'Read position', value: correctCelerity(sum).toFixed(3), sub: 'Share left when you buzz' }
  ],
  columns: [
    { label: 'Heard', cell: row => row.count },
    { label: 'Correct', cell: row => percentCell(percent(row.numCorrect, row.count)) },
    { label: 'Read position', cell: row => correctCelerity(row).toFixed(3) },
    { label: 'Points', cell: row => row.totalPoints },
    { label: 'Per tossup', cell: row => perTossup(row).toFixed(2) }
  ],
  onData: data => showBestBuzz(data['best-buzz'])
});
