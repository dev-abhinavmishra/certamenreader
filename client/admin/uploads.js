import { renderLoadError, renderLoading, showToast } from '../utilities/motion.js';
import { confirmDialog, count, esc, renderList, request, shortDate } from './ui.js';

const list = document.getElementById('uploads-list');
const search = document.getElementById('search-uploads');
const LEVELS = { 1: 'Novice', 5: 'Intermediate', 10: 'Advanced' };
let uploads = [];

function row (upload) {
  const facts = [
    upload.uploaderName || upload.username,
    count(upload.questionCount || 0, 'question'),
    LEVELS[upload.difficulty],
    upload.year,
    upload.uploadedAt && `Uploaded ${shortDate(upload.uploadedAt)}`
  ].filter(Boolean);
  return `<div class="admin-row">
    <div class="admin-row__main">
      <span class="admin-row__title">${esc(upload.setName || 'Untitled set')}</span>
      <span class="admin-row__sub" title="${esc(upload.fileName)}">${facts.map(esc).join(' · ')}</span>
    </div>
    <button type="button" class="btn btn-sm btn-outline-danger" data-delete="${esc(upload._id)}">Delete</button>
  </div>`;
}

function render () {
  const term = search.value.trim().toLowerCase();
  const matches = uploads.filter(u => [u.setName, u.uploaderName, u.username].some(v => String(v ?? '').toLowerCase().includes(term)));
  renderList(list, matches, { row, empty: term ? 'No uploads match that search.' : 'Nobody has uploaded a set yet.' });
}

export async function loadUploads () {
  renderLoading(list, 'rows', 5);
  try {
    ({ uploads } = await request('/admin/api/uploads'));
    render();
  } catch {
    renderLoadError(list, { title: 'Could not load uploads', onRetry: loadUploads });
  }
}

search.addEventListener('input', render);

list.addEventListener('click', async event => {
  const button = event.target.closest('[data-delete]');
  if (!button) return;
  const upload = uploads.find(u => u._id === button.dataset.delete);
  const sure = await confirmDialog({
    title: `Delete “${upload.setName}”?`,
    body: 'This deletes the uploaded set and all its questions. It can\'t be undone.',
    action: 'Delete set',
    danger: true
  });
  if (!sure) return;
  button.disabled = true;
  try {
    await request(`/admin/api/uploads/${upload._id}`, { method: 'DELETE' });
    uploads = uploads.filter(u => u !== upload);
    render();
    showToast('Set deleted.');
  } catch (err) {
    button.disabled = false;
    showToast(err.message, { type: 'error' });
  }
});
