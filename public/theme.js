// Applies the saved appearance (System / Light / Dark) before the first paint, so a forced theme
// never flashes the other one. A separate file because the CSP forbids inline scripts.
// Must match APPEARANCE_KEY in src/app/theme.ts.
(function () {
  try {
    var saved = window.localStorage.getItem('appearance');
    if (saved === 'light' || saved === 'dark') {
      document.documentElement.setAttribute('data-theme', saved);
    }
  } catch {
    // Storage blocked (private mode): follow the system.
  }
})();
