function preferredColorTheme () {
  const storedTheme = window.localStorage.getItem('color-theme');
  if (storedTheme === 'dark' || storedTheme === 'light') return storedTheme;
  if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark';
  return 'light';
}

function applyColorTheme (theme = preferredColorTheme()) {
  const stylesheet = document.querySelector('#custom-css');
  if (!stylesheet) return;
  const href = `${document.documentElement.dataset.assets ?? ''}/bootstrap/${theme}.css`;
  if (stylesheet.getAttribute('href') !== href) stylesheet.setAttribute('href', href);
  document.documentElement.dataset.colorTheme = theme;
}

applyColorTheme();

// Follow the OS only while the user hasn't expressed a preference.
if (window.matchMedia) {
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (!window.localStorage.getItem('color-theme')) applyColorTheme();
  });
}

// Keep other tabs in step.
window.addEventListener('storage', (e) => {
  if (e.key === 'color-theme') applyColorTheme();
});

export { applyColorTheme, preferredColorTheme };
