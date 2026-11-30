// Share orchestration — build/parse the #diagram=... share-URL hash via the
// versioned share codec, and the Share / share-error modals. Extracted from
// persistence.js (Phase 3, Slice 1). The live graph, the tab-name/type getters,
// the import handler, and the sanitize/normalize/version-check helpers come from
// the persistence runtime context, wired in persistence.init(). Legacy decode
// uses the global `pako`.

import { EMBED } from '../embed-flag.js?v=1.28.2';
import { decodeShareV1, encodeShare, decodeShareV2, decodeShareV3, encodeGroupLink, decodeGroupLink, slimForShare, inflateCapped } from '../share-codec.js?v=1.28.2';
import { diagramEmbedsImages } from '../image-component.js?v=1.28.2';
import { showToast, showError, buildModal, confirmModal } from '../feedback.js?v=1.28.2';
import { escHtml, formatBytes } from '../util.js?v=1.28.2';
import { sharePillHtml } from '../storage-ui.js?v=1.28.2';
import { pctx } from './context.js?v=1.28.2';
import { compactGraphForSave, showLoadResult, newerHoldVersion } from './json-pipeline.js?v=1.28.2';   // Copy JSON's compaction; a load's skip warning
import { buildSingleDiagram } from './storage.js?v=1.28.2';          // the export's envelope, for Copy JSON
import { shareGlyphKind, inviteText } from './drive-sync-logic.js?v=1.28.2';
import { isDriveConfigured, isDriveConnected, isSignedIn, shareActiveScoped, shareActiveEditable, activeShareCopies, activeShareStatus, listActiveShareGrants, removeGrant, removeShare, resolveCopyConflict, saveTabsToDrive, publishTabsToSharedDrive, signIn, loadDriveRef, openGroupFromLink, preloadDriveAuth, setLoginHint } from './remote-store.js?v=1.28.2';
import { pickerBlockedInSlot, SLOT_PICKER_NOTE } from './host-env.js?v=1.28.2';
import { newDiagramTypeFromHash } from '../tabs/diagram-types.js?v=1.28.2';
import { isPresenting, exit as exitPresent } from '../present.js?v=1.28.2';
import { noteError } from '../diagnostics.js?v=1.28.2';
import { holdUpdateReload } from '../update-reload.js?v=1.28.2';

/** Flash "✓ Copied!" on a Share pane copy button, then restore its label. The label is read once and kept, and a
 *  click inside the window restarts the flash: each click used to save the CURRENT text as the label to restore, so
 *  a second click stored "✓ Copied!" and the button stayed on it, without the green, until the pane re-rendered. */
function flashCopied(btn, ms = 2000) {
  if (btn.dataset.copyLabel == null) btn.dataset.copyLabel = btn.textContent;
  clearTimeout(btn.__dfCopiedTimer);
  btn.textContent = '✓ Copied!';
  btn.classList.add('is-copied');
  btn.__dfCopiedTimer = setTimeout(() => { btn.textContent = btn.dataset.copyLabel; btn.classList.remove('is-copied'); }, ms);
}

/** Build the single public group share URL (`#dfg=g1.…`) — carries the member Drive file ids + the group's
 *  display metadata, NOT diagram content (each diagram lives in its own Drive file). */
function buildGroupShareURL({ name, ids, color, icon }) {
  return `${window.location.origin}${window.location.pathname}#dfg=${encodeGroupLink({ name, ids, color, icon })}`;
}

/** Clear the address once a link has been read, so a reload does not open it twice. Not in the read-only embed
 *  (1.28.0): there the address IS the diagram, and a reload of the frame must show it again. */
function stripAddress() { if (!EMBED) history.replaceState(null, '', window.location.pathname); }

/** The iframe for a share link: the same address with `?embed` (js/embed.js), lazy-loaded, full width. Exported for the
 *  tests. Height 600 suits a typical diagram at page width; the host page can change it. */
export function embedCode(url, title) {
  const src = String(url).replace('#', '?embed#');
  const attr = (v) => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  return `<iframe src="${attr(src)}" title="${attr(title || 'Diagram')}" width="100%" height="600" `
    + 'style="border:0" loading="lazy" allowfullscreen></iframe>';
}

/** Build the inline `#diagram=` share URL for the active diagram. Throws if encoding fails.
 *  Slims load-reconstructable data (default ports/size, mapping-link routing, icon artwork)
 *  before the v2 codec (key-min + dictionary) — lossless after the import path rebuilds it. */
function buildShareURL() {
  const { graph, appVersion: APP_VERSION, tabNameCb, diagramTypeCb, mappingModeCb } = pctx;
  const data = {
    v: 1,
    av: APP_VERSION,
    name: tabNameCb(),
    type: diagramTypeCb(),
    mappingMode: mappingModeCb ? mappingModeCb() : false,
    graph: slimForShare(graph.toJSON()),
  };
  return `${window.location.origin}${window.location.pathname}#diagram=${encodeShare(data)}`;   // v2, or v3 when a key collides
}

// The toolbar Share button is disabled on an empty diagram; the hamburger, the tab menu and right-click reach these
// functions directly, so they refuse an empty graph too rather than hand out a link to nothing (M13, Q7).
const EMPTY_DIAGRAM_MSG = 'Add a shape to enable export.';
const isEmptyGraph = (graph) => !graph || graph.getCells().length === 0;

export function shareAsURL() {
  const { graph, tabNameCb, diagramTypeCb } = pctx;
  if (!tabNameCb || !diagramTypeCb) return;
  if (isEmptyGraph(graph)) { showToast(EMPTY_DIAGRAM_MSG, 'info'); return; }
  // Belt-and-braces: the dropdown button is already disabled when images are
  // present, but keyboard shortcut / hamburger entry / `share` action route
  // straight into this function and need the same gate.
  if (diagramEmbedsImages(graph)) { showShareModal(null, { reason: 'image' }); return; }
  try {
    showShareModal(buildShareURL());
  } catch (err) {
    console.error('SF Diagrams: Share URL failed:', err);
    showError('Failed to generate share URL - diagram may be too large.');
  }
}

// Past this length, chat apps / email / QR codes start truncating the classic link.
const LONG_URL_WARN = 8000;

/** Right-click the Share-URL toolbar icon: copy the inline link straight to the clipboard — no
 *  modal. Images can't be URL-shared, so those fall back to the explanatory modal; a blocked
 *  clipboard also falls back to the modal so the link is never lost. A link past LONG_URL_WARN opens the pane
 *  instead, with its warning and the shorter options: it used to be copied with a plain success toast, and the
 *  recipient's truncated copy then failed as "check that you copied the whole link" (review 2026-10-15, B5). */
export function copyShareURL() {
  const { graph, tabNameCb, diagramTypeCb } = pctx;
  if (!tabNameCb || !diagramTypeCb) return;
  if (isEmptyGraph(graph)) { showToast(EMPTY_DIAGRAM_MSG, 'info'); return; }
  if (diagramEmbedsImages(graph)) { showShareModal(null, { reason: 'image' }); return; }
  let url;
  try { url = buildShareURL(); }
  catch (err) {
    console.error('SF Diagrams: Share URL failed:', err);
    showError('Failed to generate share URL - diagram may be too large.');
    return;
  }
  if (url.length > LONG_URL_WARN) { showShareModal(url); return; }
  navigator.clipboard.writeText(url).then(
    () => showToast('Share link copied ✓', 'success'),
    () => showShareModal(url),
  );
}

/** Share a whole tab-group via Google Drive: save + publicly share each diagram, then list the short
 *  `#gd=` links (one per diagram) with per-row + copy-all. Drive-only (a classic URL can't carry a
 *  group). Backs the group pill's "Share group". */
