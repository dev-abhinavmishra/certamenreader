import { escapeHTML } from './strings.js';

// A player's picture, or their initial when they have none.

export function initials (name) {
  const parts = String(name ?? '').trim().split(/\s+/);
  return ((parts[0][0] ?? '?') + (parts[1]?.[0] ?? '')).toUpperCase();
}

/**
 * The picture lies over the initial, so the initial shows while it loads and
 * stays if it can't be loaded.
 * @param {string} className - sets the size and shape.
 * @param {string} name
 * @param {string} [picture] - the picture's name, from the server.
 */
export function avatarHTML (className, name, picture) {
  const image = picture
    ? `<img src="/profile-pictures/${escapeHTML(picture)}" alt="" loading="lazy" decoding="async">`
    : '';
  return `<span class="avatar ${className}">${escapeHTML(initials(name))}${image}</span>`;
}

// Image errors don't bubble, so this listens on the way down.
document.addEventListener('error', event => {
  if (event.target.matches?.('.avatar img')) event.target.remove();
}, true);
