// Load manager (CLEANUP S4) — the Load Manager modal (Browser / Drive library / File / Paste-import panes) + its row/expiry/type helpers + the mermaid type map. Reads tctx.modules; imports showSaveManagerModal (save-manager) + renderDriveSignIn (context) - one-way slice edges.
import { buildModal, confirmModal, showError, showToast } from '../feedback.js?v=1.30.3';
import { dedupeSharedInWorkingCopies, isDeviceOnly, listedFileNotOwned } from '../persistence/drive-sync-logic.js?v=1.30.3';
import { SPLIT_CHEVRON_SVG, bindSplitHeads, deviceOnlyChipHtml, driveChipsHtml, groupSelectHtml, refreshSplitTableCounts, setTriStateCheckbox, sharePillHtml, splitTableHeadHtml, storageRowHtml, tabRowChipsHtml } from '../storage-ui.js?v=1.30.3';
import { countDiagramShapes, escHtml, formatBytes, formatRelativeTime, gaugeLevel, isViewForkTab, tabInGroup } from '../util.js?v=1.30.3';
import { btn, renderDriveSignIn, tctx } from './context.js?v=1.30.3';
import { showSaveManagerModal } from './save-manager.js?v=1.30.3';
import { pickerBlockedInSlot, SLOT_PICKER_NOTE } from '../persistence/host-env.js?v=1.30.3';
import { isPresenting, exit as exitPresent } from '../present.js?v=1.30.3';
import { noteError } from '../diagnostics.js?v=1.30.3';

function formatImportSummary({ opened = 0, imported = 0, skipped = 0, templates = 0, templatesSkipped = 0, templatesFull = 0, templatesInvalid = 0 } = {}) {
  const noun = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  // "Import complete" whenever ANYTHING new landed — including templates-only
  // (a template added IS something new, so "Nothing new" would be wrong).
  const head = (opened || imported || templates) ? 'Import complete:' : 'Nothing new to import:';
  const items = [];
  if (opened)           items.push(`${noun(opened, 'diagram')} opened in ${opened === 1 ? 'its tab group' : 'their tab groups'}`);   // a backup's grouped tabs
  if (imported)         items.push(`${noun(imported, 'diagram')} saved`);
  if (skipped)          items.push(`${noun(skipped, 'diagram')} skipped - already opened or saved in this browser`);
  if (templates)        items.push(`${noun(templates, 'template')} saved`);
  if (templatesSkipped) items.push(`${noun(templatesSkipped, 'template')} skipped - already in your stencil`);
  if (templatesFull)    items.push(`${noun(templatesFull, 'template')} not imported - your template library is full`);
  if (templatesInvalid) items.push(`${noun(templatesInvalid, 'template')} skipped - could not be read`);
  const lis = items.map(i => `<li>${i}</li>`).join('');
  return `<strong class="df-import-summary__head">${head}</strong><ul class="df-import-summary__list">${lis}</ul>`;
}

let _loadMgrClose = null;

/** `opts.replace` (the tab menu's "Replace with JSON"): the Replace current tab box starts ticked. */
export function showLoadManagerModal(initialTab = null, importStats = null, opts = {}) {
  const p = tctx.modules.persistence;
  const focusWasInLoad = !!document.activeElement?.closest?.('.df-load-manager-modal');   // read before the old panel's close moves it
  _loadMgrClose?.(); _loadMgrClose = null;                 // release any prior instance's focus trap
  document.querySelector('.df-load-manager-modal')?.remove();
  const driveOn = !!p.isDriveConfigured?.();

  const TABS = [
    { key: 'browser', label: 'Browser', icon: 'open_folder' },
    ...(driveOn ? [{ key: 'drive', label: 'Google Drive', icon: 'icon-gdrive' }] : []),
    { key: 'file', label: 'File', icon: 'upload' },
    { key: 'paste', label: 'Paste', icon: 'paste' },
  ];
  // No explicit tab (the no-arg Load button) defaults to Google Drive when SIGNED IN - a Drive user lands on
  // their cloud library; everyone else lands on Browser. Explicit callers ('paste' / 'browser' / 'drive') win.
  const driveDefault = !!p.isDriveConnected?.() && TABS.some(t => t.key === 'drive');
  let active = TABS.some(t => t.key === initialTab) ? initialTab : (driveDefault ? 'drive' : 'browser');
  const tabBtn = (t) => `<button class="df-load-mgr__tab${t.key === active ? ' is-active' : ''}" role="tab" data-tab="${t.key}" aria-selected="${t.key === active}"><svg class="df-toolbar__icon" aria-hidden="true"><use href="#${t.icon}"></use></svg><span>${escHtml(t.label)}</span></button>`;

  const { body, footer, close } = buildModal({
    title: 'Load',   // the aria-label: anchored managers render no header, so this is what a screen reader hears - the button's name
    className: 'df-load-manager-modal',
    origin: document.getElementById('btn-load'),   // scale-open from the Load button
    anchor: document.getElementById('btn-load'),   // anchored under the Load button (item 5) so the tab row never jumps
    dialogClass: 'df-load-mgr__dialog',
    bodyClass: 'df-modal__row-list',
    bodyHtml: `<div class="df-load-mgr__tabs" role="tablist">${TABS.map(tabBtn).join('')}</div><div class="df-load-mgr__pane"></div>`,
    footerHtml: '<span></span>',
  });
  _loadMgrClose = () => { _loadMgrClose = null; close(); };
  const pane = body.querySelector('.df-load-mgr__pane');
  const keptStats = importStats;   // for the modal's life: a reconcile re-render of Browser shows the summary again
  // The Replace current tab box, shared by Paste and File: the same decision in both, so switching between them keeps it.
  const replaceState = { on: !!opts.replace };

  const select = (key) => {
    active = key;
    body.querySelectorAll('.df-load-mgr__tab').forEach(b => {
      const on = b.dataset.tab === key; b.classList.toggle('is-active', on); b.setAttribute('aria-selected', String(on));
    });
    footer.innerHTML = '';
    pane.innerHTML = '';
    const ctx = { pane, footer, close, replaceState };
    if (key === 'browser') renderBrowserLoadPane(ctx, importStats);
    else if (key === 'drive') renderDriveLoadPane(ctx);
    else if (key === 'file') renderFileLoadPane(ctx);
    else if (key === 'paste') renderPasteLoadPane(ctx);
    importStats = null;   // the import summary shows only on the first Browser render
  };
  body.querySelectorAll('.df-load-mgr__tab').forEach(b => b.addEventListener('click', () => select(b.dataset.tab)));
  select(active);
  // A bundle import started in the Load panel (Paste's Load, a File pick) reopened it here with its summary. The old
  // panel's close sent focus to the Load button, outside this panel, where the next Enter toggled the panel shut and
  // lost the summary (review D11). The File route closes the old panel before it reads, so focus is on that button
  // already. Focus the summary instead: a screen reader reads it, and Enter there does nothing.
  // Safari does not focus a clicked button, so there focus rests on <body> instead (no focus anywhere useful).
  const ae = document.activeElement;
  if (keptStats && (focusWasInLoad || !ae || ae === document.body || ae === document.getElementById('btn-load'))) {
    const summary = pane.querySelector('.df-import-summary');
    if (summary) summary.tabIndex = -1;
    (summary || body.querySelector('.df-load-mgr__tab.is-active'))?.focus({ preventScroll: true });
  }

  // Heal stale/missing per-tab Drive links against the user's real owned files BEFORE the chips can mislead, so
  // the Browser tab's "My Drive"/"Shared Drive" and the Drive tab's "This browser" both agree with reality (the
  // chip-honesty fix). One network round-trip; re-render the active pane ONLY when the reconcile actually changed
  // a tab - re-rendering unconditionally re-fetched + flashed the Drive pane every open (the "loads twice" flicker).
  // Only the panes that SHOW chips re-render: re-rendering Paste or File wiped what the user had pasted while the
  // listing ran, and the Browser pane lost its import summary (review D12).
  if (driveOn && p.isDriveConnected?.() && p.reconcileTabDriveLinks) {
    p.reconcileTabDriveLinks().then((changed) => {
      if (!changed || !document.body.contains(pane) || (active !== 'browser' && active !== 'drive')) return;
      if (active === 'browser' && pane.querySelector('.df-import-summary')) importStats = keptStats;
      // The re-render removes whatever had focus in the pane (the summary, a row), and focus fell to <body> (S8-11).
      const hadFocus = pane.contains(document.activeElement);
      select(active);
      if (hadFocus) {
        const summary = pane.querySelector('.df-import-summary');
        if (summary) summary.tabIndex = -1;
        (summary || body.querySelector('.df-load-mgr__tab.is-active'))?.focus({ preventScroll: true });
      }
    }).catch(() => { /* offline → keep optimistic chips */ });
  }
}

// Closes the Load Manager (used by the per-row Load buttons in buildLoadItem + the advisory links).
export function hideLoadModal() { _loadMgrClose?.(); }

// Legacy entry points → the Load Manager on the matching tab (keeps persistence callbacks + New-Diagram wiring).
export function showLoadModal(importStats = null) { showLoadManagerModal('browser', importStats); }
export function showDriveLibraryModal() { if (tctx.modules.persistence.isDriveConfigured?.()) showLoadManagerModal('drive'); }
export function showPasteImportModal(opts = {}) { showLoadManagerModal('paste', null, opts); }

// --- Load Manager: Browser pane (reopen a closed diagram from the named-saves shelf) ---

/** Browser storage-pressure gauge HTML (item #3) — uses the existing getStorageFootprint / STORAGE_WARNING_BYTES.
 *  Returns '' when the footprint is unknown (Private mode throws) or empty. Only width:% is inlined; labels escaped. */
function storagePressureHtml() {
  let used = 0;
  try { used = tctx.modules.persistence.getStorageFootprint?.() || 0; } catch { return ''; }
  if (!(used > 0)) return '';
  const warn = tctx.modules.persistence.STORAGE_WARNING_BYTES || 4_000_000;
  const level = gaugeLevel(used, warn);
  const pct = Math.min(100, Math.round((used / warn) * 100));
  const hint = level === 'ok' ? ''
    : '<p class="df-load-gauge__hint">Browser storage is filling up - export or delete saved diagrams to free space.</p>';
  // Itemise the total so it reconciles with the rows below (the session blob / templates / settings are real
  // bytes the delete lists can't free) - same subline as the Close & Delete gauge.
  let breakdown = '';
  try {
    const bd = tctx.modules.persistence.getStorageBreakdown?.();
    if (bd) breakdown = `<div class="df-load-gauge__caption" style="font-size:var(--font-size-xs);color:var(--text-muted)"><span>Diagrams ${escHtml(formatBytes(bd.diagrams))} · My Templates ${escHtml(formatBytes(bd.templates))} · App data ${escHtml(formatBytes(bd.app))}</span></div>`;
  } catch { /* gauge stays total-only */ }
  return `<div class="df-load-gauge df-load-gauge--${level}">
      <div class="df-load-gauge__caption"><span>Browser storage</span><span>${escHtml(formatBytes(used))} used</span></div>
      <div class="df-load-gauge__track"><div class="df-load-gauge__fill" style="width:${pct}%"></div></div>
      ${breakdown}
      ${hint}
    </div>`;
}

