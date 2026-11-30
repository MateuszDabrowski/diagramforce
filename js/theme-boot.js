// Diagramforce - theme before first paint.
// A CLASSIC, render-blocking script in <head> (not a module, not deferred): it must set the theme before the body
// paints, or a light-OS visitor sees the hard-coded dark <html> flash on every load. The CSP forbids inline scripts,
// so this is its own same-origin file. It applies the same rule as js/theme.js, which takes over once the app boots:
//   stored 'light' / 'dark' = the visitor's explicit choice; anything else = 'system', which follows the OS.
(function () {
  var choice = null;
  try { choice = localStorage.getItem('sf-diagrams-theme'); } catch (e) { /* storage blocked: follow the OS */ }
  // The read-only EMBED (1.28.0, js/embed.js): `?embed` hides the editor before it paints, and `&theme=light|dark` lets
  // the host page pick the canvas, over any stored choice (an iframe's storage is the host site's partition anyway).
  var params = null;
  try { params = new URLSearchParams(location.search); } catch (e) { /* very old browser: no embed */ }
  if (params && params.has('embed')) {
    document.documentElement.classList.add('df-embed');
    var asked = params.get('theme');
    if (asked === 'light' || asked === 'dark') choice = asked;
  }
  if (choice !== 'light' && choice !== 'dark') choice = 'system';
  var dark = choice === 'dark'
    || (choice === 'system' && (!window.matchMedia || window.matchMedia('(prefers-color-scheme: dark)').matches));
  var root = document.documentElement;
  root.setAttribute('data-theme', dark ? 'dark' : 'light');
  root.setAttribute('data-theme-choice', choice);
})();
