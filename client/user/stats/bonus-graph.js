import { asPercent, initProgress } from './progress.js';

initProgress({
  endpoint: 'bonus-graph',
  charts: [
    {
      id: 'chart-volume',
      counts: true,
      series: [{ label: 'Parts heard', value: day => day.parts }, { label: 'Parts correct', value: day => day.partsCorrect }]
    },
    { id: 'chart-points', max: 10, format: value => value.toFixed(1), series: [{ label: 'Per bonus', value: day => day.ppb }] },
    { id: 'chart-correct', max: 100, format: asPercent, series: [{ label: 'Parts correct', value: day => day.parts > 0 ? 100 * day.partsCorrect / day.parts : 0 }] }
  ]
});