function renderBrowserLoadPane({ pane, footer }, importStats) {
  const driveOn = !!tctx.modules.persistence.isDriveConfigured?.();
  // Open session tabs (non-empty), computed up front so the advisory copy and the footer "Close & Delete"
  // button stay in lockstep: the affordance — and the line pointing at it — appear whenever there's anything
  // to manage (closed archives OR open tabs), never dangling.
  const typeLabel = (type) => (tctx.modules.tabs.DIAGRAM_TYPES?.[type]?.short) || 'Architecture';
  const groupById = new Map((tctx.modules.tabs.getGroups?.() || []).map((g) => [g.id, g]));
  const openTabs = (tctx.modules.tabs.getAllTabs() || [])
    .map((t) => ({ ...t, shapes: countDiagramShapes(tctx.modules.tabs.getTabGraphJSON(t.id)?.cells) }))
    .filter((t) => t.shapes > 0);
  // A closed archive that is ALSO open as a tab (linked by browserSaveName, e.g. right after you Load it) is the
  // SAME diagram - show it ONCE in the open section below, not duplicated as a "closed" archive (new #2: loading
  // an archive used to list it in both the closed AND open lists, as if the load wasn't recognised).
  const openSaveNames = new Set(openTabs.map((t) => t.browserSaveName).filter(Boolean));
  const saves = (tctx.modules.persistence.getNamedSaves() || []).filter((s) => !openSaveNames.has(s.name));
  const hasArchives = !!(saves && saves.length);
  const hasContent = hasArchives || openTabs.length > 0;

  // Transient import summary (green) — only right after a bundle import reopened us on this tab. Any count that
  // formatImportSummary has a line for shows it: a backup whose every diagram reopened in its group has only `opened`
  // (review S8-4). Listed, not Object.values, so a non-count field on the stats can never trigger it.
  const IMPORT_COUNTS = ['opened', 'imported', 'skipped', 'templates', 'templatesSkipped', 'templatesFull', 'templatesInvalid'];
  if (importStats && IMPORT_COUNTS.some((k) => importStats[k] > 0)) {
    const summary = document.createElement('div');
    summary.className = 'df-modal__advisory df-modal__advisory--success df-import-summary';
    summary.innerHTML = formatImportSummary(importStats);
    pane.appendChild(summary);
  }

  // Plain intro hint (NOT the yellow .df-modal__advisory block) - reads like the Google Drive tab's top line.
  // Three inline links: "delete" → the Close & Delete browser-storage hub; "Google Drive" + "back up" → the
  // Save & Export manager (where Save-to-Drive and the JSON "Back up now" both live). The Google Drive clause is
  // shown only when Drive is configured for this origin (on a Drive-dark prod build it's dropped, leaving a clean
  // "...free up space, or back up to JSON.").
  const advisory = document.createElement('p');
  advisory.className = 'df-drive-save-modal__hint';
  // Says what the code does (Q10, Q11, XQ1): closing keeps a diagram unless the close dialog's Discard is chosen, and
  // the only automatic clearing is evictRedundantArchives, which sheds copies already synced to Drive and never a
  // browser-only save ("Browser saves never expire", backlog/decisions.md).
  const delLink = '<button type="button" class="df-modal__advisory-link df-load__manage-link">Delete</button>';
  const driveLink = '<button type="button" class="df-modal__advisory-link df-load__drive-link">Google Drive</button>';
  const backupLink = '<button type="button" class="df-modal__advisory-link df-load__export-link">back up</button>';
  advisory.innerHTML = 'Your diagrams are auto-saved in this browser, and closing a tab keeps its diagram here unless you choose Discard. '
    + (driveOn ? 'When space runs low, the app clears only copies already synced to Google Drive. ' : 'The app never clears them for you. ')
    // The browser, not the app, can still erase site data (limits/gotchas-storage-tabs.md 8.2): this is why to back up.
    + 'Your browser can still clear them after a few weeks without a visit, or when you clear browsing data. '
    + `${delLink} the ones you don't need to free up space, ${driveOn ? `sync all to ${driveLink} to keep them for good, or ` : 'or '}${backupLink} to JSON.`;
  advisory.querySelector('.df-load__manage-link')?.addEventListener('click', () => { hideLoadModal(); tctx.modules.tabs.showCloseTabsModal?.(); });
  advisory.querySelector('.df-load__export-link')?.addEventListener('click', () => { hideLoadModal(); showSaveManagerModal(); });
  advisory.querySelector('.df-load__drive-link')?.addEventListener('click', () => { hideLoadModal(); showSaveManagerModal(); });
  pane.appendChild(advisory);

  // Browser storage-pressure gauge (item #3) — built from the existing footprint/ceiling helpers so the user
  // can see how full this browser's store is (it's what evicts the list above under pressure).
  const gaugeHtml = storagePressureHtml();
  if (gaugeHtml) { const g = document.createElement('div'); g.innerHTML = gaugeHtml; pane.appendChild(g.firstElementChild); }

  // 1) CLOSED diagrams — the named-saves archive (reopen / delete). Shown first, with the bulk footer.
  if (hasArchives) {
    // Item 3 + review fix: the "Select all" bar FLOATS above the Closed table as a controls strip (a sibling, not
    // inside the collapsible rows) - so collapsing the table no longer hides the select-all. Mirrors Close & Delete.
    const header = document.createElement('div');
    header.className = 'df-modal__list-header df-split-table__controls';
    header.innerHTML = `<label class="df-modal__select-all"><input type="checkbox" class="df-modal__check-all"> Select all</label>`;
    pane.appendChild(header);
    const box = document.createElement('div');
    box.className = 'df-split-table df-modal__list-box';   // collapsible table (item 3), expanded by default
    box.innerHTML = splitTableHeadHtml('Closed in this browser', saves.length);
    const rows = document.createElement('div');
    rows.className = 'df-split-table__rows';
    for (const save of saves) rows.appendChild(buildLoadItem(save));
    box.appendChild(rows);
    bindSplitHeads(box);
    pane.appendChild(box);

    // 6.4: no per-row delete + no bulk "Delete Selected" here — deleting browser-stored diagrams (open tabs AND
    // closed archives) now lives in ONE place, the Close & Delete overlay, reached from the advisory link above
    // (no footer button - the footer holds only Load Selected).
    footer.innerHTML = `<button class="df-modal__btn df-modal__btn--accent df-modal__action-btn" style="margin-left:auto" disabled>Load Selected</button>`;
    const checkAll = header.querySelector('.df-modal__check-all');
    const loadBtn = footer.querySelector('.df-modal__action-btn');
    const rowChecks = () => [...pane.querySelectorAll('.df-modal__row-check')];
    const refresh = (expand = false) => {
      const cs = rowChecks(); const checked = cs.filter(c => c.checked).length;
      loadBtn.disabled = checked === 0; setTriStateCheckbox(checkAll, checked, cs.length);
      // item 1: the Closed table's header count flips to "selected/total"; Select all also re-opens it if collapsed.
      refreshSplitTableCounts(pane, '.df-modal__row-check', { expand });
    };
    checkAll.addEventListener('change', () => { rowChecks().forEach(c => { c.checked = checkAll.checked; }); refresh(true); });
    pane.addEventListener('change', (e) => { if (e.target.matches('.df-modal__row-check')) refresh(); });
    loadBtn.addEventListener('click', async () => {
      const sel = rowChecks().filter(c => c.checked);
      // Coalesce the version notice: loading several old-version saves at once prompts ONCE per version (item 3).
      tctx.modules.persistence.beginVersionWarningBatch?.();
      try {
        // `=== true`: 'focused' brought an already-open tab forward, which is not this save's tab.
        for (const chk of sel) { if ((await tctx.modules.persistence.loadNamedSave(chk.dataset.saveKey)) === true) tagActiveBrowserSave(chk.dataset.saveName); }
      } finally { tctx.modules.persistence.endVersionWarningBatch?.(); }
      hideLoadModal();
    });
    refresh();
  }
  // (No archives → no footer: the footer was cleared on pane switch, and Close & Delete now lives in the
  // advisory link above, so there's nothing footer-worthy when the Browser tab holds only open diagrams.)

  // 2) OPEN diagrams — the current session tabs (auto-kept in this browser). Listed AFTER the archive so the
  // Browser tab matches the Save Manager's "This browser" chips and is never confusingly empty when you have
  // work. These are already open, so the action is "Go to tab" (switch), not "Load". Non-empty only (mirrors
  // the Save Manager); the active tab shows a disabled "Current". (typeLabel / groupById / openTabs are computed
  // at the top of this function so the footer above can gate on openTabs.)
  if (openTabs.length) {
    const grp = document.createElement('div');
    grp.className = 'df-split-table df-modal__list-box is-collapsed';   // collapsible table, collapsed by default (#5, item 3)
    grp.innerHTML = splitTableHeadHtml('Opened in this browser', openTabs.length);
    const box = document.createElement('div');
    box.className = 'df-split-table__rows';
    for (const t of openTabs) {
      const rel = formatRelativeTime(t.lastModifiedAt || t.lastSavedAt);
      const tmp = document.createElement('template');
      tmp.innerHTML = storageRowHtml({
        active: t.isActive,   // active row → "current" pill + highlight (shared with the Save Manager)
        diagramType: t.diagramType, typeTitle: typeLabel(t.diagramType),
        name: t.name,
        groupBadge: tctx.modules.tabs.groupBadgeHtml?.(t.groupId ? groupById.get(t.groupId) : null) || '',   // group badge (item 11)
        count: t.shapes,
        metaLeft: tabRowChipsHtml(t, { driveOn }),   // shared: chips + Copy/Collab pill from t.driveCopies (bug #4 fixed once, everywhere)
        metaRight: rel ? `Edited ${rel}` : '',   // right-aligned edit time, mirroring the Save Manager rows
        // Already-open diagrams: Current / Go to tab are brand-orange WIRE (transparent); the action isn't a load.
        trailing: `<button class="df-modal__btn df-modal__btn--amber-outline df-load-open__go" data-id="${escHtml(t.id)}"${t.isActive ? ' disabled' : ''}>${t.isActive ? 'Current' : 'Go to tab'}</button>`,
      }).trim();
      const row = tmp.content.firstElementChild;
      row.querySelector('.df-load-open__go')?.addEventListener('click', () => { hideLoadModal(); tctx.modules.tabs.switchTab?.(t.id); });
      box.appendChild(row);
    }
    grp.appendChild(box);
    bindSplitHeads(grp);
    pane.appendChild(grp);
  }

  // 3) Truly empty (nothing closed AND no non-empty open tab) — only on a fresh blank canvas.
  if (!hasContent) {
    const empty = document.createElement('p');
    empty.className = 'df-modal__empty';
    empty.textContent = 'No diagrams in this browser yet. Add some shapes and your diagrams appear here.';
    pane.appendChild(empty);
  }
}

