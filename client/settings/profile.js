// The signed-in user, fetched once and shared by the cards on the settings
// page. Null if it could not be loaded.
export const profile = fetch('/auth/get-profile')
  .then(response => response.ok ? response.json() : null)
  .then(data => data?.user ?? null)
  .catch(() => null);
