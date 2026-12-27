// Shared rendering for "where the player buzzed" in question history.
// The text read before the buzz stays normal; the rest is dimmed and a small
// label sits at the exact character position.

import { insertTokensIntoHTML } from './insert-tokens-into-html.js';
import { escapeHTML } from './strings.js';

export const BUZZ_POINT_LABEL = 'buzzed here';
export const BUZZ_POINT_NOTE = 'Buzz point not recorded.';

function markerHTML (label = BUZZ_POINT_LABEL) {
  const safe = escapeHTML(String(label || BUZZ_POINT_LABEL));
  return ` <span class="sb-buzz-mark" role="img" aria-label="${safe}"><span class="sb-buzz-mark__label" aria-hidden="true">${safe}</span></span> `;
}

export function hasBuzzPoint (index) {
  return typeof index === 'number' && Number.isFinite(index) && index >= 0;
}

function clampIndex (index, length) {
  return Math.max(0, Math.min(Math.floor(index), length));
}

/** Mark a buzz in plain text (profile cards). Returns HTML. */
export function buzzPointTextHTML (text, index, label = BUZZ_POINT_LABEL) {
  const raw = String(text ?? '');
  if (!hasBuzzPoint(index)) return escapeHTML(raw);
  const at = clampIndex(index, raw.length);
  return `<span class="sb-buzz-read">${escapeHTML(raw.slice(0, at))}</span>${markerHTML(label)}<span class="sb-buzz-unread">${escapeHTML(raw.slice(at))}</span>`;
}

/** Mark a buzz in HTML question text using the plain text it was measured in. */
export function buzzPointHtmlHTML (dirty, clean, index, label = BUZZ_POINT_LABEL) {
  const raw = String(dirty ?? '');
  if (!hasBuzzPoint(index)) return raw;
  const plain = String(clean ?? raw.replace(/<[^>]*>/g, ''));
  const at = clampIndex(index, plain.length);
  const marked = insertTokensIntoHTML(raw, plain, [[at]], [`</span>${markerHTML(label)}<span class="sb-buzz-unread">`]);
  return `<span class="sb-buzz-read">${marked}</span>`;
}

export function buzzPointNoteHTML () {
  return `<div class="sb-buzz-note">${BUZZ_POINT_NOTE}</div>`;
}
