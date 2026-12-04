// embed.js - the read-only EMBED (1.28.0). `https://diagramforce.com/?embed#diagram=...` shows that one diagram and
// nothing else, so it can sit in an iframe on a Confluence, Notion or SharePoint page, or a blog, with no server: the
// share link already carries the whole diagram after the `#`, which never leaves the viewer's browser. `#gd=<fileId>`
// works too and stays live, for a Drive file anyone with the link can open.
//
// The editor still boots - the same shapes, migrations and routing as a normal open, so the embed draws what the editor
// draws - but app.js returns straight after the load, and these pieces keep it a viewer:
//   - nothing is stored: the session is never restored (session-store.js) and every write is halted, so two embeds on
//     one page, which share the host site's storage partition, cannot restore or overwrite each other;
//   - nothing is edited: cells take no pointer events (css/canvas.css), so a drag anywhere pans and a wheel zooms, and
//     no keyboard shortcut, context menu, paste or file drop is wired;
//   - the address is kept (share-orchestration.js stripAddress), so the frame survives a reload;
//   - the theme follows the OS, or the host page's `&theme=light|dark` (theme-boot.js).
// "Open in Diagramforce" opens the same diagram in the full editor, in a new tab.
import { EMBED } from './embed-flag.js?v=1.29.2';

export { EMBED };

const stop = (e) => { e.preventDefault(); e.stopImmediatePropagation(); };

/** Load the diagram the address names and turn the page into its viewer. Resolves true when a diagram is showing. */
export async function startEmbed({ paper, graph, canvas, loadFromURL }) {
  // Before the load, so nothing a user does during it can start an edit.
  window.addEventListener('contextmenu', stop, true);
  window.addEventListener('dragover', stop, true);
  window.addEventListener('drop', stop, true);
  window.addEventListener('paste', (e) => e.stopImmediatePropagation(), true);
  // Backspace is "back" in WebKit when nothing has focus, and an iframe's history step can move the HOST page: a viewer
  // has no field to delete in, so the key does nothing here.
  window.addEventListener('keydown', (e) => { if (e.key === 'Backspace') stop(e); }, true);
  // Shift+drag would start the rubber-band selection; a viewer has nothing to select. A RIGHT press too: JointJS opens
  // the canvas menu from the press itself, not from the browser's contextmenu event.
  for (const type of ['pointerdown', 'mousedown']) {
    paper.el.addEventListener(type, (e) => { if (e.shiftKey || e.button === 2) stop(e); }, true);
  }

  let ok = false;
  try { ok = await loadFromURL(); } catch { ok = false; }
  if (!ok || graph.getCells().length === 0) {
    // A Drive link that did not open is almost always a file that is not public: an embed is never signed in.
    showMessage(/[#&]gd=/.test(location.hash)
      ? 'This diagram is in a Google Drive file that is not shared with "Anyone with the link", so the embed cannot read it. '
        + 'In Diagramforce, share it as Public and copy the live embed code.'
      : 'This embed has no diagram to show. In Diagramforce, open Share and copy the embed code again.');
    return false;
  }
  const open = document.createElement('a');
  open.className = 'df-embed__open';
  open.href = `${location.origin}${location.pathname}${location.hash}`;
  open.target = '_blank';
  open.rel = 'noopener';
  open.textContent = 'Open in Diagramforce';
  document.body.appendChild(open);

  // Fit once the diagram has painted, and again whenever the frame changes size (a responsive page, a rotated phone).
  const fit = () => { try { canvas.fitContent(); } catch { /* an empty paper has nothing to fit */ } };
  requestAnimationFrame(() => requestAnimationFrame(fit));
  let t = 0;
  window.addEventListener('resize', () => { clearTimeout(t); t = setTimeout(fit, 120); });
  document.documentElement.dataset.embedReady = '1';   // a test and a curious host page can wait on this
  return true;
}

function showMessage(text) {
  const p = document.createElement('p');
  p.className = 'df-embed__message';
  p.textContent = text;
  document.body.appendChild(p);
  document.documentElement.dataset.embedReady = '0';
}
