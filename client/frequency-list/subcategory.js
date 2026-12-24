import { renderLoadError, skeletonMarkup } from '../utilities/motion.js';

let level = 'all';
let limit = 50;
let questionType = 'all';
let latest = 0; // so a slow answer can't replace the one asked for after it
const subcategory = titleCase(window.location.pathname.split('/').at(-1));

function titleCase (name) {
  return name.replace(/-/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
}

function updateFrequencyListDisplay (level, limit, questionType) {
  const table = document.getElementById('frequency-list');
  const error = document.getElementById('frequency-error');
  const request = ++latest;
  table.innerHTML = skeletonMarkup('table-rows', 12);
  error.replaceChildren();

  switch (questionType) {
    case 'tossup':
      document.getElementById('question-type').textContent = 'tossups';
      break;
    case 'bonus':
      document.getElementById('question-type').textContent = 'bonuses';
      break;
    case 'all':
      document.getElementById('question-type').textContent = 'questions';
      break;
  }

  document.getElementById('limit').textContent = limit;

  fetch('/api/frequency-list?' + new URLSearchParams({ subcategory, level, limit, questionType }))
    .then(response => {
      if (!response.ok) throw new Error(`frequency-list ${response.status}`);
      return response.json();
    })
    .then(({ frequencyList }) => {
      if (request !== latest) return;
      table.innerHTML = '';

      for (const index in frequencyList) {
        const { answer_sanitized: answerSanitized, count } = frequencyList[index];
        const row = table.insertRow();
        row.insertCell().textContent = parseInt(index) + 1;
        row.insertCell().textContent = answerSanitized;
        row.insertCell().textContent = count;
      }
    })
    .catch(() => {
      if (request !== latest) return;
      table.innerHTML = '';
      renderLoadError(error, {
        title: 'Could not load this list',
        onRetry: () => updateFrequencyListDisplay(level, limit, questionType)
      });
    });
}

document.getElementById('level-select').addEventListener('change', event => {
  level = event.target.value;
  updateFrequencyListDisplay(level, limit, questionType);
});

document.getElementById('limit-select').addEventListener('change', event => {
  limit = event.target.value;
  updateFrequencyListDisplay(level, limit, questionType);
});

document.getElementById('question-type-select').addEventListener('change', event => {
  questionType = event.target.value;
  updateFrequencyListDisplay(level, limit, questionType);
});

document.getElementById('subcategory-name').textContent = subcategory;
updateFrequencyListDisplay(level, limit, questionType);
