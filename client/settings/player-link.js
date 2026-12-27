// "Linked to a team app" row on the settings page. Reads the link status with
// the browser session and lets the player revoke the active token.
const card = document.getElementById('player-link-card');
const dateEl = document.getElementById('player-link-date');
const revoke = document.getElementById('player-link-revoke');
const message = document.getElementById('player-link-message');

async function load () {
  try {
    const res = await fetch('/auth/player-link');
    if (!res.ok) return;
    const data = await res.json();
    if (!data.linked) {
      card.classList.add('d-none');
      return;
    }
    const date = data.linkedAt
      ? new Date(data.linkedAt).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })
      : '';
    dateEl.textContent = date ? `Linked on ${date}` : 'Linked';
    card.classList.remove('d-none');
  } catch {}
}

revoke?.addEventListener('click', async () => {
  revoke.disabled = true;
  message.classList.add('d-none');
  try {
    const res = await fetch('/auth/player-link', { method: 'DELETE' });
    if (!res.ok) throw new Error(`revoke ${res.status}`);
    dateEl.textContent = '';
    card.classList.add('d-none');
  } catch {
    message.textContent = 'Could not revoke the link. Try again.';
    message.classList.remove('d-none');
    revoke.disabled = false;
  }
});

load();