// --- Load Manager: Google Drive pane ("Your Google Drive Diagrams" library) ---
function renderDriveLoadPane({ pane, footer, close }) {
  const p = tctx.modules.persistence;
  // Inside Slot the Picker cannot sign in: the door stays in place, disabled, and says why, instead of closing Load
  // for a toast that sent the user back to Load (Slot's review, 2026-10-15).
  const pickerBlocked = pickerBlockedInSlot();   // false in a Slot that says the Picker works (window.slot.picker)
  const slotNote = pickerBlocked ? ` <span id="df-drive-picker-slot-note">${SLOT_PICKER_NOTE} Open the file from this account's Drive tab instead: right-click it, then Open with &gt; Diagramforce.</span>` : '';
  pane.innerHTML = `
    <p class="df-drive-save-modal__hint">Your Google Drive diagrams, plus ones shared to you (marked <strong>Shared File</strong>). Open them on any device. Delete moves a diagram to Drive trash for 30 days; only the owner can remove a file shared to you.</p>
    <div class="df-drive-library__body"><p style="padding:18px;text-align:center;color:var(--text-secondary)">Loading…</p></div>
    <div class="df-drive-library__more">
      <p class="df-drive-library__more-hint">Looking for a diagram that isn't listed - one you added to Drive yourself, or that lives on a team Shared Drive?${slotNote}</p>
      <button class="df-modal__btn df-modal__btn--accent df-drive-library__picker"${pickerBlocked ? ' disabled aria-describedby="df-drive-picker-slot-note"' : ''}><svg class="df-toolbar__icon" aria-hidden="true"><use href="#icon-gdrive"></use></svg>Search Google Drive</button>
    </div>`;
  footer.innerHTML = '<button class="df-modal__btn df-modal__btn--danger-outline df-drive-library__delete" style="margin-right:auto" disabled>Delete Selected</button><button class="df-modal__btn df-modal__btn--amber-outline df-drive-library__load" disabled>Load Selected</button>';
  const deleteBtn = footer.querySelector('.df-drive-library__delete');
  const loadBtn = footer.querySelector('.df-drive-library__load');
  const bodyBox = pane.querySelector('.df-drive-library__body');
  const status = (html) => { bodyBox.innerHTML = `<p style="padding:18px;text-align:center;color:var(--text-secondary)">${html}</p>`; deleteBtn.disabled = true; loadBtn.disabled = true; };
  // Item 8: search the whole Drive (incl. files added manually / on Shared Drives) via the Google Picker. The
  // library list above only shows the app's own .dgf masters; the picker reaches anything the user can open.
  // `data-handoff`: this close hands off to the Google Picker, so New Diagram must not re-offer itself over it. It does
  // once the Picker flow ends with no tab (cancelled, sign-in failed), or the user was left on a tab-less canvas (R10).
  pane.querySelector('.df-drive-library__picker')?.addEventListener('click', () => {
    const mgr = pane.closest('.df-load-manager-modal');
    if (mgr) mgr.dataset.handoff = 'picker';
    close();
    Promise.resolve(p.openFromDrive?.()).finally(() => tctx.modules.tabs.reofferIfStranded?.());
  });

  // Chips parity with the Save Manager: a Drive file that's also OPEN locally shows its full storage chips; one
  // that isn't shows "My Drive ✓" with the browser chip off. Map open tabs by their linked Drive fileId.
  // Key open tabs by their linked Drive id - an OWN master by driveFileId, a Shared File by sharedSource.fileId
  // (item 3.4b: a shared file open in a tab has NO driveFileId, so it was missed here and its row wrongly read
  // "This browser" OFF while Load -> Browser showed it ON. Now both panes agree).
  const openByDrive = new Map((tctx.modules.tabs.getAllTabs() || [])
    .filter((t) => t.driveFileId || t.driveSharedSource?.fileId)
    .map((t) => [t.driveFileId || t.driveSharedSource.fileId, t]));
  const groupById = new Map((tctx.modules.tabs.getGroups?.() || []).map((g) => [g.id, g]));

  const rowHtml = (f) => {
    const type = f.appProperties?.dfType;
    const typeLabel = (tctx.modules.tabs.DIAGRAM_TYPES?.[type]?.short) || '';
    const shapes = f.appProperties?.dfShapes != null ? Number(f.appProperties.dfShapes) : null;
    const rel = formatRelativeTime(Date.parse(f.modifiedTime));
    const ot = openByDrive.get(f.id);
    // A file shared TO me (I'm not the owner) leaks into this list under drive.file. It is NOT in My Drive, so
    // show a "Shared File" chip instead of a green "My Drive" (item 8.1), and mark it so delete skips it (the
    // recipient can't trash a file they don't own - that's the 403). Open tabs keep their own Shared-File-model
    // chips. The "Shared with you" section adds who shared it + the access type (writer = Collaborate, reader = a
    // View / Copy share) from the capabilities + sharingUser/owners fields.
    // A working copy is an OWNED master that IS the recipient's editable copy of a shared-in file (the de-dup above
    // collapsed it + hid the original). It gets the shared-in treatment (Shared File chip + Copy/Collab pill) but,
    // being yours, keeps the plain Load button.
    const workingCopy = f._sharedInWorkingCopy;
    const notOwned = listedFileNotOwned(f);   // incl. a fresh invite with ownedByMe unset (C10)
    // canEdit drives the Copy/Collab pill: for a working copy it's the SHARE's access (view=Copy, edit=Collab), NOT
    // your ownership of the copy; for a real not-owned file it's your write capability on it.
    const canEdit = workingCopy ? workingCopy.canEdit : !!(f.capabilities && f.capabilities.canEdit);
    const sharedIn = notOwned || !!workingCopy;
    // `driveId` is set only for files that live on a team Shared Drive. Such a file is the ACTUAL Shared-Drive copy
    // (often a near-duplicate of your My-Drive source master) - badge IT "Shared Drive", and rebuild a clean chipT
    // so it isn't also mislabeled "My Drive" from an open tab's own fileId (#1).
    const onSharedDrive = !!f.driveId;
    const chipT = onSharedDrive ? { driveSharedCopies: 0 }
      : ot || (workingCopy ? { driveFileId: f.id, driveSharedSource: { fileId: '_src', canEdit } }   // owned + linked = My Drive + Shared File chips
        : notOwned ? { driveSharedSource: { fileId: f.id, canEdit } }
          : { driveFileId: f.id });
    // A file shared TO you: who shared it + the access type (writer = Collaborate, reader = Copy) now live as a
    // pill on the top row + a "shared by X" tooltip on the Shared File chip, so the old dedicated third row is
    // gone (the row is two-line like every other). The chips drop the irrelevant "My Drive" (it is not in your
    // Drive) so "This browser" + "Shared File" carry the real status.
    const who = notOwned ? (f.sharingUser?.emailAddress || f.sharingUser?.displayName
      || f.owners?.[0]?.emailAddress || f.owners?.[0]?.displayName || 'someone') : '';
    // Copy/Collaborate pill marks the access level at a glance. It sits in the BOTTOM chip row right after the
    // "Shared File" chip (item 6) - the access type belongs with the Shared-File state, not up by the title - sized
    // to match that row (df-share-pill--sm).
    const sharePill = sharedIn ? sharePillHtml(canEdit, { sm: true, workingCopy: !!workingCopy }) : '';
    const groupBadge = (ot && ot.groupId ? (tctx.modules.tabs.groupBadgeHtml?.(groupById.get(ot.groupId)) || '') : '');
    const cloneBtn = `<button class="df-modal__btn df-modal__btn--amber-outline df-drive-library__clone" data-id="${escHtml(f.id)}" data-name="${escHtml(f.name)}"${canEdit ? '' : ' data-copy="1"'} title="Save your own independent copy in My Drive - it becomes your file (refreshable from the original; your edits don't sync back to the owner)">Clone</button>`;
    // data-can-edit carries the list's KNOWN Collab status (the "Collab" pill) into the open so the recipient's
    // tab share glyph appears immediately - even if the fresh ownership probe returns canEdit=null (Drive omits
    // capabilities right after a grant), which previously left the glyph hidden until the first edit (#3).
    // Mode C: an OWNED fork carries dfSharedFrom - thread it into the open so the refresh-only sharedSource is rebuilt
    // (Refresh-from-original survives a close+re-open), without re-classifying the fork as a shared-in tab.
    const forkAttrs = (!notOwned && f.appProperties?.dfSharedFrom)
      ? ` data-shared-from="${escHtml(f.appProperties.dfSharedFrom)}"` : '';
    const loadBtn = `<button class="df-modal__btn df-modal__btn--accent df-drive-library__open" data-id="${escHtml(f.id)}" data-name="${escHtml(f.name)}"${notOwned ? ' data-shared="1"' : ''}${notOwned && canEdit ? ' data-can-edit="1"' : ''}${onSharedDrive ? ` data-drive-id="${escHtml(f.driveId)}"` : ''}${forkAttrs}>Load</button>`;
    // Mode C: a VIEW (Copy) share now opens with Load - it creates nothing on open and forks to your own
    // "(changed)" My-Drive copy the moment you edit it, so an explicit Clone is no longer needed. A Collaborate
    // share offers Load + a fork-now Clone; owned files + working copies offer the plain Load.
    const trailing = notOwned && canEdit
      ? `<div class="df-drive-library__actions">${loadBtn}${cloneBtn}</div>`
      : loadBtn;
    return storageRowHtml({
      checkbox: `<input type="checkbox" class="df-modal__row-check df-drive-library__check" data-id="${escHtml(f.id)}" data-name="${escHtml(f.name)}"${notOwned ? ' data-shared="1"' : ''}${notOwned && canEdit ? ' data-can-edit="1"' : ''}${onSharedDrive ? ` data-drive-id="${escHtml(f.driveId)}"` : ''}${forkAttrs}>`,
      diagramType: type || '', typeTitle: typeLabel, name: f.name.replace(/\.dgf$/i, ''),
      groupBadge,
      count: Number.isFinite(shapes) ? shapes : null,
      metaLeft: `<span class="df-save-mgr__chips">${driveChipsHtml(chipT, { driveOn: true, browserOn: !!ot, browserTitle: ot ? undefined : 'Not open in this browser right now', sharedFile: notOwned, onSharedDrive, hasMyDriveBackup: !!(ot && ot.driveHasMyDriveBackup), hideSharedCopies: true, sharedFileTitle: notOwned ? `Shared by ${who} - ${canEdit ? 'you can edit (Collab)' : 'view-only (Copy)'}` : undefined })}${sharePill}</span>`,
      metaRight: rel ? `Edited ${escHtml(rel)}` : 'in your Drive',
      trailing,
    });
  };

  const confirmDelete = async (ids, oneName) => {
    // Open tabs on these files close with the delete (C3): left open, a tab is unlinked and re-created on the next sync.
    const tabsApi = tctx.modules.tabs;
    const holders = new Map(ids.map((id) => [id, (tabsApi.getAllTabs() || []).filter((t) => t.driveFileId === id).map((t) => t.id)]));
    const openN = [...holders.values()].reduce((sum, a) => sum + a.length, 0);
    const ok = await confirmModal({
      title: ids.length === 1 ? 'Delete from Google Drive?' : `Delete ${ids.length} diagrams?`,
      message: `${ids.length === 1 ? `"${(oneName || '').replace(/\.dgf$/i, '')}" moves` : `${ids.length} diagrams move`} to Drive trash, recoverable for 30 days. Copies you shared out are not affected.${openN ? ` ${openN === 1 ? 'Its open tab closes' : `${openN} open tabs close`} too.` : ''}`,
      okLabel: 'Move to trash', cancelLabel: 'Cancel', tone: 'danger',
    });
    if (!ok) return;
    let n = 0;
    // Only a real trash counts: a shared file stays with its owner ('unlinked'), and 'failed' changed nothing.
    for (const id of ids) {
      if (await p.deleteDiagramFromDrive(id) !== 'trashed') continue;
      p.forgetArchivesForDriveFile?.(id); n++;
      for (const tid of holders.get(id) || []) tabsApi.closeDeletedTab?.(tid);
    }
    if (n) showToast(`Moved ${n} diagram${n === 1 ? '' : 's'} to Drive trash ✓`, 'success');
    render();
  };

  const render = async () => {
    status('Loading…');
    // Passive surface → gate on a LIVE token (`isSignedIn` = tokenValid, a PURE check — no getToken, so it can't
    // pop Google's picker OR briefly flash it). Not signed in (incl. a TIMED-OUT red Drive) → the shared explicit
    // Sign-in, consistent with Version history / Compare; only the button click authenticates.
    if (!p.isSignedIn?.()) { renderDriveSignIn(bodyBox, 'Sign in to Google Drive to see your saved diagrams.', render); return; }
    let files;
    try { files = await p.listMyDiagrams(); }
    catch (e) {
      // Say WHY and keep it for Help > Copy diagnostics: a bare "Could not load" (2026-10-05: Google answered every
      // listing with a 500 for many minutes, then recovered) left nothing to diagnose from. The reason is Drive's own
      // "<status> <message>", so a Google-side outage reads as one.
      noteError('drive:library', e);
      const why = String(e?.message || '').slice(0, 200);
      bodyBox.innerHTML = `<p style="padding:18px;text-align:center;color:var(--text-secondary)">Could not load your Drive diagrams.${why ? `<br><span class="df-drive-library__why" style="font-size:var(--font-size-xs)">Google Drive said: ${escHtml(why)}</span><br>` : ' '}<button class="df-modal__btn df-drive-library__retry">Retry</button></p>`;
      bodyBox.querySelector('.df-drive-library__retry')?.addEventListener('click', render);
      return;
    }
    // Hide files that aren't diagrams the user works on directly, so they don't read as a phantom second row:
    //  - My-Drive BACKUP mirrors (dfBackupOf) - the auto-kept copy of a Shared-Drive / direct-edit file.
    //  - recipient-editable SHARE copies (dfEditShareOf) - the copy a Collaborate share hands to the recipient; its
    //    surface is the Share Manager + the Review flow, not the library (screen 3). For copies created BEFORE that
    //    stamp, also drop any open tab's tracked edit-share copy fileId (cross-ref via getAllTabs().driveCopies).
    const _openTabs = tctx.modules.tabs.getAllTabs() || [];
    const _editShareIds = new Set();
    for (const t of _openTabs) for (const c of (t.driveCopies || [])) if (c && c.kind === 'edit-share' && c.fileId) _editShareIds.add(c.fileId);
    files = files.filter(f => !(f.appProperties && (f.appProperties.dfBackupOf || f.appProperties.dfEditShareOf)) && !_editShareIds.has(f.id));
    // Collapse a shared-in diagram (recipient's own working-copy master + the original) to ONE row: drop the original,
    // tag the surviving master `_sharedInWorkingCopy` so it re-homes under "Shared with you". Pure helper (unit-tested).
    files = dedupeSharedInWorkingCopies(files, _openTabs);
    if (!files.length) { status('No diagrams in your Google Drive yet. Save a diagram to Drive (or turn on auto-sync) and it appears here.'); return; }
    // Select-all + a "Select Tab Group" picklist (item #4): a Drive file's group is the group of its matching
    // open tab (via openByDrive). The picklist self-hides when there are no named groups.
    const groupPick = groupSelectHtml(tctx.modules.tabs.getGroups?.() || []);
    // Split into your own files vs files shared TO you (item 8). A "Shared with you" section reads as an invite
    // list - you can open them but not delete them (only the owner can). When there are no shared files, it's just
    // the single list as before (no redundant "Your Google Drive" header).
    // A working-copy-of-a-share is OWNED but belongs under "Shared with you" (it IS a shared-in diagram).
    const mine = files.filter(f => !listedFileNotOwned(f) && !f._sharedInWorkingCopy);
    const shared = files.filter(f => listedFileNotOwned(f) || f._sharedInWorkingCopy);
    // Item 2: each section is its OWN bordered, collapsible TABLE (like Load Browser's groups) - a header band with
    // a chevron + count capping its own rows - not two soft sub-sections sharing one box. Uncollapsed by default.
    const groupTable = (label, files) =>
      `<div class="df-modal__list-box df-drive-library__group"><div class="df-drive-library__section" role="button" tabindex="0">${SPLIT_CHEVRON_SVG}<span>${escHtml(label)}</span><span class="df-drive-library__section-count">${files.length}</span></div><div class="df-drive-library__group-rows">${files.map(rowHtml).join('')}</div></div>`;
    // The global Select-all + group-pick bar sits ABOVE both tables (it spans the whole multi-select).
    const controls = `<div class="df-modal__list-header df-drive-library__controls"><label class="df-modal__select-all"><input type="checkbox" class="df-drive-library__all"> Select all</label>${groupPick}</div>`;
    // Both present → two labelled, collapsible tables. Mine-only → a single flat table (no redundant header).
    // Shared-only → one "Shared with you" table.
    let tables;
    if (mine.length && shared.length) tables = groupTable('Your Google Drive', mine) + groupTable('Shared with you', shared);
    else if (mine.length) tables = `<div class="df-modal__list-box">${mine.map(rowHtml).join('')}</div>`;
    else tables = groupTable('Shared with you', shared);
    bodyBox.innerHTML = controls + tables;
    bodyBox.querySelectorAll('.df-drive-library__group .df-drive-library__section').forEach((h) => {
      const grp = h.closest('.df-drive-library__group');
      const tg = () => grp.classList.toggle('df-drive-library__group--collapsed');
      h.addEventListener('click', tg);
      h.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); tg(); } });
    });
    const checks = [...bodyBox.querySelectorAll('.df-drive-library__check')];
    const groupOfFile = (id) => openByDrive.get(id)?.groupId || null;
    // The Drive-library select-all is deliberately NON-tri-state (only gates the buttons; never shows an
    // indeterminate dash) — do not route it through setTriStateCheckbox to "unify" it. Its section headers also
    // use their own `.df-drive-library__section` markup (not `.df-split-table__head`), so bindSplitHeads/
    // splitTableHeadHtml intentionally skip it too; only the chevron SVG is shared (SPLIT_CHEVRON_SVG).
    const refresh = () => { const any = checks.some(c => c.checked); deleteBtn.disabled = !any; loadBtn.disabled = !any; };
    bodyBox.querySelector('.df-drive-library__all')?.addEventListener('change', (e) => { checks.forEach(c => { c.checked = e.target.checked; }); refresh(); });
    const groupSel = bodyBox.querySelector('.df-group-select');
    groupSel?.addEventListener('change', () => {
      const chosen = groupSel.value;
      if (chosen) checks.forEach(c => { c.checked = tabInGroup(groupOfFile(c.dataset.id), chosen); });
      groupSel.value = '';   // snap back to the placeholder (it's a picker, not a filter state)
      refresh();
    });
    checks.forEach(c => c.addEventListener('change', refresh));
    // Disabled while it opens: a second click opened the same file in a second tab (C2).
    bodyBox.querySelectorAll('.df-drive-library__open').forEach(btn => btn.addEventListener('click', async () => { if (btn.disabled) return; btn.disabled = true; if (await p.openDriveDiagram(btn.dataset.id, btn.dataset.name, btn.dataset.shared !== '1', { knownCanEdit: btn.dataset.canEdit === '1', driveId: btn.dataset.driveId || null, sharedFrom: btn.dataset.sharedFrom || null })) close(); else btn.disabled = false; }));
    // Clone a shared file into the user's own Drive as an editable copy, then close (it opens as a new tab) (item 2).
    bodyBox.querySelectorAll('.df-drive-library__clone').forEach(btn => btn.addEventListener('click', async () => {
      btn.disabled = true;
      try { if (await p.cloneSharedToMyDrive?.(btn.dataset.id, btn.dataset.name)) close(); else btn.disabled = false; }
      catch { btn.disabled = false; }
    }));
  };
  deleteBtn.addEventListener('click', () => {
    const sel = [...bodyBox.querySelectorAll('.df-drive-library__check:checked')];
    // A file shared TO you can't be moved to trash by you (only its owner can - that's the 403). Trash only the
    // files you own; warn about any shared ones in the selection. Pass the single owned name so the confirm
    // dialog shows it (the missing-filename bug: confirmDelete was called with no name).
    const owned = sel.filter(c => c.dataset.shared !== '1');
    const sharedN = sel.length - owned.length;
    if (sharedN && !owned.length) {
      showToast(`Files shared to you can't be deleted here - only the owner can remove them.`, 'info');
      return;
    }
    if (sharedN) showToast(`${sharedN} shared file${sharedN === 1 ? '' : 's'} skipped - only the owner can delete.`, 'info');
    const ids = owned.map(c => c.dataset.id);
    if (ids.length) confirmDelete(ids, owned.length === 1 ? owned[0].dataset.name : null);
  });
  loadBtn.addEventListener('click', async () => {
    const sel = [...bodyBox.querySelectorAll('.df-drive-library__check:checked')];
    if (!sel.length) return;
    loadBtn.disabled = true;
    let opened = 0;
    // Coalesce the version notice across the batch (item 3) - one prompt per old version, not per file.
    p.beginVersionWarningBatch?.();
    try {
      for (const c of sel) { if (await p.openDriveDiagram(c.dataset.id, c.dataset.name, c.dataset.shared !== '1', { knownCanEdit: c.dataset.canEdit === '1', driveId: c.dataset.driveId || null, sharedFrom: c.dataset.sharedFrom || null })) opened++; }
    } finally { p.endVersionWarningBatch?.(); }
    if (opened) close(); else loadBtn.disabled = false;
  });
  render();
}

