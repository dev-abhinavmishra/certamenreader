// The Profile card on the settings page: upload, replace or remove the profile
// picture (/auth/profile-picture) and pick a favorite category.

import { avatarHTML } from '../utilities/avatar.js';
import { profile } from './profile.js';

const $ = id => document.getElementById(id);
const MAX_BYTES = 8 * 1024 * 1024; // the server checks this too
let user = null;

function showMessage (id, text, kind) {
  $(id).textContent = text;
  $(id).className = `small mt-2 ${kind === 'error' ? 'text-danger' : kind === 'ok' ? 'text-success' : 'text-muted'}`;
}

function showPicture () {
  $('picture-preview').innerHTML = avatarHTML('profile-avatar', user.username, user.picture);
  $('picture-choose').textContent = user.picture ? 'Change picture' : 'Upload picture';
  $('picture-remove').classList.toggle('d-none', !user.picture);
}

async function savePicture (request, { busy, done }) {
  $('picture-choose').disabled = $('picture-remove').disabled = true;
  showMessage('picture-message', busy);
  try {
    const response = await fetch('/auth/profile-picture', request);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'That didn\'t work. Try again.');
    user.picture = data.picture;
    showPicture();
    document.dispatchEvent(new CustomEvent('picture-changed', { detail: { picture: data.picture } }));
    showMessage('picture-message', done, 'ok');
  } catch (err) {
    showMessage('picture-message', err instanceof TypeError ? 'Could not reach the site. Try again.' : err.message, 'error');
  } finally {
    $('picture-choose').disabled = $('picture-remove').disabled = false;
  }
}

$('picture-choose').addEventListener('click', () => $('picture-file').click());

$('picture-file').addEventListener('change', event => {
  const [file] = event.target.files;
  if (!file) return;
  if (file.size > MAX_BYTES) {
    showMessage('picture-message', 'Pictures can be at most 8 MB.', 'error');
  } else {
    const body = new FormData();
    body.append('picture', file);
    savePicture({ method: 'POST', body }, { busy: 'Uploading…', done: 'Picture saved.' });
  }
  event.target.value = ''; // so choosing the same file again still counts as a change
});

$('picture-remove').addEventListener('click', () => {
  savePicture({ method: 'DELETE' }, { busy: 'Removing…', done: 'Picture removed.' });
});

$('favorite-category').addEventListener('change', async event => {
  const response = await fetch('/auth/favorite-category', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ category: event.target.value })
  }).catch(() => null);
  if (response?.ok) {
    user.favoriteCategory = event.target.value;
    showMessage('favorite-category-message', 'Saved.', 'ok');
  } else {
    event.target.value = user.favoriteCategory ?? '';
    showMessage('favorite-category-message', 'Could not save that. Try again.', 'error');
  }
});

document.addEventListener('username-changed', ({ detail }) => {
  user.username = detail.username;
  showPicture();
});

profile.then(loaded => {
  if (!loaded) {
    $('profile-card').classList.add('d-none');
    return;
  }
  user = loaded;
  $('favorite-category').value = user.favoriteCategory ?? '';
  $('picture-field').classList.toggle('d-none', !user.pictureUploads);
  showPicture();
});
