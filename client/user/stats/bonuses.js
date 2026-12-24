import { initBreakdown, percent, percentCell } from './breakdown.js';

const perBonus = row => (row.count > 0 ? row.totalPoints / row.count : 0);

initBreakdown({
  endpoint: 'bonus',
  tiles: sum => [
    { label: 'Bonuses heard', value: sum.count.toLocaleString() },
    { label: 'Parts correct', value: `${percent(sum.partsCorrect, sum.parts).toFixed(0)}%`, sub: `${sum.partsCorrect.toLocaleString()} of ${sum.parts.toLocaleString()}` },
    { label: 'Points per bonus', value: perBonus(sum).toFixed(2) },
    { label: 'Points', value: sum.totalPoints.toLocaleString() }
  ],
  columns: [
    { label: 'Heard', cell: row => row.count },
    { label: 'Parts', cell: row => row.parts },
    { label: 'Parts correct', cell: row => percentCell(percent(row.partsCorrect, row.parts)) },
    { label: 'Points', cell: row => row.totalPoints },
    { label: 'Per bonus', cell: row => perBonus(row).toFixed(2) }
  ]
});