/** What a dropped or picked file may be. Mirrors the `accept` on the Load modal's file input, so the picker and
 *  a drop refuse exactly the same things - a file the picker greys out must not sneak in past a drop. */
const OPENABLE_EXTENSIONS = new Set(['dgf', 'json', 'xml', 'flow-meta.xml', 'mmd', 'mermaid', 'txt', 'sql']);
// The View menu's checkbox glyph (box + tick, the same SVG as its toggle items), for a `.df-check` label: it follows
// a real, invisible <input type="checkbox">, which keeps native keyboard, focus and `change` handling.
const CHECK_GLYPH = '<svg class="df-toolbar__checkbox df-check__box" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="2" width="12" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="1.5"/><path class="df-toolbar__checkbox-tick" d="M4.5 8l2.5 2.5 5-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

/**
 * Open ONE dropped or picked file as a new tab. The single path both the Load modal's drop zone and the
 * window-wide drop use, so a file behaves identically however it arrived.
 *
 * @param {File} f
 * @param {Function} [close] - closes the Load modal when the file came from there; omitted for a window drop.
 */
export async function openDroppedFile(f, close) {
  const file = await readOpenableFile(f);
  if (!file) return;
  const { text, base } = file;
  close?.();   // close first; loadJSONText handles single/bundle/templates (a bundle reopens the Browser tab with a summary)
  // The SAME content-detect chain as the Paste pane, in the same order - a file is just a paste that arrived
  // by another door, and the two routes diverging is exactly how a saved Connect response or a retrieved
  // ObjectSourceTargetMap .xml (whose extension passes readOpenableFile's gate) used to die in loadJSONText's
  // JSON.parse with the parser's own complaint, while the identical bytes pasted fine. Detect by CONTENT, not
  // extension - a Tooling response is a .json like any other, and the user may well have renamed the file.
  const P = tctx.modules.persistence;
  if (P.isFlowSourceText?.(text)) await P.loadFlowSource(text, base);
  else if (P.looksLikeMappingJson?.(text)) await P.loadDataCloudMapping(text, base);
  else if (P.looksLikeDataGraphJson?.(text)) await P.loadDataGraph(text, base);
  else if (P.looksLikeRoleQueryJson?.(text)) await P.loadRoleHierarchy(text, base);
  else if (P.looksLikeObjectsQueryJson?.(text)) await P.loadObjectsSource(text, base);
  else if (P.looksLikeContextJson?.(text)) await P.loadContextDefinition(text, base);
  else if (P.looksLikeTransformJson?.(text)) await P.loadDataTransform(text, base);
  else if (P.looksLikeAgentJson?.(text)) await P.loadAgentMap(text, base);
  else if (P.looksLikeInsightJson?.(text)) await P.loadInsightLineage(text, base);
  else if (P.looksLikeLatencyJson?.(text)) await P.loadLatencyTimeline(text, null);
  else if (P.looksLikeSemanticModelJson?.(text)) await P.loadSemanticModel(text, null);
  else if (P.looksLikeSqlText?.(text)) await P.loadSqlQuery(text, base);
  else if (looksLikeJson(text)) {
    // Gated as the Paste box gates it (review D8): a JSON that is no diagram says so, instead of the Compatibility
    // Warning its missing appVersion raised first, then "No graph data found".
    const d = P.describePastedJSON(text);
    if (d.ok) await P.loadJSONText(text, base);
    else showError(`Could not open "${f.name}": ${d.error}`);
  }
  else if (isMermaidText(text)) tctx.modules.mermaidImport.importMermaidText(text, { name: base });
  else showError(notOpenable(f.name));
}

/** The Paste chain's last two steps, shared with the file route: JSON is anything that starts with { or [, and
 *  everything else is Mermaid or nothing this app opens. */
