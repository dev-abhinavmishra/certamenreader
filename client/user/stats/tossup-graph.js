import { asPercent, initProgress } from './progress.js';

initProgress({
  endpoint: 'tossup-graph',
  charts: [
    {
      id: 'chart-volume',
      counts: true,
      series: [{ label: 'Heard', value: day => day.count }, { label: 'Correct', value: day => day.tens }]
    },
    { id: 'chart-points', max: 10, format: value => value.toFixed(1), series: [{ label: 'Per tossup', value: day => day.pptu }] },
    { id: 'chart-correct', max: 100, format: asPercent, series: [{ label: 'Correct', value: day => 100 * day.tens / day.count }] },
    {
      id: 'chart-celerity',
      max: 1,
      format: value => value.toFixed(2),
      series: [{ label: 'Correct buzzes', value: day => day.averageCorrectCelerity }, { label: 'All buzzes', value: day => day.averageCelerity }]
    }
  ]
});
