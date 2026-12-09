/* Classic (non-module) script loaded in <head> BEFORE the stylesheet renders,
   so the correct light/dark theme is applied without a flash.
   Must stay tiny and dependency-free. Keep the key in sync with
   PREF_KEYS.THEME in core/storage.js ('cm.' prefix + 'pref.theme'). */
(function () {
  var root = document.documentElement;
  var pref = 'system';
  try {
    var stored = JSON.parse(localStorage.getItem('cm.pref.theme'));
    if (stored === 'light' || stored === 'dark' || stored === 'system') pref = stored;
  } catch (e) { /* storage blocked or invalid - use system */ }
  var dark = pref === 'dark' || (pref === 'system' && window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches);
  root.classList.toggle('dark', dark);
  root.classList.add('cm-loading');
  // Safety net: never leave the page hidden if a module fails to load.
  setTimeout(function () { root.classList.remove('cm-loading'); }, 1500);
})();