export async function shareGroupToDrive(tabIds, label, meta = {}) {
  if (!isDriveConnected()) { showError('Sign in to Google Drive first to share a group.'); return; }
  if (!Array.isArray(tabIds) || !tabIds.length) return;
  document.querySelector('.df-group-share-modal')?.remove();
  const { body, footer, close } = buildModal({
    title: `Share "${label}"`,   // buildModal escapes the title via textContent
    className: 'df-group-share-modal',
    width: '520px',
    bodyStyle: 'padding:16px 20px',
    bodyHtml: `<p class="df-drive-save-modal__hint">Preparing ${tabIds.length} diagram${tabIds.length === 1 ? '' : 's'} for sharing…</p>`,
    footerHtml: '<button class="df-modal__btn df-modal__btn--primary df-group-share__done" style="margin-left:auto">Done</button>',
  });
  footer.querySelector('.df-group-share__done').addEventListener('click', close);

  // Save each diagram to Drive + make it public ("anyone with the link can view"). The single group link
  // below opens them all; the per-diagram links are kept for granular sharing. Collaboration / org access
  // stays out of the single-link model (it's per-file) — point the user to Add to Shared Drive for that.
  let results;
  try { results = await saveTabsToDrive(tabIds, { share: true }); }
  catch (e) { close(); showError('Could not share the group: ' + (e.message || 'unknown error')); return; }

  const ok = results.filter((r) => r.status === 'ok' && r.shareUrl && r.fileId);
  const empty = results.filter((r) => r.status === 'empty').length;
  const held = results.filter((r) => r.status === 'held').length;   // missing parts of a newer release's file, kept unsaved
  const failed = results.filter((r) => r.status === 'error');
  const ownerOnly = failed.filter((r) => r.ownerOnly);   // someone else's file you edit directly: theirs to share
  const otherFailed = failed.length - ownerOnly.length;
  if (otherFailed) console.error('Diagramforce: group share failures:', failed.filter((r) => !r.ownerOnly));

  let groupUrl = '';
  try { if (ok.length) groupUrl = buildGroupShareURL({ name: label, ids: ok.map((r) => r.fileId), color: meta.color || null, icon: meta.icon || null }); }
  catch (e) { console.error('Diagramforce: could not build the group link:', e); }

  const ownerNote = ownerOnly.length
    ? `${ownerOnly.map((r) => `"${escHtml(r.name)}"`).join(', ')} ${ownerOnly.length === 1 ? "is someone else's file, so only its owner can share it" : "are other people's files, so only their owners can share them"}.`
    : '';
  const skipNote = (empty || held || failed.length)
    ? `<p class="df-group-share__skip" style="margin:6px 0 0;color:var(--text-secondary);font-size:var(--font-size-sm)">${[
      empty ? `${empty} empty diagram${empty === 1 ? '' : 's'} skipped.` : '',
      held ? `${held} not shared: ${held === 1 ? 'it is' : 'they are'} missing parts made with a newer version of Diagramforce.` : '',
      ownerNote,
      otherFailed ? `${otherFailed} couldn't be shared (see console).` : '',
    ].filter(Boolean).join(' ')}</p>`
    : '';

  if (!ok.length) {
    body.innerHTML = `<p class="df-drive-save-modal__hint">No diagrams could be shared.</p>${skipNote}`;
    return;
  }

  // Primary: one public group link that opens every diagram and rebuilds the group on the other side.
  const groupSection = groupUrl
    ? `<div class="df-share__section">
         <div class="df-share__label">Group link</div>
         <p class="df-group-share__lead" style="margin:0 0 8px;color:var(--text-secondary);font-size:var(--font-size-sm);line-height:1.45">One link opens all ${ok.length} diagram${ok.length === 1 ? '' : 's'} and recreates the group. Anyone with the link can view the latest version - no Google account needed.</p>
         <div class="df-share__row">
           <input class="df-share__field df-group-share__groupfield" type="text" readonly value="${escHtml(groupUrl)}" aria-label="Group share link">
           <button class="df-modal__btn df-modal__btn--primary df-share__copy df-group-share__copygroup" data-link="${escHtml(groupUrl)}">Copy</button>
         </div>
       </div>`
    : '';

  // Secondary: the individual diagram links (collapsed under a small heading) for one-off sharing.
  const rows = ok.map((r) => `
    <div class="df-share__row" style="margin-bottom:6px">
      <span style="flex-shrink:0;font-size:var(--font-size-sm);color:var(--text-secondary);max-width:130px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${escHtml(r.name)}">${escHtml(r.name)}</span>
      <input class="df-share__field" type="text" readonly value="${escHtml(r.shareUrl)}" aria-label="Link for ${escHtml(r.name)}">
      <button class="df-modal__btn df-share__copy" data-link="${escHtml(r.shareUrl)}">Copy</button>
    </div>`).join('');
  const individualSection = `
    <details class="df-group-share__individual" style="margin-top:14px">
      <summary style="cursor:pointer;color:var(--text-secondary);font-size:var(--font-size-sm)">Individual diagram links (${ok.length})</summary>
      <div style="margin-top:8px">${rows}</div>
    </details>`;

  // Footnote: collaboration / organisation is per-file, so it lives on the Shared Drive path, not here.
  const collabNote = `
    <p class="df-group-share__collab" style="margin:14px 0 0;color:var(--text-secondary);font-size:var(--font-size-sm);line-height:1.45">
      Need people to <strong>edit</strong> these diagrams or limit them to your <strong>organisation</strong>?
      Use <strong>Save -&gt; select the group's diagrams -&gt; Add to Shared Drive</strong> instead - the group link is view-only.
    </p>`;

  body.innerHTML = groupSection + individualSection + collabNote + skipNote;

  // Copy buttons (group + per-diagram) — flash a check on success.
  body.querySelectorAll('.df-share__copy').forEach((btn) => {
    btn.addEventListener('click', () => navigator.clipboard.writeText(btn.dataset.link).then(() => flashCopied(btn, 1500), () => showToast('Could not copy automatically.', 'warning')));
  });

  // Auto-copy the group link (it's the headline action), like the single-diagram Create-link flow.
  if (groupUrl) {
    try { await navigator.clipboard.writeText(groupUrl); showToast('Group link created and copied to clipboard ✓', 'success'); }
    catch { /* clipboard blocked — the Copy button is still right there */ }
  }
}

/** True when the current URL carries something loadFromURL() will act on — a Google Drive "Open with"
 *  `?state=` OPEN, or a `#dfg=` / `#gd=` / `#diagram=` share hash. PURE (no side effects, no history
 *  rewrite). The boot sequence calls this BEFORE the empty-session New-Diagram modal fires: restoreTabs()
 *  runs in Phase 7 but loadFromURL() only in Phase 9, so on a fresh browser opened via Open-with / a share
 *  link the New-Diagram overlay would otherwise pop OVER the sign-in / share-load modal (A2 paper-cut). A
 *  `?state=` with action 'create'/'new' (or unparseable JSON) returns false — those fall through to a
 *  normal new-diagram boot, exactly as loadFromURL treats them. Mirrors loadFromURL's own matchers. */