const looksLikeJson = (text) => /^\s*[{[]/.test(text);
const isMermaidText = (text) => !!tctx.modules.mermaidImport?.validateMermaid(text)?.ok;
const notOpenable = (name) => `Could not open "${name}": it is not a Diagramforce diagram, Salesforce metadata this app reads, a SQL query, or Mermaid source.`;

/** One of the six Salesforce formats the Paste chain routes before Diagramforce JSON (they are JSON or XML too). */
function isSalesforceText(text) {
  const P = tctx.modules.persistence;
  return !!(P.isFlowSourceText?.(text) || P.looksLikeMappingJson?.(text) || P.looksLikeDataGraphJson?.(text) || P.looksLikeRoleQueryJson?.(text)
    || P.looksLikeObjectsQueryJson?.(text) || P.looksLikeContextJson?.(text) || P.looksLikeTransformJson?.(text) || P.looksLikeAgentJson?.(text)
    || P.looksLikeInsightJson?.(text) || P.looksLikeLatencyJson?.(text) || P.looksLikeSemanticModelJson?.(text));
}

/** The File tab with Replace current tab ticked: the picked file replaces the open tab's content, as a paste does,
 *  instead of opening a new tab. Only a Diagramforce diagram can; anything else is refused with the
 *  reason, and the modal stays open so the box can be unticked. */
async function replaceFromFile(f, close) {
  const file = await readOpenableFile(f);
  if (!file) return;
  const P = tctx.modules.persistence;
  if (isSalesforceText(file.text)) { showError(notReplaceable('Salesforce metadata')); return; }
  if (P.looksLikeSqlText?.(file.text)) { showError(notReplaceable('a SQL query')); return; }
  if (!looksLikeJson(file.text)) { showError(isMermaidText(file.text) ? notReplaceable('Mermaid') : notOpenable(f.name)); return; }
  const blocker = replaceBlocker(P.describePastedJSON(file.text), tctx.modules.tabs.getReplaceTarget?.());
  if (blocker) { showError(blocker); return; }
  if (await P.replaceActiveWithJSONText(file.text)) close?.();
}

/** Why a Diagramforce document cannot replace `target` (getReplaceTarget: the active tab, or null when it is empty),
 *  or null when it can. `d` is describePastedJSON's result. The Paste pane shows it beside its disabled button, the
 *  File tab as an error. A tab's type is fixed when it is made; a document that names no type takes the tab's. */
function replaceBlocker(d, target) {
  if (!target) return 'Replace needs an open diagram with content.';
  if (!d.ok) return d.error;
  if (!d.single) return `Replace takes a single diagram, not a bundle or a templates file. ${UNTICK}`;
  if (d.typed && d.diagramType !== target.diagramType) {
    return `Replace needs the open tab's type, ${typeLabelFor(target.diagramType)}, and this diagram is ${typeLabelFor(d.diagramType)}. ${UNTICK}`;
  }
  return null;
}
/** Replace takes only Diagramforce JSON: what the box says about anything else it recognised (`what`). */
const notReplaceable = (what) => `Replace works with a Diagramforce diagram, and this is ${what}. ${UNTICK}`;
const UNTICK = 'Untick Replace current tab to open it in a new tab.';

/** The Replace current tab box: the SAME control, wording and place (footer, left) in Paste and File. A box set before
 *  acting, so Load stays one step. The tab's name follows on one line, cut short when long (full name on hover),
 *  because the modal covers the tab bar. */
function replaceToggleHtml(target, on) {
  return `<label class="df-load-replace df-check" title="Replace &quot;${escHtml(target.name)}&quot; instead of opening a new tab">`
    + `<input type="checkbox" class="df-load-replace__cb df-check__input"${on ? ' checked' : ''}>${CHECK_GLYPH}`
    + `<span class="df-load-replace__text">Replace current tab:</span><span class="df-load-replace__name">${escHtml(target.name)}</span></label>`;
}

/** Refuse by extension, then read. Returns { text, base } (base = the file name without its compound extension,
 *  the new tab's fallback title), or null after telling the user why not. */
async function readOpenableFile(f) {
  if (!f) return null;
  // EXTENSION FIRST, before the file is even read. Everything downstream assumes text, so dropping a PNG got as
  // far as JSON.parse and surfaced the parser's own complaint about the file's magic bytes:
  //   Failed to load "datamodel.png": Unexpected token '<?>', "<?>PNG   "... is not valid JSON
  // which describes the failure in terms of a parser the reader never invoked. The extension is the cheapest
  // signal available and it is enough to say the useful thing instead: what this app opens, and what they
  // dropped. A file with NO extension still goes through - the callers' content check is the real authority, and
  // an export saved without a suffix is a fair thing to drop.
  const ext = (/\.(flow-meta\.xml|[a-z0-9]+)$/i.exec(f.name) || [])[1]?.toLowerCase() || '';
  if (ext && !OPENABLE_EXTENSIONS.has(ext)) {
    showError(`Diagramforce cannot open .${ext} files. Drop a Diagramforce .dgf or .json export, `
      + 'Salesforce metadata as .xml or .json, a SQL query (.sql), or Mermaid source (.mmd).');
    return null;
  }
  let text;
  try { text = await f.text(); } catch { showError('Could not read that file.'); return null; }
  // Strip the whole compound extension so "Move_Opp_to_Quote.flow-meta.xml" titles the tab
  // "Move_Opp_to_Quote", not "Move_Opp_to_Quote.flow-meta".
  return { text, base: f.name.replace(/\.(flow-meta\.xml|dgf|json|xml|mmd|mermaid|txt|sql)$/i, '') };
}

// --- Drop a file anywhere on the app window ---------------------------------------------------------------
// A shortcut for Load, and the discoverable gesture: the Load modal has had a drop zone since it shipped, but
// you have to open the modal to find it, so dropping a diagram on the app did nothing at all.
//
// The whole design problem is that this app is FULL of internal drag and drop - stencil shapes and templates
// onto the canvas, tabs into the tab bar and the tray, Gantt bars, org rows, field rows, table rows. A naive
// window-level handler would swallow all of them. The signal that separates them is `dataTransfer.types`:
// an OS file drag always carries `'Files'`, and every internal drag carries its own `application/sf-diagrams-*`
// type instead. So this reacts to a file drag ONLY, and is otherwise inert.
let _fileDropWired = false;
export function initWindowFileDrop() {
  if (_fileDropWired) return;
  _fileDropWired = true;

  const isFileDrag = (e) => {
    const t = e.dataTransfer?.types;
    return !!t && (Array.from(t).includes('Files'));
  };
  // The Load modal's own zone keeps its behaviour - it is more specific, and it shows its own hover state.
  const inOwnZone = (e) => !!(e.target instanceof Element && e.target.closest('.df-load-file'));

  let overlay = null;
  // dragenter/dragleave fire on every child boundary crossing, so a boolean would flicker the overlay off the
  // moment the cursor passed over a card. Counting enters and leaves is the standard fix.
  let depth = 0;
  const show = () => {
    if (overlay) return;
    overlay = document.createElement('div');
    overlay.className = 'df-file-drop-overlay';
    overlay.setAttribute('role', 'presentation');
    overlay.innerHTML = '<div class="df-file-drop-overlay__card">'
      + '<svg class="df-file-drop-overlay__icon" aria-hidden="true"><use href="#upload"></use></svg>'
      + '<p class="df-file-drop-overlay__title">Drop to open</p>'
      + '<p class="df-file-drop-overlay__sub">Diagramforce .dgf or .json, Salesforce metadata, or Mermaid</p></div>';
    document.body.appendChild(overlay);
  };
  const hide = () => { depth = 0; overlay?.remove(); overlay = null; };

  window.addEventListener('dragenter', (e) => {
    if (!isFileDrag(e) || inOwnZone(e)) return;
    depth++;
    show();
  });
  window.addEventListener('dragleave', (e) => {
    if (!isFileDrag(e)) return;
    if (--depth <= 0) hide();
  });
  // Without preventDefault on dragover the browser NAVIGATES to the dropped file, replacing the app - and any
  // unsaved work with it. This is the listener that actually enables dropping.
  window.addEventListener('dragover', (e) => {
    if (!isFileDrag(e) || inOwnZone(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('drop', (e) => {
    if (!isFileDrag(e) || inOwnZone(e)) { hide(); return; }
    e.preventDefault();
    hide();
    if (isPresenting()) exitPresent();   // the new tab must be visible - Present hides the tab bar (audit 2026-09-23)
    const files = e.dataTransfer?.files;
    // One diagram per drop. Multiple files would each want a tab and a version prompt, and a half-applied batch
    // is worse than a clear refusal - the Load modal is the place to open several.
    if (files && files.length > 1) {
      showError('Drop one file at a time, or use Load to open several.');
      return;
    }
    openDroppedFile(files?.[0]);
  });
}

// --- Load Manager: File pane (open a .dgf / .json export by drop or picker) ---
function renderFileLoadPane({ pane, footer, close, replaceState }) {
  pane.innerHTML = `
    <div class="df-load-file" tabindex="0" role="button" aria-label="Choose a file or drop it here">
      <svg class="df-load-file__icon" aria-hidden="true"><use href="#upload"></use></svg>
      <p class="df-load-file__title">Drop a diagram file here, or click to choose</p>
      <p class="df-load-file__sub">A Diagramforce <strong>.dgf</strong> or <strong>.json</strong> export - single diagram, group bundle, or templates.<br>Or Salesforce metadata: a Flow (<strong>.flow-meta.xml</strong> or its Tooling API JSON), Data 360 mappings, a Data 360 data graph, a role hierarchy query result, a FieldDefinition query result for objects, Data 360 DMO metadata, a context definition, a Data 360 batch transform, Agentforce agents (a query result or an agent's metadata file), or a Data 360 semantic model.<br>Or a SQL query: a <strong>.sql</strong> file. Or Mermaid source: a <strong>.mmd</strong> file.</p>
      <input type="file" class="df-load-file__input" accept=".dgf,.json,.xml,.mmd,.mermaid,.txt,.sql,application/json,text/xml" hidden>
    </div>`;
  // Replace current tab (only while the open tab has content): the picked file replaces its content in place.
  const target = tctx.modules.tabs.getReplaceTarget?.();
  footer.innerHTML = target ? replaceToggleHtml(target, replaceState.on) : '<span class="df-load-mgr__foot-hint">Files load into a new tab.</span>';
  const zone = pane.querySelector('.df-load-file');
  const input = pane.querySelector('.df-load-file__input');
  const replaceCb = footer.querySelector('.df-load-replace__cb');
  const title = pane.querySelector('.df-load-file__title');
  const syncTitle = () => {
    title.textContent = replaceCb?.checked ? 'Drop a diagram file to replace the current tab, or click to choose' : 'Drop a diagram file here, or click to choose';
  };
  replaceCb?.addEventListener('change', () => { replaceState.on = replaceCb.checked; syncTitle(); });
  syncTitle();
  const onFiles = async (files) => {
    await (replaceCb?.checked ? replaceFromFile(files?.[0], close) : openDroppedFile(files?.[0], close));
    input.value = '';   // picking the same file again (after unticking Replace, say) must fire `change` again
  };
  zone.addEventListener('click', () => input.click());
  zone.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
  input.addEventListener('change', () => onFiles(input.files));
  ['dragenter', 'dragover'].forEach(ev => zone.addEventListener(ev, (e) => { e.preventDefault(); zone.classList.add('is-drag'); }));
  ['dragleave', 'dragend'].forEach(ev => zone.addEventListener(ev, () => zone.classList.remove('is-drag')));
  zone.addEventListener('drop', (e) => { e.preventDefault(); zone.classList.remove('is-drag'); onFiles(e.dataTransfer?.files); });
}

// --- Load Manager: Paste pane (auto-detect Diagramforce JSON vs Mermaid) ---
function renderPasteLoadPane({ pane, footer, close, replaceState }) {
  pane.innerHTML = `
    <div class="df-paste-modal">
      <p style="margin:0 0 var(--spacing-sm);color:var(--text-secondary);font-size:var(--font-size-sm);line-height:1.5">Paste Diagramforce JSON, Salesforce metadata, or Mermaid code - the format is detected automatically:</p>
      <textarea class="df-paste-modal__input" spellcheck="false" rows="9"
        placeholder='{ "diagramType": "architecture", "graph": { "cells": [ ... ] } }&#10;&#10;OR&#10;&#10;flowchart TD&#10;  A[Start] --> B[Decision]'></textarea>
      <p class="df-paste-modal__status" style="margin:var(--spacing-sm) 0 0;min-height:1.4em;color:var(--text-secondary);font-size:var(--font-size-sm);line-height:1.5"></p>
      <div class="df-paste-modal__formats">
        <div class="df-paste-modal__fmt" data-fmt="json">
          <button type="button" class="df-paste-modal__fmt-head" aria-expanded="false">
            <span class="df-paste-modal__fmt-title">Diagramforce JSON</span>
            <span class="df-paste-modal__fmt-lead">An export, or LLM-authored</span>
            <svg class="df-paste-modal__fmt-chev" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 L6 8 L9 4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </button>
          <div class="df-paste-modal__fmt-detected" aria-live="polite"></div>
          <div class="df-paste-modal__fmt-body" hidden>
            <div class="df-paste-modal__fmt-sub">A diagram exported via <strong>Save &rarr; Export to JSON</strong>, or generated with the <a href="https://github.com/MateuszDabrowski/diagramforce/blob/main/DIAGRAM_JSON_SPEC.md" target="_blank" rel="noopener" class="df-paste-modal__fmt-anchor">Diagramforce LLM Spec</a>.</div>
            <div class="df-paste-modal__fmt-how"><strong>How to get it.</strong> Hand that spec to an LLM along with what you want drawn, and paste back what it returns. A <code>.dgf</code> or <code>.json</code> file does the same thing on the <strong>File</strong> tab - or drop it anywhere on the app.</div>
            <div class="df-paste-modal__fmt-how"><strong>Updating a diagram?</strong> Right-click its tab and choose <strong>Copy JSON</strong>, have the LLM edit it, then right-click the tab again and choose <strong>Replace with JSON</strong>, or tick <strong>Replace current tab</strong> below. The tab keeps its name and its file in Google Drive, and Undo brings the old version back. A file from the LLM works the same way on the <strong>File</strong> tab.</div>
          </div>
        </div>
        <div class="df-paste-modal__fmt" data-fmt="flow">
          <button type="button" class="df-paste-modal__fmt-head" aria-expanded="false">
            <span class="df-paste-modal__fmt-title">Salesforce Flow</span>
            <span class="df-paste-modal__fmt-lead">Tooling API response, or .flow-meta.xml</span>
            <svg class="df-paste-modal__fmt-chev" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 L6 8 L9 4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </button>
          <div class="df-paste-modal__fmt-detected" aria-live="polite"></div>
          <div class="df-paste-modal__fmt-body" hidden>
            <div class="df-paste-modal__fmt-sub">Becomes a Flow diagram - element cards, decision outcomes, fault and Go To paths - beside a card of the flow's own facts and one listing its formulas, templates and choices.</div>
            <div class="df-paste-modal__fmt-how"><strong>How to get it.</strong> One <strong>GET</strong> request. Use the Salesforce CLI if you have it; if not, or your org blocks it, <a href="https://workbench.developerforce.com" target="_blank" rel="noopener">Workbench</a> signs in with your normal browser login (SSO included) and needs nothing installed - <strong>utilities &rarr; REST Explorer</strong>, press Execute, copy the whole response.
              <code class="df-paste-modal__url">/services/data/v64.0/tooling/sobjects/Flow/301...</code>
              <span class="df-paste-modal__fmt-note">The <code>301...</code> id is in the URL when you open the flow in <strong>Setup &rarr; Flows</strong>. Use your org's newest API version - an older one silently omits anything added since. A <code>.flow-meta.xml</code> from <code>sf project retrieve</code> works too: paste its contents, or drop the file on the app.</span>
            </div>
          </div>
        </div>
        <div class="df-paste-modal__fmt" data-fmt="dcmapping">
          <button type="button" class="df-paste-modal__fmt-head" aria-expanded="false">
            <span class="df-paste-modal__fmt-title">Data 360 mappings</span>
            <span class="df-paste-modal__fmt-lead">Connect response, or ObjectSourceTargetMap</span>
            <svg class="df-paste-modal__fmt-chev" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 L6 8 L9 4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </button>
          <div class="df-paste-modal__fmt-detected" aria-live="polite"></div>
          <div class="df-paste-modal__fmt-body" hidden>
            <div class="df-paste-modal__fmt-sub">Becomes a Data Mapping diagram, laid out in Data Stream / Data Lake / Data Model layers with a connector per mapped field.</div>
            <div class="df-paste-modal__fmt-how"><strong>How to get it.</strong> One <strong>GET</strong> request. Use the Salesforce CLI if you have it; if not, or your org blocks it, <a href="https://workbench.developerforce.com" target="_blank" rel="noopener">Workbench</a> signs in with your normal browser login (SSO included) and needs nothing installed - <strong>utilities &rarr; REST Explorer</strong>, press Execute, copy the whole response.
              <code class="df-paste-modal__url">/services/data/v64.0/ssot/data-model-object-mappings?dmoDeveloperName=ssot__Individual__dlm</code>
              <span class="df-paste-modal__fmt-note">One data model object per request, which is also what keeps the diagram a readable size. <strong>Formulas and filters are not in this response</strong> - no Salesforce API exposes them.
              <br><br>To get those, retrieve the metadata instead - <code>sf project retrieve start -m "ObjectSourceTargetMap:*"</code> - and paste <strong>one</strong> <code>.objectSourceTargetMap-meta.xml</code> file's contents. That works on its own: a single file draws its own source and target objects with every field pair, plus the formulas and filters the GET cannot give you.</span>
            </div>
          </div>
        </div>
        <div class="df-paste-modal__fmt" data-fmt="datagraph">
          <button type="button" class="df-paste-modal__fmt-head" aria-expanded="false">
            <span class="df-paste-modal__fmt-title">Data 360 data graph</span>
            <span class="df-paste-modal__fmt-lead">Definition, or the Preview payload</span>
            <svg class="df-paste-modal__fmt-chev" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 L6 8 L9 4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </button>
          <div class="df-paste-modal__fmt-detected" aria-live="polite"></div>
          <div class="df-paste-modal__fmt-body" hidden>
            <div class="df-paste-modal__fmt-sub">Becomes a Data Model diagram laid out as the TREE it is - a column per level, the primary object on the left, each related object to its right with a crow's foot at the many end.</div>
            <div class="df-paste-modal__fmt-how"><strong>How to get it.</strong> Two ways in, and they carry different amounts.
              <code class="df-paste-modal__url">/services/data/v64.0/ssot/data-graphs/&lt;DeveloperName&gt;</code>
              <span class="df-paste-modal__fmt-note">One <strong>GET</strong> via the CLI or <a href="https://workbench.developerforce.com" target="_blank" rel="noopener">Workbench</a>, exactly like the mappings above. This is the <strong>definition</strong>, and it is the better source - real object and field labels, field types, and which columns are keys. List what the org has with <code>/ssot/data-graphs/metadata</code>.
              <br><br>Or open the graph in <strong>Data 360 &rarr; Data Graphs</strong>, press <strong>Preview</strong>, and use <strong>Copy</strong> on the <strong>JSON Preview</strong> panel that opens at the bottom. That needs no API access at all - but the schema preview carries no object labels, field labels or key flags, so those are derived from the API names and from naming convention.</span>
            </div>
          </div>
        </div>
        <div class="df-paste-modal__fmt" data-fmt="roles">
          <button type="button" class="df-paste-modal__fmt-head" aria-expanded="false">
            <span class="df-paste-modal__fmt-title">Salesforce role hierarchy</span>
            <span class="df-paste-modal__fmt-lead">A UserRole query result</span>
            <svg class="df-paste-modal__fmt-chev" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 L6 8 L9 4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </button>
          <div class="df-paste-modal__fmt-detected" aria-live="polite"></div>
          <div class="df-paste-modal__fmt-body" hidden>
            <div class="df-paste-modal__fmt-sub">Becomes an Org Chart with a card per role, top-down from the top roles. Each card names who holds the role, how many people share it, or marks it vacant.</div>
            <div class="df-paste-modal__fmt-how"><strong>How to get it.</strong> One query, with the Salesforce CLI:
              <code class="df-paste-modal__url df-paste-modal__url--wrap">sf data query --query "SELECT Id, Name, DeveloperName, ParentRoleId, PortalType, (SELECT Name FROM Users WHERE IsActive = true) FROM UserRole" --json</code>
              <span class="df-paste-modal__fmt-note">Paste the whole output. The same SELECT in <a href="https://workbench.developerforce.com" target="_blank" rel="noopener">Workbench</a> <strong>REST Explorer</strong> (<code>/services/data/v64.0/query?q=...</code>) works too. Leave out the <code>Users</code> subquery and the cards show roles only, with no holders and no vacancies.</span>
            </div>
            <label class="df-paste-modal__roles-portal df-check"><input type="checkbox" class="df-paste-modal__roles-portal-cb df-check__input">${CHECK_GLYPH}<span>Include portal roles</span></label>
          </div>
        </div>
        <div class="df-paste-modal__fmt" data-fmt="objects">
          <button type="button" class="df-paste-modal__fmt-head" aria-expanded="false">
            <span class="df-paste-modal__fmt-title">Salesforce objects</span>
            <span class="df-paste-modal__fmt-lead">A FieldDefinition query, or Data 360 DMOs</span>
            <svg class="df-paste-modal__fmt-chev" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 L6 8 L9 4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </button>
          <div class="df-paste-modal__fmt-detected" aria-live="polite"></div>
          <div class="df-paste-modal__fmt-body" hidden>
            <div class="df-paste-modal__fmt-sub">Becomes a Data Model with a card per object, keys marked, and a line for each lookup between the objects you name. Load asks which fields to show: the keys and lookups only, the top 25 per object, or all.</div>
            <div class="df-paste-modal__fmt-how"><strong>How to get it.</strong> One query, with the Salesforce CLI. Name your objects in the IN list:
              <code class="df-paste-modal__url df-paste-modal__url--wrap">sf data query --json --query "${escHtml(tctx.modules.persistence.OBJECTS_QUERY_EXAMPLE || '')}"</code>
              <span class="df-paste-modal__fmt-note">Paste the whole output. The same SELECT in <a href="https://workbench.developerforce.com" target="_blank" rel="noopener">Workbench</a> <strong>REST Explorer</strong> (<code>/services/data/v64.0/query?q=...</code>) works too. A lookup to an object outside the IN list is not drawn, so name every object you want connected.</span>
            </div>
            <div class="df-paste-modal__fmt-how"><strong>Data 360 DMOs.</strong> One <strong>GET</strong> with the Salesforce CLI (<code>sf api request rest</code>) or in Workbench REST Explorer returns every data model object with its keys and relationships:
              <code class="df-paste-modal__url df-paste-modal__url--wrap">${escHtml(tctx.modules.persistence.DMO_REQUEST_EXAMPLE || '')}</code>
              <span class="df-paste-modal__fmt-note">Paste the whole response. Load lists the DMOs to pick from, and Add related ticks the ones a relationship joins to your pick.</span>
            </div>
          </div>
        </div>
        <div class="df-paste-modal__fmt" data-fmt="context">
          <button type="button" class="df-paste-modal__fmt-head" aria-expanded="false">
            <span class="df-paste-modal__fmt-title">Context definition</span>
            <span class="df-paste-modal__fmt-lead">Revenue Cloud and Industries Context Service</span>
            <svg class="df-paste-modal__fmt-chev" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 L6 8 L9 4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </button>
          <div class="df-paste-modal__fmt-detected" aria-live="polite"></div>
          <div class="df-paste-modal__fmt-body" hidden>
            <div class="df-paste-modal__fmt-sub">Becomes a Data Mapping diagram: the objects a mapping reads on the left, the context nodes on the right with each attribute's tags, and a connector for every attribute mapping. Load asks which mappings to show, and several at once show every object that feeds an attribute.</div>
            <div class="df-paste-modal__fmt-how"><strong>How to get it.</strong> One <strong>GET</strong> with the Salesforce CLI (<code>sf api request rest</code>) or in <a href="https://workbench.developerforce.com" target="_blank" rel="noopener">Workbench</a> <strong>REST Explorer</strong>, naming the definition:
              <code class="df-paste-modal__url">${escHtml(tctx.modules.persistence.CONTEXT_REQUEST_EXAMPLE || '')}</code>
              <span class="df-paste-modal__fmt-note">Paste the whole response. List the definitions your org has with <code>/services/data/v64.0/connect/context-definitions</code>.</span>
            </div>
          </div>
        </div>
        <div class="df-paste-modal__fmt" data-fmt="transform">
          <button type="button" class="df-paste-modal__fmt-head" aria-expanded="false">
            <span class="df-paste-modal__fmt-title">Data 360 transform</span>
            <span class="df-paste-modal__fmt-lead">A batch data transform</span>
            <svg class="df-paste-modal__fmt-chev" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 L6 8 L9 4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </button>
          <div class="df-paste-modal__fmt-detected" aria-live="polite"></div>
          <div class="df-paste-modal__fmt-body" hidden>
            <div class="df-paste-modal__fmt-sub">Becomes a Flow diagram with a card per step, laid out as on the transform canvas: inputs, filters, transforms, appends, joins, aggregates and outputs, each with its settings.</div>
            <div class="df-paste-modal__fmt-how"><strong>How to get it.</strong> One <strong>GET</strong> with the Salesforce CLI (<code>sf api request rest</code>) or in <a href="https://workbench.developerforce.com" target="_blank" rel="noopener">Workbench</a> <strong>REST Explorer</strong>, naming the transform:
              <code class="df-paste-modal__url">${escHtml(tctx.modules.persistence.TRANSFORM_REQUEST_EXAMPLE || '')}</code>
              <span class="df-paste-modal__fmt-note">Paste the whole response. List your transforms with <code>/services/data/v64.0/ssot/data-transforms</code>. Streaming transforms are SQL and are not drawn.</span>
            </div>
          </div>
        </div>
        <div class="df-paste-modal__fmt" data-fmt="agents">
          <button type="button" class="df-paste-modal__fmt-head" aria-expanded="false">
            <span class="df-paste-modal__fmt-title">Agentforce agents</span>
            <span class="df-paste-modal__fmt-lead">Agents, topics, actions and what they call</span>
            <svg class="df-paste-modal__fmt-chev" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 L6 8 L9 4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </button>
          <div class="df-paste-modal__fmt-detected" aria-live="polite"></div>
          <div class="df-paste-modal__fmt-body" hidden>
            <div class="df-paste-modal__fmt-sub">Becomes an Architecture diagram: each agent, its topics with their actions, and the flows, Apex classes and prompt templates the actions call, each drawn once however many actions call it.</div>
            <div class="df-paste-modal__fmt-how"><strong>Every agent, with its details.</strong> One request returns every agent with its topics, their descriptions and instructions, its actions, and the names of the Apex classes and flows they call. Copy it, save it as <code>agents-request.json</code>, and send it with the Salesforce CLI:
              <button type="button" class="df-modal__btn df-agent-copy" title="Copy the request body: five queries in one composite request.">Copy the request</button>
              <code class="df-paste-modal__url df-paste-modal__url--wrap">sf api request rest "${escHtml(tctx.modules.persistence.AGENT_COMPOSITE?.path || '')}" --method POST --body @agents-request.json</code>
              <span class="df-paste-modal__fmt-note">Paste the whole response; Load asks which agents to draw. In <a href="https://workbench.developerforce.com" target="_blank" rel="noopener">Workbench</a> <strong>REST Explorer</strong>, POST the request to the same path. Topics from the asset library are not in it, and prompt templates keep their record id (they cannot be queried).</span>
            </div>
            <div class="df-paste-modal__fmt-how"><strong>One agent, by name.</strong> Retrieve its metadata and paste the planner file:
              <code class="df-paste-modal__url df-paste-modal__url--wrap">sf project retrieve start -m "GenAiPlannerBundle:&lt;AgentApiName&gt;"</code>
              <span class="df-paste-modal__fmt-note">Paste the <code>.genAiPlannerBundle</code> file, or the agent's <code>.aiAgentDefinitionVersion-meta.xml</code>. Paste a <code>.genAiPlugin-meta.xml</code> after it to show the actions of a topic from the asset library.</span>
            </div>
          </div>
        </div>
        <div class="df-paste-modal__fmt" data-fmt="insight">
          <button type="button" class="df-paste-modal__fmt-head" aria-expanded="false">
            <span class="df-paste-modal__fmt-title">Data 360 calculated insight</span>
            <span class="df-paste-modal__fmt-lead">Its SQL as lineage, with the join Venn</span>
            <svg class="df-paste-modal__fmt-chev" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 L6 8 L9 4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </button>
          <div class="df-paste-modal__fmt-detected" aria-live="polite"></div>
          <div class="df-paste-modal__fmt-body" hidden>
            <div class="df-paste-modal__fmt-sub">Becomes a Data Mapping: the objects the insight's SQL reads with the columns it uses, the insight with each column marked dimension or measure and traced to its sources, and the join Venn. Load asks which insight when the response holds several.</div>
            <div class="df-paste-modal__fmt-how"><strong>How to get it.</strong> One <strong>GET</strong> with the Salesforce CLI, or in <a href="https://workbench.developerforce.com" target="_blank" rel="noopener">Workbench</a> <strong>REST Explorer</strong>:
              ${(tctx.modules.persistence.INSIGHT_COMMANDS || []).map((c) => `<code class="df-paste-modal__url df-paste-modal__url--wrap">${escHtml(c.command)}</code>`).join('')}
              <span class="df-paste-modal__fmt-note">Paste the whole response: every insight, or one by its API name.</span>
            </div>
          </div>
        </div>
        <div class="df-paste-modal__fmt" data-fmt="latency">
          <button type="button" class="df-paste-modal__fmt-head" aria-expanded="false">
            <span class="df-paste-modal__fmt-title">Data 360 latency</span>
            <span class="df-paste-modal__fmt-lead">When a new record is usable</span>
            <svg class="df-paste-modal__fmt-chev" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 L6 8 L9 4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </button>
          <div class="df-paste-modal__fmt-detected" aria-live="polite"></div>
          <div class="df-paste-modal__fmt-body" hidden>
            <div class="df-paste-modal__fmt-sub">Becomes a Gantt timeline in hours: the data stream a record arrives through, identity resolution, calculated insights, the segment and its activation, each job repeating on its schedule in the org, and the record's path through the first run of each. Load asks for the path and when the record is created.</div>
            <div class="df-paste-modal__fmt-how"><strong>How to get it.</strong> Five <strong>GET</strong>s with the Salesforce CLI, or in <a href="https://workbench.developerforce.com" target="_blank" rel="noopener">Workbench</a> <strong>REST Explorer</strong>:
              <button type="button" class="df-modal__btn df-latency-copy" title="Copy the five commands, one per line.">Copy the commands</button>
              ${(tctx.modules.persistence.LATENCY_COMMANDS || []).map((c) => `<code class="df-paste-modal__url df-paste-modal__url--wrap">${escHtml(c.command)}</code>`).join('')}
              <span class="df-paste-modal__fmt-note">Paste the five responses one after another, or save them in one file and drop it. Without the data streams there is no path to draw; the other four are optional.</span>
            </div>
          </div>
        </div>
        <div class="df-paste-modal__fmt" data-fmt="semantic">
          <button type="button" class="df-paste-modal__fmt-head" aria-expanded="false">
            <span class="df-paste-modal__fmt-title">Data 360 semantic model</span>
            <span class="df-paste-modal__fmt-lead">Its objects and joins, or its metrics' lineage</span>
            <svg class="df-paste-modal__fmt-chev" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 L6 8 L9 4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </button>
          <div class="df-paste-modal__fmt-detected" aria-live="polite"></div>
          <div class="df-paste-modal__fmt-body" hidden>
            <div class="df-paste-modal__fmt-sub">Becomes a Data Model: the model's objects with their dimensions and measures, its logical views, and its joins - many-to-one, many-to-many and one-to-one, many of them joins the DMOs alone do not have. Or, for a model with metrics, a Data Mapping of each metric traced through its calculated fields to the object fields they read, with every formula and filter. Load asks which.</div>
            <div class="df-paste-modal__fmt-how"><strong>How to get it.</strong> One <strong>GET</strong> with the Salesforce CLI, or in <a href="https://workbench.developerforce.com" target="_blank" rel="noopener">Workbench</a> <strong>REST Explorer</strong>. The first lists the models with their API names:
              ${(tctx.modules.persistence.SEMANTIC_COMMANDS || []).map((c) => `<code class="df-paste-modal__url df-paste-modal__url--wrap">${escHtml(c.command)}</code>`).join('')}
              <span class="df-paste-modal__fmt-note">Paste one model's whole response. A large model runs to a few megabytes; saving it as a file and dropping it on the File tab works too.</span>
            </div>
          </div>
        </div>
        <div class="df-paste-modal__fmt" data-fmt="sql">
          <button type="button" class="df-paste-modal__fmt-head" aria-expanded="false">
            <span class="df-paste-modal__fmt-title">SQL query</span>
            <span class="df-paste-modal__fmt-lead">Tables, columns and joins, with the join Venn</span>
            <svg class="df-paste-modal__fmt-chev" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 L6 8 L9 4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </button>
          <div class="df-paste-modal__fmt-detected" aria-live="polite"></div>
          <div class="df-paste-modal__fmt-body" hidden>
            <div class="df-paste-modal__fmt-sub">Becomes a Data Mapping: a card per table with the columns the query reads, a line for each join between those columns, the result columns with where each comes from, and beside them a Venn of the rows the joins and the WHERE return.</div>
            <div class="df-paste-modal__fmt-how"><strong>Any SELECT.</strong> Paste a query from a Marketing Cloud SQL Query Activity, Data 360 or a warehouse, or an <code>INSERT ... SELECT</code>, whose target names the result.
              <span class="df-paste-modal__fmt-note">Without the tables' schema, cards list only the columns the query names, with no types, and <code>SELECT *</code> shows as one row. Write columns as <code>alias.column</code> so each lands on its table. The Venn draws up to four tables.</span>
            </div>
          </div>
        </div>
        <div class="df-paste-modal__fmt" data-fmt="mermaid">
          <button type="button" class="df-paste-modal__fmt-head" aria-expanded="false">
            <span class="df-paste-modal__fmt-title">Mermaid <span class="df-badge df-badge--beta">Beta</span></span>
            <span class="df-paste-modal__fmt-lead">flowchart, ER, sequence, gantt and more</span>
            <svg class="df-paste-modal__fmt-chev" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 L6 8 L9 4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </button>
          <div class="df-paste-modal__fmt-body" hidden>
            <div class="df-paste-modal__fmt-sub">Diagram source from a README, a wiki, or an LLM. The kind that was recognised lights up as you paste:</div>
            <ul class="df-paste-modal__fmt-list">
              <li data-mtype="flowchart" data-label="flowchart">flowchart</li><li data-mtype="graph" data-label="graph">graph</li><li data-mtype="state" data-label="stateDiagram">stateDiagram</li><li data-mtype="er" data-label="erDiagram">erDiagram</li><li data-mtype="sequence" data-label="sequenceDiagram">sequenceDiagram</li><li data-mtype="gantt" data-label="gantt">gantt</li>
            </ul>
            <label class="df-paste-modal__mtarget" hidden>Import as
              <select class="df-paste-modal__mtarget-sel">
                <option value="process">Process</option>
                <option value="architecture">Architecture</option>
                <option value="org">Org Chart</option>
              </select>
            </label>
          </div>
        </div>
      </div>
    </div>`;
  // Replace current tab (only while the open tab has content), as on the File tab: ticked, the one button reads Replace
  // and swaps the tab's content in place (same name, same Drive file) instead of opening a new tab.
  const target = tctx.modules.tabs.getReplaceTarget?.();
  footer.innerHTML = (target ? replaceToggleHtml(target, replaceState.on) : '')
    + '<button class="df-modal__btn df-modal__btn--accent df-paste-modal__load" disabled>Load</button>';
  const input = pane.querySelector('.df-paste-modal__input');
  const status = pane.querySelector('.df-paste-modal__status');
  const loadBtn = footer.querySelector('.df-paste-modal__load');
  const replaceCb = footer.querySelector('.df-load-replace__cb');
  const fmtCols = pane.querySelectorAll('.df-paste-modal__fmt');
  // Each card expands to how-to-get-it detail. Collapsed by default so the four supported formats read as a
  // scannable list rather than a wall - the standalone "How do I get a Flow out of Salesforce?" disclosure this
  // replaces was one long block covering two formats, below the fold, and easy to miss entirely.
  // Accordion, not independent toggles: two open bodies push the paste box off-screen in the modal.
  /** Open one card and close the rest. Shared by the click handler and by detection, which opens the Mermaid
   *  card when its `Import as` control becomes relevant. */
  const openFmtCard = (fmt) => {
    fmtCols.forEach((c) => {
      const b = c.querySelector('.df-paste-modal__fmt-body');
      const h = c.querySelector('.df-paste-modal__fmt-head');
      if (!b || !h) return;
      const on = c.dataset.fmt === fmt;
      b.hidden = !on;
      h.setAttribute('aria-expanded', String(on));
      c.classList.toggle('is-open', on);
    });
  };
  fmtCols.forEach((col) => {
    const head = col.querySelector('.df-paste-modal__fmt-head');
    const body = col.querySelector('.df-paste-modal__fmt-body');
    if (!head || !body) return;
    head.addEventListener('click', () => openFmtCard(body.hidden ? col.dataset.fmt : null));
  });
  const jsonCol = pane.querySelector('.df-paste-modal__fmt[data-fmt="json"]');
  const mtypeEls = pane.querySelectorAll('.df-paste-modal__fmt-list [data-mtype]');
  const mtarget = pane.querySelector('.df-paste-modal__mtarget');
  const mtargetSel = pane.querySelector('.df-paste-modal__mtarget-sel');
  const portalCb = pane.querySelector('.df-paste-modal__roles-portal-cb');
  // Data 360 latency: copy the five GET commands, one per line.
  pane.querySelector('.df-latency-copy')?.addEventListener('click', async () => {
    const lines = (tctx.modules.persistence.LATENCY_COMMANDS || []).map((c) => c.command).join('\n');
    try { await navigator.clipboard.writeText(lines); showToast('Commands copied. Add your org with -o <alias>, run them, and paste the five responses.', 'success'); }
    catch { showToast('Could not copy: your browser blocked the clipboard.', 'error'); }
  });
  // Agentforce: copy the one composite request (agent-import.js AGENT_COMPOSITE) for the user to save and send.
  pane.querySelector('.df-agent-copy')?.addEventListener('click', async () => {
    const body = tctx.modules.persistence.AGENT_COMPOSITE?.body?.() || '';
    try { await navigator.clipboard.writeText(body); showToast('Request copied. Save it as agents-request.json and send it with the command below.', 'success'); }
    catch { showToast('Could not copy: your browser blocked the clipboard.', 'error'); }
  });
  const errColor = 'var(--color-danger)';
  let mode = null;

  const jsonDetected = jsonCol?.querySelector('.df-paste-modal__fmt-detected');
  const resetHighlight = () => {
    fmtCols.forEach(c => c.classList.remove('is-on', 'is-err'));
    mtypeEls.forEach(li => { li.classList.remove('is-on'); li.textContent = li.dataset.label; });
    if (mtarget) mtarget.hidden = true;
    if (jsonDetected) jsonDetected.textContent = '';
  };
  const detect = (raw) => {
    const t = raw.trim();
    if (!t) return { kind: 'empty' };
    // Salesforce Flow FIRST: a Tooling API response is JSON too, so describePastedJSON would claim it and
    // fail with a confusing "not a diagram" error. isFlowSourceText only matches real Flow metadata (it
    // rejects anything carrying `graph`/`diagramType`), so a Diagramforce document still falls through.
    if (tctx.modules.persistence.isFlowSourceText?.(t)) return { kind: 'flow', xml: t[0] === '<' };
    // Data Cloud mappings BEFORE describePastedJSON, for exactly the reason Flow is above: a Connect API
    // response is JSON too, so the describer would claim it and fail with a confusing "not a diagram" error.
    // looksLikeMappingJson demands the `objectSourceTargetMaps` key AND rejects anything carrying
    // `graph`/`diagramType`, so a Diagramforce document still falls through to the describer.
    if (tctx.modules.persistence.looksLikeMappingJson?.(t)) return { kind: 'dcmapping', xml: t[0] === '<' };
    // A Data Cloud DATA GRAPH, after mappings (whose `objectSourceTargetMaps` key is the more specific signal)
    // and before the describer, for the same reason the two above are: it is JSON, so the describer would claim
    // it and fail with a confusing "not a diagram". looksLikeDataGraphJson rejects anything carrying
    // `graph`/`diagramType`, so a Diagramforce document still falls through.
    if (tctx.modules.persistence.looksLikeDataGraphJson?.(t)) {
      return { kind: 'datagraph', shape: /"sourceObject"\s*:/.test(t) ? 'definition' : 'preview' };
    }
    // A ROLE HIERARCHY query result, before the describer for the same reason as the three above. Every record
    // must be a UserRole, and anything carrying `graph`/`diagramType` falls through.
    if (tctx.modules.persistence.looksLikeRoleQueryJson?.(t)) {
      return { kind: 'roles', ...(tctx.modules.persistence.describeRoleQuery?.(t) || { roles: 0, portal: 0 }) };
    }
    // OBJECTS (1.28.0): a FieldDefinition query result, before the describer for the same reason as the four above.
    // Every record must be a FieldDefinition, and anything carrying `graph`/`diagramType` falls through.
    if (tctx.modules.persistence.looksLikeObjectsQueryJson?.(t)) {
      return { kind: 'objects', ...(tctx.modules.persistence.describeObjectsQuery?.(t) || { objects: 0, fields: 0 }) };
    }
    // A CONTEXT DEFINITION (1.28.0): one definition's GET, recognised by its version list of context nodes.
    if (tctx.modules.persistence.looksLikeContextJson?.(t)) {
      const c = tctx.modules.persistence.describeContextJson?.(t);
      return { kind: 'context', name: c?.name || 'Context definition', mappings: (c?.mappings || []).filter((m) => m.rows).length, nodes: c?.nodes || 0 };
    }
    // A Data 360 BATCH TRANSFORM (1.28.2): one transform's GET. A streaming or hidden system one is recognised but
    // refused here, with the reason, rather than falling through to "not recognised".
    if (tctx.modules.persistence.looksLikeTransformJson?.(t)) {
      const x = tctx.modules.persistence.describeTransformJson?.(t) || {};
      return x.error ? { kind: 'error', error: x.error } : { kind: 'transform', label: x.label || 'Data transform', cards: x.cards || 0 };
    }
    // AGENTFORCE AGENTS (1.29.0): an agent query result (every agent, so Load asks which) or one agent's metadata file.
    if (tctx.modules.persistence.looksLikeAgentJson?.(t)) {
      const x = tctx.modules.persistence.describeAgentPayload?.(t) || {};
      return x.error ? { kind: 'error', error: x.error } : { kind: 'agents', ...x };
    }
    // A DATA 360 CALCULATED INSIGHT (1.29.0): the insight list or one insight's GET, before the latency lists, whose
    // paste holds an insight list too (insightsIn refuses a paste holding anything else).
    if (tctx.modules.persistence.looksLikeInsightJson?.(t)) {
      const x = tctx.modules.persistence.describeInsightPayload?.(t) || {};
      return x.error ? { kind: 'error', error: x.error } : { kind: 'insight', ...x };
    }
    // DATA 360 LATENCY (1.29.0): the five list GETs, one after another, or any of them (the stream list is required).
    if (tctx.modules.persistence.looksLikeLatencyJson?.(t)) {
      const x = tctx.modules.persistence.describeLatencyPayload?.(t) || {};
      return x.error ? { kind: 'error', error: x.error } : { kind: 'latency', ...x };
    }
    // A DATA 360 SEMANTIC MODEL (1.30.0): one model's GET, or the list of models, which says to paste one.
    if (tctx.modules.persistence.looksLikeSemanticModelJson?.(t)) {
      const x = tctx.modules.persistence.describeSemanticPayload?.(t) || {};
      return x.error ? { kind: 'error', error: x.error } : { kind: 'semantic', ...x };
    }
    // A SQL QUERY (1.29.0): a SELECT, WITH or INSERT with a FROM - never JSON, XML or Mermaid.
    if (tctx.modules.persistence.looksLikeSqlText?.(t)) {
      const x = tctx.modules.persistence.describeSqlPayload?.(t) || {};
      return x.error ? { kind: 'error', error: x.error } : { kind: 'sql', ...x };
    }
    if (t[0] === '{' || t[0] === '[') {
      const d = tctx.modules.persistence.describePastedJSON(t);
      return d.ok ? { kind: 'json', rawType: d.rawType, diagramType: d.diagramType, single: !!d.single, typed: !!d.typed } : { kind: 'error', error: d.error };
    }
    const v = tctx.modules.mermaidImport.validateMermaid(t);
    if (v.ok) return { kind: 'mermaid', mtype: v.type };
    return { kind: 'error', error: 'Not recognised as Diagramforce JSON, a Salesforce Flow, Data 360 mappings, a Data 360 data graph, a role hierarchy, Salesforce objects, a context definition, a Data 360 transform, Agentforce agents, a Data 360 calculated insight, Data 360 jobs, a Data 360 semantic model, a SQL query, or a supported Mermaid diagram.' };
  };
  const validate = () => {
    resetHighlight();
    const replacing = !!replaceCb?.checked;
    loadBtn.textContent = replacing ? 'Replace' : 'Load';
    status.style.color = 'var(--text-secondary)';   // the error branch turns it red; a Replace blocker is not an error
    const d = detect(input.value);
    if (d.kind === 'empty') { mode = null; loadBtn.disabled = true; status.textContent = ''; return; }
    if (d.kind === 'error') { mode = null; loadBtn.disabled = true; status.style.color = errColor; status.textContent = d.error; fmtCols.forEach(c => c.classList.add('is-err')); return; }
    mode = d.kind;
    // Ticked, only a Diagramforce diagram of the tab's type can go; anything else says why (the card still lights).
    const blocker = !replacing ? null
      : d.kind === 'json' ? replaceBlocker({ ok: true, ...d }, target)
      : notReplaceable(d.kind === 'mermaid' ? 'Mermaid' : d.kind === 'sql' ? 'a SQL query' : 'Salesforce metadata');
    loadBtn.disabled = !!blocker;
    status.textContent = blocker || '';
    if (d.kind === 'flow') {
      const col = pane.querySelector('.df-paste-modal__fmt[data-fmt="flow"]');
      col?.classList.add('is-on');
      const det = col?.querySelector('.df-paste-modal__fmt-detected');
      if (det) det.textContent = d.xml ? '.flow-meta.xml -> Flow' : 'Tooling API JSON -> Flow';
      return;
    }
    if (d.kind === 'datagraph') {
      const col = pane.querySelector('.df-paste-modal__fmt[data-fmt="datagraph"]');
      col?.classList.add('is-on');
      const det = col?.querySelector('.df-paste-modal__fmt-detected');
      // Name the SOURCE, for the same reason mappings do: the two differ in what they carry, and the reader
      // should know whether the labels they are about to see were GIVEN or derived from the API names.
      if (det) det.textContent = d.shape === 'definition' ? 'Definition → Data Model' : 'Preview → Data Model';
      return;
    }
    if (d.kind === 'dcmapping') {
      const col = pane.querySelector('.df-paste-modal__fmt[data-fmt="dcmapping"]');
      col?.classList.add('is-on');
      const det = col?.querySelector('.df-paste-modal__fmt-detected');
      // Name the SOURCE, because the two differ in what they can carry: only the metadata has formulas.
      if (det) det.textContent = d.xml ? 'ObjectSourceTargetMap → Data Mapping' : 'Connect API → Data Mapping';
      return;
    }
    if (d.kind === 'roles') {
      const col = pane.querySelector('.df-paste-modal__fmt[data-fmt="roles"]');
      col?.classList.add('is-on');
      const det = col?.querySelector('.df-paste-modal__fmt-detected');
      const drawn = d.roles - (portalCb?.checked ? 0 : d.portal);
      if (det) det.textContent = `${drawn} roles → Org Chart` + (d.portal && !portalCb?.checked ? ` (${d.portal} portal roles skipped)` : '');
      // Open the card when the checkbox would change the result, for the reason the Mermaid card opens on a
      // pickable type: a choice behind a collapsed header is a choice nobody knows they have.
      if (d.portal) openFmtCard('roles');
      return;
    }
    if (d.kind === 'objects') {
      const col = pane.querySelector('.df-paste-modal__fmt[data-fmt="objects"]');
      col?.classList.add('is-on');
      const det = col?.querySelector('.df-paste-modal__fmt-detected');
      // Load asks which fields (keys only / top 25 / all), so the line names what the paste holds, not what is drawn.
      if (det) det.textContent = `${d.objects} ${d.source === 'dmo' ? 'DMOs' : 'objects'}, ${d.fields} fields → Data Model`;
      return;
    }
    if (d.kind === 'transform') {
      const col = pane.querySelector('.df-paste-modal__fmt[data-fmt="transform"]');
      col?.classList.add('is-on');
      const det = col?.querySelector('.df-paste-modal__fmt-detected');
      if (det) det.textContent = `${d.label}: ${d.cards} step${d.cards === 1 ? '' : 's'} → Flow`;
      return;
    }
    if (d.kind === 'agents') {
      const col = pane.querySelector('.df-paste-modal__fmt[data-fmt="agents"]');
      col?.classList.add('is-on');
      const det = col?.querySelector('.df-paste-modal__fmt-detected');
      const who = d.label || `${d.agents} agents`;
      if (det) det.textContent = `${who}: ${d.topics} topic${d.topics === 1 ? '' : 's'}, ${d.actions} action${d.actions === 1 ? '' : 's'} → Architecture`;
      return;
    }
    if (d.kind === 'insight') {
      const col = pane.querySelector('.df-paste-modal__fmt[data-fmt="insight"]');
      col?.classList.add('is-on');
      const det = col?.querySelector('.df-paste-modal__fmt-detected');
      if (det) det.textContent = `${d.label || `${d.insights} insights`} → Data Mapping`;
      return;
    }
    if (d.kind === 'latency') {
      const col = pane.querySelector('.df-paste-modal__fmt[data-fmt="latency"]');
      col?.classList.add('is-on');
      const det = col?.querySelector('.df-paste-modal__fmt-detected');
      const n = (k, one, many) => (d[k] ? `${d[k]} ${d[k] === 1 ? one : many}` : null);
      if (det) det.textContent = `${[n('streams', 'stream', 'streams'), n('rulesets', 'ruleset', 'rulesets'), n('insights', 'insight', 'insights'), n('segments', 'segment', 'segments'), n('activations', 'activation', 'activations')].filter(Boolean).join(', ')} → Gantt`;
      return;
    }
    if (d.kind === 'semantic') {
      const col = pane.querySelector('.df-paste-modal__fmt[data-fmt="semantic"]');
      col?.classList.add('is-on');
      const det = col?.querySelector('.df-paste-modal__fmt-detected');
      const n = (k, one, many) => (d[k] ? `${d[k]} ${d[k] === 1 ? one : many}` : null);
      if (det) det.textContent = `${d.label}: ${[n('objects', 'object', 'objects'), n('views', 'view', 'views'), n('joins', 'join', 'joins'), n('metrics', 'metric', 'metrics')].filter(Boolean).join(', ')} → ${d.metrics ? 'Data Model or metric lineage' : 'Data Model'}`;
      return;
    }
    if (d.kind === 'sql') {
      const col = pane.querySelector('.df-paste-modal__fmt[data-fmt="sql"]');
      col?.classList.add('is-on');
      const det = col?.querySelector('.df-paste-modal__fmt-detected');
      if (det) det.textContent = `${d.tables} table${d.tables === 1 ? '' : 's'}, ${d.joins} join${d.joins === 1 ? '' : 's'}, ${d.outputs} result column${d.outputs === 1 ? '' : 's'} → Data Mapping`;
      return;
    }
    if (d.kind === 'context') {
      const col = pane.querySelector('.df-paste-modal__fmt[data-fmt="context"]');
      col?.classList.add('is-on');
      const det = col?.querySelector('.df-paste-modal__fmt-detected');
      if (det) det.textContent = `${d.name}: ${d.mappings} mapping${d.mappings === 1 ? '' : 's'} → Data Mapping`;
      return;
    }
    if (d.kind === 'json') {
      jsonCol?.classList.add('is-on');
      // Showcase what the paste will become: "<diagramType from JSON> → <friendly Diagram Type>" in brand green.
      if (jsonDetected && d.rawType) jsonDetected.innerHTML = `<code>${escHtml(d.rawType)}</code> → ${escHtml(typeLabelFor(d.diagramType))}`;
      return;
    }
    const li = [...mtypeEls].find(el => el.dataset.mtype === d.mtype);
    // Only a flowchart/graph is ambiguous about its target; every other mermaid type maps to exactly one.
    const pickable = d.mtype === 'flowchart' || d.mtype === 'graph';
    if (mtarget) mtarget.hidden = !pickable;
    const label = pickable && mtargetSel
      ? (mtargetSel.selectedOptions[0]?.textContent || 'Process')
      : (MERMAID_INFO[d.mtype]?.target || 'diagram');
    if (li) { li.classList.add('is-on'); li.textContent = `${li.dataset.label} → ${label}`; }
    // Highlight the CARD too, the way the other three do. The lit type sits inside the card BODY, which is
    // collapsed by default, so without this a recognised Mermaid paste gave no signal at all - Load simply
    // became enabled with nothing to say why.
    pane.querySelector('.df-paste-modal__fmt[data-fmt="mermaid"]')?.classList.add('is-on');
    // ...and OPEN it when the target is the user's to choose. `Import as` is a real control, not decoration: a
    // flowchart can land as Process, Architecture or Org Chart, and a collapsed card hides that choice behind a
    // click nobody knows to make.
    if (pickable) openFmtCard('mermaid');
  };
  input.addEventListener('input', validate);
  mtargetSel?.addEventListener('change', validate);
  portalCb?.addEventListener('change', validate);
  replaceCb?.addEventListener('change', () => { replaceState.on = replaceCb.checked; validate(); });
  validate();   // a box that starts ticked (the tab menu's Replace with JSON) names the button Replace before any paste
  loadBtn.addEventListener('click', async () => {
    if (replaceCb?.checked) {
      if (mode === 'json' && await tctx.modules.persistence.replaceActiveWithJSONText(input.value)) close();
      return;
    }
    let ok = false;
    // No name: loadFlowSource reads its name as the dropped FILE's base name, which becomes the flow's API Name. A
    // paste has no file, and a tab-title placeholder stamped there would be a made-up identifier.
    if (mode === 'flow') ok = await tctx.modules.persistence.loadFlowSource(input.value, null);
    else if (mode === 'dcmapping') ok = await tctx.modules.persistence.loadDataCloudMapping(input.value, 'Data 360 Mappings');
    else if (mode === 'datagraph') ok = await tctx.modules.persistence.loadDataGraph(input.value, null);
    else if (mode === 'roles') ok = await tctx.modules.persistence.loadRoleHierarchy(input.value, null, { includePortal: !!portalCb?.checked });
    else if (mode === 'objects') ok = await tctx.modules.persistence.loadObjectsSource(input.value, null);
    else if (mode === 'context') ok = await tctx.modules.persistence.loadContextDefinition(input.value, null);
    else if (mode === 'transform') ok = await tctx.modules.persistence.loadDataTransform(input.value, null);
    else if (mode === 'agents') ok = await tctx.modules.persistence.loadAgentMap(input.value, null);
    else if (mode === 'insight') ok = await tctx.modules.persistence.loadInsightLineage(input.value, null);
    else if (mode === 'latency') ok = await tctx.modules.persistence.loadLatencyTimeline(input.value, null);
    else if (mode === 'semantic') ok = await tctx.modules.persistence.loadSemanticModel(input.value, null);
    else if (mode === 'sql') ok = await tctx.modules.persistence.loadSqlQuery(input.value, null);
    else if (mode === 'json') ok = await tctx.modules.persistence.loadJSONText(input.value, 'Pasted');
    else if (mode === 'mermaid') ok = tctx.modules.mermaidImport.importMermaidText(input.value, { target: mtargetSel?.value });
    if (ok) close();
  });
  setTimeout(() => input.focus(), 50);
}

/** After loading a browser named-save, tag the now-active tab so the Save Manager "In Browser" chip lights up. */
function tagActiveBrowserSave(name) {
  const active = (tctx.modules.tabs.getAllTabs() || []).find(t => t.isActive);
  if (active && name) tctx.modules.tabs.setTabBrowserSaveName(active.id, name);
}

const MERMAID_INFO = Object.assign(Object.create(null), {
  flowchart: { name: 'flowchart', target: 'Process' },
  graph:     { name: 'graph', target: 'Process' },
  state:     { name: 'state diagram', target: 'Process' },
  er:        { name: 'ER diagram', target: 'Data Model' },
  sequence:  { name: 'sequence diagram', target: 'Sequence' },
  gantt:     { name: 'gantt', target: 'Gantt' },
});

function buildLoadItem(save) {
  // Same shared two-line storage row as the Save Manager. Browser saves carry no group, so no group badge.
  // Trailing = per-row Load (deletion lives in Close & Delete now - item 6.4, no per-row trash here).
  const tmp = document.createElement('template');
  const rel = formatRelativeTime(save.timestamp) || 'just now';
  // Same chip builder as every other view so a closed archive reads identically (item 6): "This browser" +
  // "My Drive" (if archived with a driveFileId) + "Shared File" (amber, with the check, and its tooltip reflects
  // the Copy/Collaborate access stored in driveSharedSource.canEdit at open time - item 1). Force the Drive chips
  // on whenever this archive HAS Drive provenance, even if Drive is currently disconnected.
  const driveOn = !!tctx.modules.persistence.isDriveConfigured?.() || !!(save.driveFileId || save.driveSharedSource?.fileId);
  // 6.2: the (Last Modified) edited time on the right; storage chips stay on the left.
  const ssrc = save.driveSharedSource;
  const savePill = (ssrc && ssrc.fileId && !isViewForkTab(save)) ? sharePillHtml(ssrc.canEdit, { sm: true }) : '';   // bug #4: the Copy/Collab pill was missing on Load -> Browser archive rows
  tmp.innerHTML = storageRowHtml({
    checkbox: `<input type="checkbox" class="df-modal__row-check" data-save-key="${escHtml(save.key)}" data-save-name="${escHtml(save.name)}">`,
    diagramType: save.diagramType, typeTitle: typeLabelFor(save.diagramType), name: save.name, count: save.shapes,
    metaLeft: `<span class="df-save-mgr__chips">${driveChipsHtml(save, { driveOn, sharedFile: !!(save.driveSharedSource && save.driveSharedSource.fileId), onSharedDrive: !!save.driveDriveId })}${isDeviceOnly(save, save.shapes) ? deviceOnlyChipHtml() : ''}${savePill}</span>`,
    metaRight: `Last Modified ${escHtml(rel)}`,   // no "expires in N days": browser saves no longer expire (2026-09-24)
    trailing: `<button class="df-modal__btn df-modal__btn--accent df-load__row-load">Load</button>`,
  }).trim();
  const item = tmp.content.firstElementChild;

  item.querySelector('.df-load__row-load').addEventListener('click', async () => {
    const r = await tctx.modules.persistence.loadNamedSave(save.key);
    if (r === true) tagActiveBrowserSave(save.name);   // light up the Save Manager "In Browser" chip on the loaded tab
    if (r) hideLoadModal();   // 'focused': its Drive diagram was already open, and that tab came forward
  });
  return item;
}

/** Short diagram-type label for a row icon's tooltip (shared by the Load rows). */
function typeLabelFor(type) { return (tctx.modules.tabs.DIAGRAM_TYPES?.[type]?.short) || 'Architecture'; }
