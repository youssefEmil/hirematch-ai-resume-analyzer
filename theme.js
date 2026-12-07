(function () {
  var KEY = 'hm_theme';

  function stored() {
    var v = localStorage.getItem(KEY);
    if (v === 'light' || v === 'dark') return v;
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) {
      return 'light';
    }
    return 'dark';
  }

  function syncToggles(theme) {
    document.querySelectorAll('.theme-toggle').forEach(function (btn) {
      btn.setAttribute('aria-pressed', theme === 'light' ? 'true' : 'false');
      btn.innerHTML = theme === 'dark' ? '☀️' : '🌙';
    });
  }

  function apply(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem(KEY, theme);
    document.documentElement.style.colorScheme = theme;
    syncToggles(theme);
  }

  function toggle() {
    apply(stored() === 'dark' ? 'light' : 'dark');
  }

  apply(stored());

  document.addEventListener('DOMContentLoaded', function () {
    document.querySelectorAll('.theme-toggle').forEach(function (btn) {
      btn.addEventListener('click', toggle);
    });
    syncToggles(stored());
  });
})();