export function hasPendingUrlLoad() {
  try {
    const stateRaw = new URLSearchParams(window.location.search).get('state');
    if (stateRaw) {
      try {
        const st = JSON.parse(stateRaw);
        const action = st && (st.action || 'open');
        if (st && action === 'open' && Array.isArray(st.ids) && st.ids.length) return true;
      } catch (e) { noteError('share:malformed-link', e); /* malformed → normal boot */ }
    }
    // A `#new=<type>` boot makes its own tab - the picker would only sit on top of it.
    if (newDiagramTypeFromHash(window.location.hash)) return true;
    const hash = window.location.hash || '';
    return /[#&]dfg=g\d+\./.test(hash) || /[#&]gd=[A-Za-z0-9_-]+/.test(hash) || hash.includes('diagram=')
      || /[#&]import=postmessage\b/.test(hash);   // external-import.js live-import mode — suppress New-Diagram modal while we wait (mirror its TRIGGER)
  } catch { return false; }
}

let _newDiagramHashWired = false;
function openNewDiagramFromHash(hash) {
  const type = newDiagramTypeFromHash(hash);
  if (!type) return false;
  stripAddress();
  pctx.onNewDiagram?.(type);
  return true;
}
/** The hashes a RUNNING editor answers, on `hashchange`: `#new=<type>` makes a tab, `#gd=<fileId>` opens a Drive
 *  file in place (a file already open comes forward - see loadDriveRef). Both are same-document navigations, so
 *  neither reloads the editor: that is what lets Slot drop Drive's "Open with" into the tab without a boot. The
 *  hash is stripped either way, so the same address twice is two changes. The content share hashes (`#diagram=`,
 *  `#dfg=`) RELOAD instead, so the boot path validates and version-checks the payload as it always has. They used
 *  to be ignored without a word: a link pasted into a running tab did nothing (review 2026-10-15, B4). The
 *  pagehide flush keeps this session across the reload. */
function handleLiveHash(hash) {
  if (openNewDiagramFromHash(hash)) return true;
  if (typeof hash === 'string' && (/[#&]dfg=g\d+\./.test(hash) || hash.includes('diagram='))) {
    // An open Table-view edit gets the tab switch's Save / Discard prompt first, and the reload runs once it is
    // answered ("Keep editing" stays, with the link left in the address). The reload used to drop the edits (R6).
    const reload = () => window.location.reload();
    if (!pctx.leaveGuard || pctx.leaveGuard(reload)) reload();
    return true;
  }
  const gd = typeof hash === 'string' && hash.match(/[#&]gd=([A-Za-z0-9_-]+)/);
  if (gd) {
    stripAddress();
    void holdUpdateReload(loadDriveRef(gd[1]));   // the address is gone now: an update reload must wait for the open
    return true;
  }
  return false;
}

export async function loadFromURL() {
  // The live-hash listener FIRST, before any boot branch can return. It sat after the Drive `?state=` block,
  // which returns once it has opened its file - so a page that booted through "Open with" never listened, and
  // every later hash Slot loaded into it switched the tab and did nothing. Same shape as the `#new=` early-return
  // bug the day before, one block higher; found in Slot the evening 1.23.5 shipped.
  if (!_newDiagramHashWired) {
    _newDiagramHashWired = true;
    // A diagram arriving mid-Present leaves the presentation first: Present hides the tab bar, so the new tab used to
    // open unseen behind the full-screen view (audit 2026-09-23).
    window.addEventListener('hashchange', () => { if (isPresenting()) exitPresent(); handleLiveHash(window.location.hash); });
  }
  const { sanitizeGraphJSON, normalizeDiagramType, checkVersionWarning, onImport: onImportCallback } = pctx;
  // Google Drive "Open with Diagramforce" / "New" — Drive loads the app with a `?state=` QUERY param
  // (URL-encoded JSON {ids,action,...}). `open` opens the file id (via the #gd= read path); `create`/`new`
  // falls through to the normal new-diagram boot. Live on prod via the Cloud Console Drive UI integration
  // (Documentation/drive/open-with.md).
  const stateRaw = new URLSearchParams(window.location.search).get('state');
  if (stateRaw) {
    stripAddress();
    let st = null; try { st = JSON.parse(stateRaw); } catch (e) { noteError('drive:open-with-state', e); /* malformed → ignore, normal boot */ }
    const action = st && (st.action || 'open');
    if (st && action === 'open' && Array.isArray(st.ids) && st.ids.length) {
      preloadDriveAuth();   // prime GIS NOW (Open-with launch) so the restricted-open modal's "Sign in & open" click isn't popup-blocked by first-load gesture loss
      if (st.userId != null) setLoginHint(st.userId);   // pre-select the launching account in the GIS popup - one click, no account chooser (CR)
      // Drive "Multiple file support": open EVERY selected file as its own tab. Sequential so each
      // lands as a separate tab through the import pipeline; one failure doesn't abort the rest.
      // (Each loadDriveRef does anon read → Picker fallback → restricted-open modal — no gesture needed.)
      for (const id of st.ids) { try { await loadDriveRef(id); } catch (e) { console.error('Diagramforce: Open-with failed for', id, e); } }
      return true;
    }
    return false;   // 'create'/'new' (or unrecognised) → normal empty-app / new-diagram boot
    // (Future: a 'create' New-URL could carry a parent folderId to seed the first Drive save — deferred.)
  }
  const hash = window.location.hash;
  // `#new=<type>` — a fresh diagram of that type, the address the manifest's shortcuts and Slot's right-click
  // use (see newDiagramTypeFromHash). Handled here on boot and, by the listener wired at the top of this
  // function, on every later hashchange, so an address loaded into an already-running editor creates the tab
  // without a reload. The hash is stripped either way, so the same shortcut chosen twice in a row is two changes.
  if (openNewDiagramFromHash(hash)) return true;
  // Google Drive GROUP link (#dfg=g1.<base64url>) — opens every member file as a grouped tab and rebuilds
  // the group. Checked before #gd= (a single file): the payload is the group codec, not a bare file id.
  const dfgMatch = hash.match(/[#&]dfg=(g\d+\.[A-Za-z0-9_-]+)/);
  if (dfgMatch) {
    stripAddress();
    let payload = null;
    try { payload = decodeGroupLink(dfgMatch[1]); }
    catch { showShareLoadError('This Google Drive group link is invalid. Please ask the sender for a new one.'); return false; }
    const opened = await openGroupFromLink(payload);
    if (!opened) showShareLoadError('Could not open this shared group. The diagrams may be private, or the link may be out of date - ask the sender to re-share.');
    return opened;
  }
  // Google Drive reference link (#gd=<fileId>) — short + live. remote-store reads it
  // (zero-sign-in anonymous read, Picker fallback) and funnels through the import pipeline.
  const gdMatch = hash.match(/[#&]gd=([A-Za-z0-9_-]+)/);
  if (gdMatch) {
    stripAddress();
    return loadDriveRef(gdMatch[1]);
  }
  if (!hash || !hash.includes('diagram=')) return false;

  // Versioned codec match (`v1.<base64url>`) takes precedence; falls through
  // to the legacy raw-deflate path for URLs created before this codec landed.
  const verMatch = hash.match(/diagram=v(\d+)\.([A-Za-z0-9_-]+)/);
  const legacyMatch = !verMatch && hash.match(/diagram=([A-Za-z0-9_-]+)/);
  if (!verMatch && !legacyMatch) {
    showShareLoadError('This share link is invalid. Please check that you copied the whole link, or ask the sender for a new one.');
    stripAddress();
    return false;
  }

  try {
    let data;
    if (verMatch) {
      const ver = parseInt(verMatch[1], 10);
      // Every shipped decoder stays alive (forward links from a newer build are the
      // only ones we can't read). v2 is current; v3 is v2 with escaped colliding keys
      // (written only when needed); v1 covers links made before v2.
      if (ver === 3) {
        data = decodeShareV3(`v3.${verMatch[2]}`);
      } else if (ver === 2) {
        data = decodeShareV2(`v2.${verMatch[2]}`);
      } else if (ver === 1) {
        data = decodeShareV1(`v1.${verMatch[2]}`);
      } else {
        showShareLoadError('This share link was created by a newer version of Diagramforce. Please ask the sender to update their link.');
        stripAddress();
        return false;
      }
    } else {
      // Legacy: raw deflate, no preset dictionary, no key minification.
      let base64 = legacyMatch[1].replace(/-/g, '+').replace(/_/g, '/');
      while (base64.length % 4) base64 += '=';
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const json = inflateCapped(bytes);   // decompression-bomb guard, enforced WHILE inflating (share-codec.js)
      data = JSON.parse(json);
    }

    if (!data.graph || !data.type) {
      showShareLoadError('This share link is invalid. Please check that you copied the whole link, or ask the sender for a new one.');
      stripAddress();
      return false;
    }

    // Sanitize graph data from untrusted URL source. `stats` counts what it dropped, for the warning below.
    const stats = { unknownShapes: 0, unknownLinks: 0, danglingLinks: 0 };
    sanitizeGraphJSON(data.graph, { stats });

    // Clear the hash so it doesn't reload on refresh
    stripAddress();

    const savedVer = data.av || null;
    const name = String(data.name || 'Shared Diagram');   // a numeric title (LLM-authored link) broke the tab bar
    const ok = await checkVersionWarning(savedVer, name, data);
    if (!ok) return false;

    // Import the diagram using the existing import handler
    if (onImportCallback) {
      const type = normalizeDiagramType(data.type);
      // A thinned link from a newer release holds the tab's Drive saves (B2 follow-up), carried in as drive meta.
      const hold = newerHoldVersion(stats, data.type, savedVer);
      onImportCallback(name, type, data.graph, data.viewport || null, data.mappingMode, hold ? { driveHoldVersion: hold } : null);
      // The file and paste loads' count-only warning (D9). A share link, the skill's main hand-off, dropped unknown
      // shapes and dangling connectors with no word (review 2026-10-15, XS7-1). A link from a newer release says so
      // and asks for a reload (B2 follow-up).
      showLoadResult('Opened', name, stats, data.type, savedVer, null, { held: !!hold });
      return true;
    }
    return false;
  } catch (err) {
    console.error('SF Diagrams: Failed to load shared diagram:', err);
    showShareLoadError('This share link is invalid. Please check that you copied the whole link, or ask the sender for a new one.');
    stripAddress();
    return false;
  }
}

/** Show a non-blocking error toast for share-URL load failures. */
function showShareLoadError(message, title = "Couldn't load shared diagram") {
  document.querySelector('.df-share-error-modal')?.remove();
  const { footer, close } = buildModal({
    title, // buildModal escapes via textContent
    className: 'df-share-error-modal',
    zIndex: 10001,
    width: '440px',
    showClose: false, // dismiss via OK button / backdrop / Escape
    bodyStyle: 'padding:16px 20px',
    bodyHtml: `<p style="margin:0;color:var(--text-secondary);line-height:1.5">${escHtml(message)}</p>`,
    footerHtml: '<button class="df-modal__btn df-modal__btn--primary" data-action="dismiss">OK</button>',
  });
  footer.style.justifyContent = 'flex-end';
  footer.querySelector('[data-action="dismiss"]').addEventListener('click', close);
}

// (i) pros/cons copy for each link type — surfaces the tradeoffs from the link analysis so users
// pick the right one. Plain data; rendered into a toggle-able panel next to each section label.
const SHARE_INFO = Object.assign(Object.create(null), {
  classic: {
    how: 'The whole diagram is packed into the link itself.',
    pros: ['Opens with no account, even offline', 'Nothing is stored anywhere but the link', 'A frozen snapshot of this exact version'],
    cons: ['Long - some chats / emails / QR codes truncate it', "Can't include images", "Recipients won't see your later edits"],
  },
  drive: {
    how: "A short link to this diagram's file in your Google Drive - it always opens your latest save.",
    pros: ['Short, and a constant length', 'Always up to date - edit freely, the link stays valid', 'You choose who can open it (below)', "Public doesn't require recipient to have Google Account"],
    cons: ['Shares the file from your Google Drive', 'Breaks if you delete the file or stop sharing', 'Invite requires recipient to have Google Account'],
  },
  json: {
    how: 'The whole diagram as plain text, in the same format as a JSON export.',
    pros: ['No size limit, and images come along', 'Pastes straight into Load > Paste, or into an LLM', 'Nothing is stored anywhere'],
    cons: ['Not a link - the recipient needs Diagramforce open to paste it', 'A frozen snapshot of this exact version'],
  },
  // Explains the two share TYPES (Copy vs Collab) the rows below are tagged with - point form, not pros/cons.
  shares: {
    how: 'How each person can use what you shared with them:',
    points: [
      { label: 'Copy', text: 'view-only - they get their own copy to edit; your file stays read-only to them.' },
      { label: 'Collab', text: 'they can edit, and their changes sync back so you both work on the same diagram.' },
    ],
  },
});
function infoPanelHtml(key) {
  const i = SHARE_INFO[key];
  const body = i.points
    ? `<ul class="df-share__info-points">${i.points.map((p) => `<li><strong>${escHtml(p.label)}</strong> - ${escHtml(p.text)}</li>`).join('')}</ul>`
    : `<div class="df-share__info-cols">
        <ul class="df-share__pros" aria-label="Pros">${i.pros.map((p) => `<li>${escHtml(p)}</li>`).join('')}</ul>
        <ul class="df-share__cons" aria-label="Cons">${i.cons.map((c) => `<li>${escHtml(c)}</li>`).join('')}</ul>
      </div>`;
  return `<div class="df-share__info-panel" data-panel="${key}" hidden role="note">
      <p class="df-share__info-how">${escHtml(i.how)}</p>
      ${body}
    </div>`;
}
const INFO_GLYPH = '<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1zm0 12.5a5.5 5.5 0 1 1 0-11 5.5 5.5 0 0 1 0 11zM7.1 6.6h1.8V12H7.1zM8 3.4a1.05 1.05 0 1 1 0 2.1 1.05 1.05 0 0 1 0-2.1z"/></svg>';

/** The active diagram as the single-diagram JSON envelope the JSON export writes and Load > Paste reads - the
 *  Share pane's Copy JSON (1.24.0). Compacted like an export (reconstructed DataObject ports dropped); no group
 *  stamp, so a quick paste never creates a group on the other side. */
function buildDiagramJSONText() {
  const { graph, tabNameCb, diagramTypeCb, mappingModeCb, getTabViewport, activeTabIdCb } = pctx;
  // The viewport is optional, so its read must never sink the envelope: toolbar.init wires the Share button
  // before tabs.init wires these getters, and for an instant during session restore the active-tab lookup can
  // throw - which dropped the whole Diagram JSON section once in ~1400 lane runs.
  let viewport = null;
  try { viewport = getTabViewport && activeTabIdCb ? (getTabViewport(activeTabIdCb()) || null) : null; } catch { viewport = null; }
  const data = buildSingleDiagram(tabNameCb(), diagramTypeCb(), compactGraphForSave(graph.toJSON()), viewport, mappingModeCb ? mappingModeCb() : false, null);
  return JSON.stringify(data, null, 2);
}

/** Copy ANY open tab as that same single-diagram JSON - the tab right-click "Copy JSON", the start of the LLM round
 *  trip (Replace with JSON is the end). Reads the tab's own graph (live for the active tab, stored for the rest), so a
 *  background tab is copied without switching to it. Call from the click itself: the clipboard needs the gesture. */
export function copyTabJSON(tabId) {
  const { getAllTabs, getTabGraph, getTabDiagramType, getTabViewport, getTabMappingMode } = pctx;
  const tab = (getAllTabs ? getAllTabs() : []).find((t) => t.id === tabId);
  const g = tab && getTabGraph ? getTabGraph(tabId) : null;
  if (!tab || !g) { showToast('Nothing to copy.', 'warning'); return Promise.resolve(false); }
  const data = buildSingleDiagram(tab.name, getTabDiagramType ? getTabDiagramType(tabId) : 'architecture', compactGraphForSave(g),
    getTabViewport ? (getTabViewport(tabId) || null) : null, getTabMappingMode ? getTabMappingMode(tabId) : false, null);
  return navigator.clipboard.writeText(JSON.stringify(data, null, 2)).then(
    () => { showToast(`Copied "${tab.name}" as JSON ✓`, 'success'); return true; },
    () => { showToast('Could not copy automatically - use Export diagram to JSON instead.', 'warning'); return false; },
  );
}

function showShareModal(url, opts = {}) {
  document.querySelector('.df-share-modal')?.remove();

  // images can't be URL-shared (too big) — but the Drive link still can (it stores the whole file).
  const isWarning = opts.reason === 'image';
  // Gate the Drive section on a LIVE token (isSignedIn), NOT isDriveConnected: a TIMED-OUT Drive (autosync on,
  // token dead) is "connected" but can't actually use the controls, so it must read like disconnected — the
  // unlock/Sign-in prompt, never the dead controls (and never an auto-popup; see GOTCHAS 2.7c).
  const connected = isDriveConfigured() && isSignedIn();
  const tooLong = !isWarning && typeof url === 'string' && url.length > LONG_URL_WARN;
  const longWarnHtml = tooLong
    ? `<div class="df-share-modal__longwarn" role="alert">
         <p style="margin:0 0 4px;font-weight:600;color:var(--text-primary)">This Diagramforce link is very long (${url.length.toLocaleString()} characters).</p>
         <p style="margin:0;color:var(--text-secondary);font-size:var(--font-size-sm);line-height:1.5">Some chat apps, email clients, and QR codes truncate long URLs.${connected ? ' Use the <strong>Google Drive link</strong> below for a short one,' : ' Sync to Google Drive for a short link,'} or <strong>Save → Export to JSON</strong> and send the file.</p>
       </div>`
    : '';

  // Section 1: the classic (inline) link — OR, for image diagrams (too big for a URL), a note.
  // Pros/cons panel sits between the label and the field; Copy is the primary action.
  const classicSection = `
    <div class="df-share__section">
      <div class="df-share__label">Diagramforce link <button type="button" class="df-share__info-btn" data-info="classic" aria-label="About the Diagramforce link" aria-expanded="false">${INFO_GLYPH}</button></div>
      ${infoPanelHtml('classic')}
      ${isWarning
        ? `<p class="df-share__warn-text" style="margin:0;color:var(--text-secondary);font-size:var(--font-size-sm);line-height:1.5">Diagrams with images are too large for a Diagramforce link.${connected ? ' Use the <strong>Google Drive link</strong> below - it stores the whole diagram, images and all - or <strong>Copy JSON</strong> below.' : ' <strong>Copy JSON</strong> below carries the whole diagram, images included; or sync to Google Drive.'}</p>`
        : `<div class="df-share__row">
             <input type="text" class="df-share-modal__url df-share__field" readonly aria-readonly="true" aria-label="Classic shareable link" spellcheck="false">
             <button type="button" class="df-modal__btn df-modal__btn--primary df-share__copy" data-copy="classic">Copy</button>
           </div>`}
      ${longWarnHtml}
    </div>`;

  // Section 1b: EMBED (1.28.0) - the same link as a read-only view in an iframe, for Confluence, Notion, SharePoint or a
  // blog. Only when the classic link exists: an embed IS that link with `?embed` (js/embed.js).
  const embedSection = isWarning ? '' : `
    <div class="df-share__section">
      <div class="df-share__label">Embed in a page</div>
      <p class="df-share__embed-note">A read-only view of this diagram for Notion, Confluence or SharePoint, or any page that takes an iframe. Viewers can open it in Diagramforce.</p>
      <div class="df-share__row">
        <input type="text" class="df-share__field df-share__embed-field" readonly aria-readonly="true" aria-label="Embed code" spellcheck="false">
        <button type="button" class="df-modal__btn df-share__copy" data-copy="embed">Copy</button>
      </div>
    </div>`;

  // Section 2: the Google Drive link — short + live, with a Public/Invite/Organisation audience pill.
  // Shown only once connected; configured-but-not-connected users get an unlock prompt instead.
  // Organisation auto-scopes to the signed-in user's Workspace domain (no input). Invite (specific
  // people) takes emails. Public needs no field.
  const driveSection = connected
    ? `<div class="df-share__section df-share__drive">
        <div class="df-share__label">Google Drive link <button type="button" class="df-share__info-btn" data-info="drive" aria-label="About the Google Drive link" aria-expanded="false">${INFO_GLYPH}</button></div>
        ${infoPanelHtml('drive')}
        <div class="df-share__pill-row">
          <div class="df-share__pill" role="radiogroup" aria-label="Who can open the Drive link">
            <button type="button" class="df-share__pill-opt is-active" data-scope="anyone" role="radio" aria-checked="true">Public</button>
            <button type="button" class="df-share__pill-opt" data-scope="user" role="radio" aria-checked="false">Invite</button>
            <button type="button" class="df-share__pill-opt" data-scope="domain" role="radio" aria-checked="false">Organisation</button>
          </div>
          <div class="df-share__access-row" hidden>
            <div class="df-share__access" role="radiogroup" aria-label="Access for recipients">
              <button type="button" class="df-share__access-opt is-active" data-access="view" role="radio" aria-checked="true" title="View-only - recipients can open but not change your file; if they edit, it forks to their own copy">Copy</button>
              <button type="button" class="df-share__access-opt" data-access="edit" role="radio" aria-checked="false" title="Editable - recipients edit a copy; their changes come back to you to review">Collaborate</button>
            </div>
          </div>
        </div>
        <p class="df-share__scope-explainer" style="margin:0 0 var(--spacing-sm);color:var(--text-secondary);font-size:var(--font-size-sm);line-height:1.45"></p>
        <div class="df-share__scope-field" data-for="user" hidden>
          <div class="df-share__email-field"><span class="df-share__email-pills"></span><input type="text" class="df-share__emails" placeholder="trailblazer@gmail.com" aria-label="Email addresses"></div>
        </div>
        <div class="df-share__create-row">
          <span class="df-share__create-note" hidden>Sharing link will automatically trigger Google Drive notification email</span>
          <button type="button" class="df-modal__btn df-modal__btn--primary df-share__create">Share link</button>
        </div>
        <div class="df-share__row df-share__gd-result" hidden>
          <input type="text" class="df-share__field df-share__gd-field" readonly aria-label="Google Drive share link" spellcheck="false">
          <button type="button" class="df-modal__btn df-share__copy" data-copy="drive">Copy</button>
        </div>
        <div class="df-share__gd-embed" hidden>
          <p class="df-share__embed-note">Live embed: the page shows the Drive file as it is now, so your edits reach every page that embeds it.</p>
          <div class="df-share__row">
            <input type="text" class="df-share__field df-share__gd-embed-field" readonly aria-label="Live embed code" spellcheck="false">
            <button type="button" class="df-modal__btn df-share__copy" data-copy="gdembed">Copy</button>
          </div>
        </div>
        <div class="df-share__invite-row" hidden>
          <span class="df-share__shared-drive-hint">On the first open, recipients sign in and pick this diagram from "Shared with me" (one-time). Send them the ready-made note so the extra step doesn't read as a broken link.</span>
          <button type="button" class="df-modal__btn df-modal__btn--amber-outline df-share__copy-invite">Copy invite text</button>
        </div>
        <div class="df-share__shared-drive">
          ${pickerBlockedInSlot()
            ? `<span class="df-share__shared-drive-hint" id="df-share-slot-note">${SLOT_PICKER_NOTE} Save to Drive here, then right-click the Diagramforce tab and choose Open in Browser.</span>`
            : '<span class="df-share__shared-drive-hint">Put an editable copy in a team Shared Drive so everyone there can edit it together.</span>'}
          <button type="button" class="df-modal__btn df-modal__btn--amber-outline df-share__add-drive"${pickerBlockedInSlot() ? ' disabled aria-describedby="df-share-slot-note"' : ''}><svg class="df-toolbar__icon" aria-hidden="true"><use href="#icon-gdrive"></use></svg><span class="df-share__add-drive-label">Add to Shared Drive</span></button>
        </div>
        <div class="df-share__status-section">
          <div class="df-share__label">Google Drive shares <button type="button" class="df-share__info-btn" data-info="shares" aria-label="What Copy and Collab mean" aria-expanded="false">${INFO_GLYPH}</button></div>
          ${infoPanelHtml('shares')}
          <div class="df-share__status" role="status"></div>
          <div class="df-share__people" hidden></div>
        </div>
      </div>`
    : isDriveConfigured()
      ? `<div class="df-share__section df-share__unlock">
          <div class="df-share__label">Google Drive link</div>
          <p style="margin:8px 0 14px;color:var(--text-secondary);font-size:var(--font-size-sm);line-height:1.5">Sign in to Google Drive to create a <strong>short, always-up-to-date</strong> share link (public, specific people, or your organisation), put an editable copy in a team <strong>Shared Drive</strong>, and manage who you've shared with.</p>
          <div style="text-align:center"><button type="button" class="df-modal__btn df-modal__btn--accent df-share__connect">Sign in to Google Drive</button></div>
        </div>`
      : '';

  // Section 3: the diagram as JSON - the no-limit sibling of the Diagramforce link (no ~8000-char cap, images come
  // along), for a quick paste into Load & Import > Paste elsewhere, or into an LLM. Rendered in the image-warning
  // variant too: that is the case only JSON serves. Built now so the size can be shown.
  let jsonText = '';
  try { jsonText = buildDiagramJSONText(); } catch (e) { console.warn('Diagramforce: diagram JSON failed', e); }
  const jsonSection = jsonText
    ? `<div class="df-share__section df-share__json">
        <div class="df-share__label">Diagram JSON <button type="button" class="df-share__info-btn" data-info="json" aria-label="About the diagram JSON" aria-expanded="false">${INFO_GLYPH}</button></div>
        ${infoPanelHtml('json')}
        <div class="df-share__row">
          <span class="df-share__shared-drive-hint">The whole diagram as text (${escHtml(formatBytes(new TextEncoder().encode(jsonText).length))}) - paste it into another Diagramforce, an LLM, or a ticket.</span>
          <button type="button" class="df-modal__btn df-modal__btn--primary df-share__copy-json">Copy JSON</button>
        </div>
      </div>`
    : '';

  const { body, close } = buildModal({
    title: 'Share Diagram',
    className: 'df-share-modal',
    origin: document.getElementById('btn-share-url'),   // scale-open from the Share button
    anchor: document.getElementById('btn-share-url'),   // anchored under the Share button (item 5)
    zIndex: 3000, width: '480px',
    bodyStyle: 'padding:var(--spacing-md) var(--spacing-lg)',
    bodyHtml: classicSection + embedSection + driveSection + jsonSection,
    footerHtml: null,
  });

  const urlInput = body.querySelector('.df-share-modal__url');   // null in the image case (no classic link)
  if (urlInput) urlInput.value = url;
  const embedInput = body.querySelector('.df-share__embed-field');
  if (embedInput && url) embedInput.value = embedCode(url, pctx.tabNameCb?.());

  // (i) toggles — reveal/hide the pros/cons panel for a section.
  body.querySelectorAll('.df-share__info-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const panel = body.querySelector(`.df-share__info-panel[data-panel="${btn.dataset.info}"]`);
      const open = panel?.hasAttribute('hidden');
      if (panel) panel.toggleAttribute('hidden', !open);
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
  });

  // Copy buttons (classic + drive) — copy the adjacent field, flash "✓ Copied!".
  const copyFrom = (btn, field) => {
    if (!field?.value) return;
    navigator.clipboard.writeText(field.value).then(() => flashCopied(btn)).catch(() => { field.select(); showToast('Could not copy automatically - press ⌘C / Ctrl+C on the selected link.', 'warning'); });
  };
  body.querySelectorAll('.df-share__copy').forEach((btn) => {
    btn.addEventListener('click', () => copyFrom(btn, body.querySelector(btn.dataset.copy === 'drive' ? '.df-share__gd-field'
      : btn.dataset.copy === 'embed' ? '.df-share__embed-field' : btn.dataset.copy === 'gdembed' ? '.df-share__gd-embed-field'
        : '.df-share-modal__url')));
  });

  // Copy JSON - the text was built when the pane opened; flash like the link buttons.
  const jsonBtn = body.querySelector('.df-share__copy-json');
  jsonBtn?.addEventListener('click', () => {
    navigator.clipboard.writeText(jsonText).then(() => flashCopied(jsonBtn)).catch(() => showToast('Could not copy automatically - use Save > Export instead.', 'warning'));
  });

  // "Sign in to Google Drive" — sign in, then reopen the overlay (now signed-in → the Drive controls render).
  body.querySelector('.df-share__connect')?.addEventListener('click', async (e) => {
    const b = e.currentTarget;
    b.disabled = true; b.textContent = 'Signing in…';
    try { await signIn(); close(); shareAsURL(); }
    catch (err) {
      b.disabled = false; b.textContent = 'Sign in to Google Drive';
      if (!/cancel/i.test(err?.message || '')) showError('Could not sign in to Google Drive: ' + (err.message || 'unknown error'));
    }
  });

  // Drive section: access level (view/edit) + audience pill + Create + the shared-copies list.
  if (connected) {
    const accessOpts = [...body.querySelectorAll('.df-share__access-opt')];
    const accessOf = () => accessOpts.find((o) => o.classList.contains('is-active'))?.dataset.access || 'view';
    const pillOpts = [...body.querySelectorAll('.df-share__pill-opt')];
    const scopeOf = () => pillOpts.find((o) => o.classList.contains('is-active'))?.dataset.scope || 'anyone';
    const gdResult = body.querySelector('.df-share__gd-result');
    const gdField = body.querySelector('.df-share__gd-field');
    const createBtn = body.querySelector('.df-share__create');
    const peopleBox = body.querySelector('.df-share__people');
    const explainer = body.querySelector('.df-share__scope-explainer');
    const accessRow = body.querySelector('.df-share__access-row');
    // The Copy/Collaborate toggle applies to Invite AND Organisation (item 3); Public is always view-only.
    const createNote = body.querySelector('.df-share__create-note');
    const syncScopeFields = () => {
      const scope = scopeOf();
      body.querySelectorAll('.df-share__scope-field').forEach((el) => { el.hidden = el.dataset.for !== scope; });
      if (accessRow) accessRow.hidden = !(scope === 'user' || scope === 'domain');
      // The notification-email note is only true for Invite (specific people get an email); Public / Organisation don't.
      if (createNote) createNote.hidden = scope !== 'user';
    };

    // One plain-language line per option. The view/edit choice now applies to Invite + Organisation. No em-dashes.
    const explainerText = () => {
      const scope = scopeOf();
      if (scope === 'anyone') return 'Anyone with the link can view the latest version. No Google account needed.';
      if (scope === 'domain') {
        return accessOf() === 'edit'
          ? 'Everyone in your Google Workspace organisation gets an editable copy they can change together. Your saves push to it; if someone edits it, you will see it flagged here to review. Your own master stays separate. Drive keeps a version history (Drive menu) so you can roll back.'
          : 'Anyone in your Google Workspace organisation can open and view the latest version - they see your edits on refresh but cannot change your file (it stays view-only). Drive keeps a version history (Drive menu) so you can roll back.';
      }
      return accessOf() === 'edit'
        ? 'People you invite get their own editable copy. Your saves push to their copy; if they edit it too, you will see it flagged here to review. Drive keeps a version history (Drive menu) so you can roll back.'
        : 'People you invite open it signed in with the invited account. They can tweak their own local copy or refresh it to pull your latest, but cannot save changes back to your file.';
    };
    const refreshExplainer = () => { if (explainer) explainer.textContent = explainerText(); };

    // Public is view-only, so reset the Copy/Collaborate toggle to a clean "Copy" default when entering it —
    // otherwise returning to Invite/Organisation would silently show a stale "Collaborate" as if pre-selected.
    const resetAccess = () => accessOpts.forEach((o) => {
      const on = o.dataset.access === 'view'; o.classList.toggle('is-active', on); o.setAttribute('aria-checked', on ? 'true' : 'false');
    });

    const pickScope = (opt) => {
      pillOpts.forEach((o) => { const on = o === opt; o.classList.toggle('is-active', on); o.setAttribute('aria-checked', on ? 'true' : 'false'); });
      if (scopeOf() === 'anyone') resetAccess();
      syncScopeFields();
      refreshExplainer();
      gdResult.hidden = true; createBtn.textContent = 'Share link';   // scope changed → re-create
      const gdEmbed = body.querySelector('.df-share__gd-embed'); if (gdEmbed) gdEmbed.hidden = true;
    };
    // The Copy/Collaborate choice applies to Invite + Organisation; Public links are always view-only.
    // syncScopeFields() first keeps the access-row visibility in step (consistent with pickScope).
    const applyAccess = () => {
      syncScopeFields();
      refreshExplainer();
      gdResult.hidden = true; createBtn.textContent = 'Share link';
      const gdEmbed = body.querySelector('.df-share__gd-embed'); if (gdEmbed) gdEmbed.hidden = true;
    };

    // R8 — the "Sharing" status block: at-a-glance, is THIS diagram shared, with whom, and how. Uses only
    // what the app itself tracks (the copies you shared out + the file you opened from someone), plus a link
    // to Google Drive's own sharing dialog for the authoritative "who has access" (incl. view-only recipients
    // the app can't enumerate). Re-rendered alongside the copies list so it stays in step after Create/Resolve.
    const statusBox = body.querySelector('.df-share__status');
    // `grantsState`: 'live' (grants is the permissions.list answer), 'loading' (asked, not answered yet), 'cached'
    // (not asked: no live token) or 'failed'. Only 'live' may say "Not shared yet" for a master with direct grants.
    const renderShareStatus = (grants = [], grantsState = 'live') => {
      if (!statusBox) return;
      const st = activeShareStatus ? activeShareStatus() : { role: 'local', copies: [], source: null, manageUrl: null };
      // Direct grants = people / the public link you invited DIRECTLY on this master (reader/writer permissions, no
      // copy file). activeShareStatus's role classifier only sees driveCopies + sharedSource, so a master shared
      // ONLY via Invite would read "Not shared yet" while the roster below lists the invitees - the contradiction.
      // Count them here so the summary stays honest.
      const directGrants = (grants || []).filter((g) => g && !g.inherited);
      const grantPeople = directGrants.filter((g) => g.scope !== 'anyone').length;
      const anyoneLink = directGrants.some((g) => g.scope === 'anyone');
      // The status glyph must MATCH the tab glyph for the same role (the user reads one cue in two places). Source it
      // from the same shareGlyphKind() the tab uses: out -> #share_mobile, in -> #share_link, both -> #socialshare.
      const GLYPH_ICON = Object.assign(Object.create(null), { out: 'share_mobile', in: 'share_link', both: 'socialshare' });
      let icon = GLYPH_ICON[shareGlyphKind(st.role)] || '';
      let text = '', manageUrl = '', manageLabel = '';
      if (st.role === 'shared-out') {
        // A Shared Drive copy is a PLACE (many people), not a person, so count drives + people separately and
        // word each correctly (item 7.3 - a Shared-Drive-only share must not read "Shared with 1 person").
        const sd = st.copies.filter((c) => c.kind === 'shared-drive').length;
        const ppl = st.copies.length - sd;
        const parts = [];
        if (ppl) parts.push(`${ppl} ${ppl === 1 ? 'person' : 'people'} as ${ppl === 1 ? 'an editable copy' : 'editable copies'}`);
        if (sd) parts.push(`${sd} team Shared Drive${sd === 1 ? '' : 's'}`);
        text = `<strong>Shared with ${parts.join(' and ') || 'others'}.</strong> Your saves keep ${st.copies.length === 1 ? 'it' : 'them'} up to date; the details are listed below.`;
        if (st.manageUrl) { manageUrl = st.manageUrl; manageLabel = 'Manage'; }
      } else if (st.role === 'shared-in-edit') {
        text = `<strong>You opened this from a shared file you can edit.</strong> Your saves sync back to the owner, so changes here reach other people.`;
        if (st.source?.manageUrl) { manageUrl = st.source.manageUrl; manageLabel = 'View original'; }
      } else if (st.role === 'shared-in-view') {
        // No "View original" button: it only opened the source in Drive's read-only viewer (and could 404 under
        // drive.file). The action a view-only recipient actually wants - pull the owner's latest into their copy - is
        // already offered by the navbar Drive icon's Refresh when the original changes, so this block is text only.
        text = `<strong>You opened this from a view-only shared file.</strong> Your edits save to your own copy only - they do not change the original or reach anyone else.`;
      } else if (st.role === 'shared-drive-master') {
        // The file lives on a team Shared Drive: access is granted by Drive membership, not by you per-file. Point to
        // Drive for the authoritative roster + any access change.
        text = `<strong>On a team Shared Drive.</strong> Everyone with access to this Shared Drive can open and edit this diagram, and their edits reach you too. Membership is managed in Google Drive, not here.`;
        if (st.manageUrl) { manageUrl = st.manageUrl; manageLabel = 'Manage'; }
      } else if (grantPeople || anyoneLink) {
        // Your own master, shared ONLY via direct Invite grants (no editable copies) - the role is 'local' but it IS
        // shared, so don't read "Not shared yet". Glyph = the outgoing one (your edits reach them).
        icon = GLYPH_ICON.out;
        const parts = [];
        if (grantPeople) parts.push(`${grantPeople} ${grantPeople === 1 ? 'person' : 'people'}`);
        if (anyoneLink) parts.push('anyone with the link');
        text = `<strong>Shared with ${parts.join(' and ')}.</strong> They see your latest version; the details are listed below.`;
        if (st.manageUrl) { manageUrl = st.manageUrl; manageLabel = 'Manage'; }
      } else if (grantsState === 'failed') {
        // The live list did not load (offline, an expired token, a 403). "Not shared yet" could be false, and it is
        // the privacy line people act on (review 2026-10-15, B7). Say what is known.
        text = `<strong>Could not load who has access.</strong> Check the sharing in Google Drive before you rely on it.`;
        if (st.manageUrl) { manageUrl = st.manageUrl; manageLabel = 'Manage'; }
      } else if (grantsState !== 'live' && st.outgoingGrants > 0) {
        // The last live count says this master has direct invites or a public link; the list is not in yet.
        icon = GLYPH_ICON.out;
        text = grantsState === 'loading'
          ? `<strong>Shared directly.</strong> Loading who has access...`
          : `<strong>Shared directly.</strong> Google Drive lists who has access.`;
        if (st.manageUrl) { manageUrl = st.manageUrl; manageLabel = 'Manage'; }
      } else {
        text = `<strong>Not shared yet.</strong> Only you can see this diagram. Create a Google Drive link above to share it with others.`;
      }
      // One row: [glyph] [text ............] [Manage button] - the glyph + button are vertically centered to the text.
      const manageBtn = manageUrl
        ? `<a class="df-share__manage-btn" href="${escHtml(manageUrl)}" target="_blank" rel="noopener">${manageLabel} ↗</a>`
        : '';
      statusBox.innerHTML =
        `<div class="df-share__status-row">${icon ? `<svg class="df-share__status-icon" aria-hidden="true"><use href="#${icon}"></use></svg>` : ''}<span class="df-share__status-text">${text}</span>${manageBtn}</div>`;
    };

    // Unified "Google Drive shares" roster: every share is bucketed into EDIT / VIEW / SHARED DRIVE sections (in
    // that order, each shown only if non-empty), so a diagram shared multiple ways shows EACH method. Two sources
    // merge:
    //  - LIVE permissions.list grants (listActiveShareGrants): a DIRECT writer -> Edit, reader/commenter -> View, an
    //    INHERITED Shared-Drive member -> Shared Drive (read-only - you can't revoke Drive-level access from here).
    //  - local copies (activeShareCopies): an editable (Collaborate) copy -> Edit, a published shared-drive copy ->
    //    Shared Drive. (mydrive-backup is a private mirror - skipped.)
    // Each section header carries its own glyph so the glyph matches the explanation (edit / view / shared-drive).
    // Best-effort: a failed permissions.list just omits the grant rows (copies still render).
    // Renders the LOCAL copies immediately (no network wait), then merges the LIVE permissions.list grants when they
    // arrive (best-effort - a blocked/failed/absent token leaves the copies-only view). Never `await`s the grants
    // fetch before painting, so the modal isn't blocked on a slow / popup-gated token call.
    // Each render starts its own permissions.list; only the LATEST may paint. A late answer to an older one (a slow
    // failure after a Revoke's fresh list) wiped the correct roster and status (review R5).
    let sharesGen = 0;
    const renderDriveShares = () => {
      const gen = ++sharesGen;
      if (!peopleBox) { renderShareStatus([], 'cached'); return; }
      const copies = activeShareCopies ? activeShareCopies() : [];
      const roleLabel = (role) => role === 'reader' ? 'Can view' : role === 'commenter' ? 'Can comment' : 'Can edit';
      const paint = (grants, grantsState) => {
      renderShareStatus(grants, grantsState);   // status reflects the live grants too (so direct invites stop reading "Not shared yet")
      const edit = [], view = [], sharedDrive = [];
      for (const g of grants) {
        if (g.inherited) sharedDrive.push({ kind: 'member', permId: g.permissionId, who: g.recipient, sub: roleLabel(g.role) });
        else if (g.role === 'writer') edit.push({ kind: 'grant', permId: g.permissionId, who: g.recipient });
        else view.push({ kind: 'grant', permId: g.permissionId, who: g.recipient });
      }
      for (const c of copies) {
        if (c.kind === 'mydrive-backup') continue;   // private mirror - never a "share"
        const row = { kind: 'copy', fileId: c.fileId, who: c.label, conflict: c.conflict, writeBlocked: c.writeBlocked, shareUrl: c.shareUrl };
        (c.kind === 'shared-drive' ? sharedDrive : edit).push(row);
      }
      const rowHtml = (r) => {
        if (r.kind === 'member') return `
          <div class="df-share__copy-row" data-perm="${escHtml(r.permId || '')}">
            <span class="df-share__copy-label"><span class="df-share__copy-type">${r.sub}</span><span class="df-share__copy-who"> · ${escHtml(r.who)}</span></span>
            <span class="df-share__copy-status" title="Access comes from membership of the team Shared Drive. Change it from Google Drive (the link above), not here.">via Shared Drive</span>
          </div>`;
        if (r.kind === 'grant') return `
          <div class="df-share__copy-row" data-perm="${escHtml(r.permId)}">
            <span class="df-share__copy-label df-share__copy-who">${escHtml(r.who)}</span>
            <span class="df-share__copy-status" title="A direct invite on your diagram - they see your latest at this link.">invite</span>
            <button type="button" class="df-modal__btn df-share__copy-remove" data-revoke title="Revoke this invite - the recipient loses access to your diagram. Your file is not affected and you can re-share any time.">Revoke</button>
          </div>`;
        return `
          <div class="df-share__copy-row${r.conflict || r.writeBlocked ? ' is-conflict' : ''}" data-file="${escHtml(r.fileId)}">
            <span class="df-share__copy-label df-share__copy-who">${escHtml(r.who)}</span>
            ${r.writeBlocked && !r.conflict
              ? '<span class="df-share__copy-status" title="Google Drive no longer lets you save to this copy (for example, your access was changed to view or comment), so your latest does not reach it. Ask for edit access back, or Revoke it.">can\'t update</span>'
              : `<span class="df-share__copy-status" title="${r.conflict ? 'The recipient changed this copy. Resolve it before your next save so you do not overwrite their work.' : 'Your saves keep flowing to this shared copy, so the recipient always has your latest.'}">${r.conflict ? 'edited by recipient' : 'in sync'}</span>`}
            ${r.conflict
              ? '<button type="button" class="df-modal__btn df-share__copy-resolve" data-resolve>Resolve</button>'
              : '<button type="button" class="df-modal__btn df-modal__btn--amber-outline df-share__copy-copy" data-copylink>Copy link</button>'}
            <button type="button" class="df-modal__btn df-share__copy-remove" data-remove title="Revoke this share - the recipients lose access (the copy moves to your Drive trash, recoverable 30 days)">Revoke</button>
          </div>`;
      };
      // No emoji glyphs. Each section carries a Copy/Collab PILL naming the Diagramforce share type: Can edit = Collab
      // (editable, syncs back), Can view = Copy (view-only clone), Shared Drive = Collab too (every member can edit).
      // The (i) by the section title explains the two. Each section is a collapsible bordered table, like the
      // Load > Google Drive groups (chevron in the head toggles `--collapsed`); expanded by default.
      const SECTIONS = [
        { title: 'Can edit', type: 'collab', rows: edit },
        { title: 'Can view', type: 'copy', rows: view },
        { title: 'Shared Drive', type: 'collab', rows: sharedDrive },
      ];
      const typePill = (t) => t ? sharePillHtml(t === 'collab', { sm: true, title: '' }) : '';
      const CHEVRON = '<svg class="df-load-open__chevron" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 4l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      const html = SECTIONS.filter((sec) => sec.rows.length).map((sec) => `
        <div class="df-share__group">
          <div class="df-share__group-head" role="button" tabindex="0" aria-expanded="true">${CHEVRON}${sec.title}${typePill(sec.type)}<span class="df-share__group-count">${sec.rows.length}</span></div>
          <div class="df-share__group-rows">${sec.rows.map(rowHtml).join('')}</div>
        </div>`).join('');
      peopleBox.innerHTML = html;
      peopleBox.hidden = !html;
      // Collapse / expand a section by clicking (or Enter/Space on) its head, like the Load > Drive groups.
      peopleBox.querySelectorAll('.df-share__group-head').forEach((head) => {
        const toggle = () => {
          const grp = head.closest('.df-share__group');
          const collapsed = grp.classList.toggle('df-share__group--collapsed');
          head.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        };
        head.addEventListener('click', toggle);
        head.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
      });
      // Action wiring (delegated on peopleBox). Members have no action (managed in Drive).
      peopleBox.querySelectorAll('[data-revoke]').forEach((btn) => btn.addEventListener('click', async () => {
        const permissionId = btn.closest('[data-perm]')?.dataset.perm;
        const g = grants.find((x) => x.permissionId === permissionId);
        if (!g) return;
        const ok = await confirmModal({
          title: 'Revoke this invite?',
          message: `${g.recipient === 'Anyone with the link' ? 'Anyone with the link' : `"${g.recipient}"`} will lose access to your diagram. Your file is not affected and you can re-share any time.`,
          okLabel: 'Revoke access', cancelLabel: 'Cancel', tone: 'danger',
        });
        if (!ok) return;
        btn.disabled = true;
        try {
          if (await removeGrant(permissionId)) { renderDriveShares(); showToast('Access revoked ✓', 'success'); }
          else { btn.disabled = false; showError('Could not revoke access.'); }
        } catch (e) { btn.disabled = false; showError('Could not revoke access: ' + (e.message || 'unknown error')); }
      }));
      peopleBox.querySelectorAll('[data-resolve]').forEach((btn) => btn.addEventListener('click', async () => {
        const fileId = btn.closest('[data-file]')?.dataset.file;
        if (fileId) { await resolveCopyConflict(fileId); renderDriveShares(); }
      }));
      peopleBox.querySelectorAll('[data-copylink]').forEach((btn) => btn.addEventListener('click', () => {
        const fileId = btn.closest('[data-file]')?.dataset.file;
        const c = copies.find((x) => x.fileId === fileId);
        if (!c) return;
        navigator.clipboard.writeText(c.shareUrl).then(() => flashCopied(btn, 1500))
          .catch(() => showToast('Could not copy automatically.', 'warning'));
      }));
      peopleBox.querySelectorAll('[data-remove]').forEach((btn) => btn.addEventListener('click', async () => {
        const fileId = btn.closest('[data-file]')?.dataset.file;
        const c = copies.find((x) => x.fileId === fileId);
        if (!c) return;
        const ok = await confirmModal({
          title: 'Stop sharing this copy?',
          message: `"${c.label}" will be moved to your Google Drive trash, so the people you shared it with lose access (recoverable for 30 days). Your own diagram is not affected.`,
          okLabel: 'Remove share', cancelLabel: 'Cancel', tone: 'danger',
        });
        if (!ok) return;
        btn.disabled = true;
        try {
          if (await removeShare(fileId)) { renderDriveShares(); showToast('Share removed ✓', 'success'); }
          else { btn.disabled = false; showError('Could not remove the share.'); }
        } catch (e) { btn.disabled = false; showError('Could not remove the share: ' + (e.message || 'unknown error')); }
      }));
      };   // end paint
      const fetchGrants = !!(listActiveShareGrants && isSignedIn());
      paint([], fetchGrants ? 'loading' : 'cached');   // immediate: the local copies (Edit / Shared Drive) - no network wait
      // then merge the live permissions.list grants (Edit / View / Shared-Drive members) when they resolve — but
      // ONLY when a live token already exists. listActiveShareGrants → getToken would otherwise pop Google's
      // account picker just from OPENING the Share Manager (a passive surface): a timed-out Drive must read like
      // disconnected, never auto-popping. The local copies still render; the Drive action buttons sign in on the
      // user's explicit click. (See GOTCHAS 2.7c.) A failed list repaints the status as unknown, never as unshared.
      if (fetchGrants) {
        listActiveShareGrants().then((g) => { if (gen === sharesGen) paint(g || [], 'live'); })
          .catch((e) => { noteError('share:list-grants', e); if (gen === sharesGen) paint([], 'failed'); });
      }
    };

    accessOpts.forEach((opt) => opt.addEventListener('click', () => {
      accessOpts.forEach((o) => { const on = o === opt; o.classList.toggle('is-active', on); o.setAttribute('aria-checked', on ? 'true' : 'false'); });
      applyAccess();
    }));
    pillOpts.forEach((opt) => opt.addEventListener('click', () => pickScope(opt)));

    // Email PILL field (item 9): space / comma / semicolon / Enter (or blur, or a multi-address paste) turns the
    // buffer into a removable pill, so multiple recipients can be added in one go. getEmails() = pills + the live
    // buffer; clearEmails() empties it after an invite (item 8).
    const emailInput = body.querySelector('.df-share__emails');
    const emailPills = body.querySelector('.df-share__email-pills');
    const emailList = [];
    const renderPills = () => {
      emailPills.innerHTML = emailList.map((e, i) => `<span class="df-share__email-pill">${escHtml(e)}<button type="button" class="df-share__email-x" data-i="${i}" aria-label="Remove ${escHtml(e)}">×</button></span>`).join('');
    };
    const addPill = (raw) => {
      const v = String(raw || '').trim().replace(/[,;\s]+$/, '');
      if (v && !emailList.includes(v)) { emailList.push(v); renderPills(); }
    };
    const commitBuffer = () => { const v = emailInput.value.trim(); if (v) { addPill(v); emailInput.value = ''; } };
    const clearEmails = () => { emailList.length = 0; renderPills(); emailInput.value = ''; };
    const getEmails = () => { const buf = emailInput.value.trim(); return [...emailList, ...(buf ? [buf] : [])].filter(Boolean); };
    if (emailInput && emailPills) {
      emailInput.addEventListener('keydown', (e) => {
        if (e.key === ' ' || e.key === ',' || e.key === ';' || e.key === 'Enter') { e.preventDefault(); commitBuffer(); }
        else if (e.key === 'Backspace' && !emailInput.value && emailList.length) { emailList.pop(); renderPills(); }
      });
      emailInput.addEventListener('blur', commitBuffer);
      emailInput.addEventListener('paste', (e) => {
        const text = (e.clipboardData || window.clipboardData)?.getData('text') || '';
        if (/[,;\s]/.test(text)) { e.preventDefault(); text.split(/[\s,;]+/).forEach(addPill); }
      });
      emailPills.addEventListener('click', (e) => { const b = e.target.closest('[data-i]'); if (b) { emailList.splice(Number(b.dataset.i), 1); renderPills(); } });
      body.querySelector('.df-share__email-field')?.addEventListener('click', (e) => { if (e.target.classList.contains('df-share__email-field')) emailInput.focus(); });
    }

    // The last created Drive link (url + scope) - what "Copy invite text" copies a guidance note for.
    let lastShare = null;
    body.querySelector('.df-share__copy-invite')?.addEventListener('click', async () => {
      if (!lastShare) return;
      const name = pctx.tabNameCb ? pctx.tabNameCb() : 'Diagram';
      const msg = inviteText({ name, url: lastShare.url, scope: lastShare.scope });
      try { await navigator.clipboard.writeText(msg); showToast('Invite text copied ✓', 'success'); }
      catch { showError('Clipboard blocked - copy the link field instead.'); }
    });

    // Someone else's file, edited directly (B6): every Drive link action would act on the OWNER's file in your name.
    const ownerOnly = activeShareStatus ? activeShareStatus() : null;
    if (createBtn && ownerOnly && ownerOnly.ownerOnlySharing) {
      createBtn.disabled = true;
      body.querySelectorAll('.df-share__pill-opt, .df-share__access-opt').forEach((o) => { o.disabled = true; });
      const lock = document.createElement('p');
      lock.className = 'df-share__owner-only';
      lock.textContent = ownerOnly.ownerOnlyMessage;
      createBtn.insertAdjacentElement('afterend', lock);
    }

    createBtn.addEventListener('click', async () => {
      const scope = scopeOf();
      const access = (scope === 'user' || scope === 'domain') ? accessOf() : 'view';   // Copy/Collaborate: Invite + Organisation
      const domain = body.querySelector('.df-share__domain')?.value.trim() || '';   // none in UI → auto-resolved from the account
      const emails = getEmails();
      const orig = createBtn.textContent; createBtn.disabled = true; createBtn.textContent = 'Working…';
      try {
        const gdUrl = access === 'edit'
          ? await shareActiveEditable({ scope, emails, domain })   // Collaborate: editable copy for the invited people OR the whole org
          : await shareActiveScoped({ scope, domain, emails });
        gdField.value = gdUrl; gdResult.hidden = false;
        // A PUBLIC link also embeds live (1.28.0): the embed reads the file anonymously on every view. Invite and
        // Organisation links need a signed-in reader, which an embed in someone else's page never has.
        const gdEmbed = body.querySelector('.df-share__gd-embed');
        if (gdEmbed) {
          gdEmbed.hidden = scope !== 'anyone';
          const f = gdEmbed.querySelector('.df-share__gd-embed-field');
          if (f) f.value = embedCode(gdUrl, pctx.tabNameCb?.());
        }
        // A NON-public share needs recipient guidance: under drive.file their FIRST open detours through a
        // sign-in + a one-time "Shared with me" pick, which cold recipients read as a broken link. Surface the
        // ready-to-paste invite note for Invite/Organisation; a Public link opens anonymously, so hide it there.
        lastShare = { url: gdUrl, scope };
        const inviteRow = body.querySelector('.df-share__invite-row');
        if (inviteRow) inviteRow.hidden = !(scope === 'user' || scope === 'domain');
        // Auto-copy the fresh link (item 8) — that's what you want it for. Falls back to select-the-field
        // if the clipboard is blocked (the Copy button stays available either way).
        let copied = false;
        try { await navigator.clipboard.writeText(gdUrl); copied = true; } catch { /* clipboard blocked */ }
        createBtn.textContent = access === 'edit' ? 'Share another' : 'Update link'; createBtn.disabled = false;
        if (copied) showToast('Link created and copied to clipboard ✓', 'success');
        else { gdField.focus(); gdField.select(); }
        clearEmails();   // empty the recipient field so the next person can be invited (item 8)
        renderDriveShares();
      } catch (err) {
        createBtn.textContent = orig; createBtn.disabled = false;
        showError('Could not create the Google Drive link: ' + (err.message || 'unknown error'));
      }
    });

    // Item 3 — "Add to Shared Drive" sits below the link controls and works regardless of the chosen scope:
    // it opens the Google Picker to choose a team Shared Drive folder, copies an editable diagram there, and
    // registers it as a Shared-Drive copy (so it appears in the list above). Mirrors the Save menu action.
    const addDriveBtn = body.querySelector('.df-share__add-drive');
    addDriveBtn?.addEventListener('click', async () => {
      const tabId = pctx.activeTabIdCb ? pctx.activeTabIdCb() : null;
      if (!tabId) return;
      // Swap the LABEL only: setting the button's textContent removed its Drive icon for good (review 2026-10-15, B9).
      const label = addDriveBtn.querySelector('.df-share__add-drive-label') || addDriveBtn;
      const orig = label.textContent; addDriveBtn.disabled = true; label.textContent = 'Choose a folder…';
      try {
        if (await publishTabsToSharedDrive([tabId])) { showToast('Added to a Shared Drive ✓', 'success'); renderDriveShares(); }
      } catch (err) {
        showError('Could not add to a Shared Drive: ' + (err.message || 'unknown error'));
      } finally {
        label.textContent = orig; addDriveBtn.disabled = false;
      }
    });

    applyAccess();
    renderDriveShares();
  }

  setTimeout(() => urlInput?.select(), 50);
}
