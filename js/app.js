// Diagramforce - App bootstrap
// Copyright (c) 2026 Mateusz Dąbrowski. Free to use, change and share, commercial use included, as long as this
// notice stays. Licensed under the EUPL 1.2.
// Initializes all modules in order. JointJS is a global (vendored script tag, assets/vendor/joint.min.js).

import * as theme       from './theme.js?v=1.29.2';
import * as icons       from './icons.js?v=1.29.2';
import { getAllStencilSvgs } from './components.js?v=1.29.2';
import * as shapes      from './shapes.js?v=1.29.2';
import * as canvas      from './canvas.js?v=1.29.2';
import * as stencil     from './stencil.js?v=1.29.2';
import * as selection   from './selection.js?v=1.29.2';
import * as history     from './history.js?v=1.29.2';
import * as comments    from './comments.js?v=1.29.2';
import * as commentsList from './comments-list.js?v=1.29.2';
import * as clipboard   from './clipboard.js?v=1.29.2';
import * as templates    from './templates.js?v=1.29.2';
import * as keyboard    from './keyboard.js?v=1.29.2';
import * as toolbar     from './toolbar.js?v=1.29.2';
import * as properties  from './properties.js?v=1.29.2';
import * as persistence from './persistence.js?v=1.29.2';
import * as tabs        from './tabs.js?v=1.29.2';
import * as mermaidImport from './mermaid-import.js?v=1.29.2';
import * as tableView    from './table-view.js?v=1.29.2';
import * as walkthrough  from './walkthrough.js?v=1.29.2';
import * as present      from './present.js?v=1.29.2';
import * as whatsNew     from './whats-new.js?v=1.29.2';
import * as migrationBridge from './persistence/migration-bridge.js?v=1.29.2';
import { EMBED, startEmbed } from './embed.js?v=1.29.2';
import * as singleWindow from './tabs/single-window.js?v=1.29.2';
import { setBrowserBackupHealthGetter } from './storage-ui.js?v=1.29.2';
import * as externalImport from './persistence/external-import.js?v=1.29.2';   // 3rd-party postMessage import (open a diagram from another site)
import * as a11y         from './a11y.js?v=1.29.2';
import { seedDefaultPalette } from './brand-palette.js?v=1.29.2';
import { showNewDiagramModal } from './tabs/new-diagram-modal.js?v=1.29.2';   // external-import timeout fallback
import { installErrorCapture } from './diagnostics.js?v=1.29.2';
import { holdUpdateReload, isUpdateReloadHeld, releaseLoss, reloadWhenIdle, setUpdateReadyHandler, updateReady } from './update-reload.js?v=1.29.2';
import { isInSlot } from './persistence/host-env.js?v=1.29.2';
import { showToast } from './feedback.js?v=1.29.2';
import { offerAutoLayout } from './toolbar/layout-suggest.js?v=1.29.2';
import { holdJoinColours } from './tabs/join-colours.js?v=1.29.2';

// Record uncaught errors, unhandled rejections and console errors in memory for Help > Copy diagnostics. First
// statement after the imports, so every later failure is caught. Nothing is sent anywhere (js/diagnostics.js).
installErrorCapture();

// Clickjacking defence. `frame-ancestors` / `X-Frame-Options` cannot be sent
// from a static GitHub Pages file, so the framing policy is enforced here.
// Scoped to the production origins so local dev and embedded previews still work.
// diagramforce.com is the live host; the old subdomain is kept for the migration bridge.
const FRAME_BUST_HOSTS = ['diagramforce.mateuszdabrowski.pl', 'diagramforce.com'];
if (window.top !== window.self && FRAME_BUST_HOSTS.includes(location.hostname)) {
  try {
    window.top.location = window.self.location.href;
  } catch {
    document.documentElement.style.display = 'none';
  }
}

async function main() {
  // Set app version in About modal - and make it a button that re-opens "What's new" (keeps the release notes
  // reachable, and lets the author review them pre-release). Close the About modal first so they don't stack.
  const versionEl = document.getElementById('about-version');
  if (versionEl) {
    versionEl.textContent = `v${persistence.APP_VERSION}`;
    versionEl.setAttribute('role', 'button');
    versionEl.setAttribute('tabindex', '0');
    versionEl.title = "See what's new in this version";
    const openWhatsNew = () => {
      document.getElementById('btn-close-about')?.click();
      whatsNew.showWhatsNewNow();
    };
    versionEl.addEventListener('click', openWhatsNew);
    versionEl.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openWhatsNew(); } });
  }

  // --- Phase 1: Foundation ---
  theme.init();

  // Pre-load the brand-colour swatches into every color picker's palette (once per browser).
  seedDefaultPalette();

  // Load SLDS icon sprites into the DOM (async)
  await icons.init();

  // Register custom stencilSvg icons so they appear in icon pickers
  icons.registerStencilIcons(getAllStencilSvgs());

  // Normalize viewBoxes across all icon sets for consistent visual sizing
  icons.normalizeViewBoxes();

  // --- Phase 2: Canvas core ---
  shapes.register();
  canvas.setIconDataUriFn(icons.getIconDataUri);
  const { graph, paper } = canvas.init();

  // --- Phase 3: Stencil panel ---
  stencil.init(graph, paper);

  // --- Phase 4: Interaction ---
  selection.init(graph, paper);
  // Capture-visibility overlay (stage a): selecting a single grouping shape halos its captured children
  // (solid amber) vs overlapping-free shapes it could group (dashed amber) + a "Group N" pill. cctx-only.
  selection.onChange((ids) => canvas.syncCaptureOverlay(ids));
  history.init(graph);
  // While a diagram LOADS (graph.fromJSON + the post-load icon/link normalisations), history must NOT record:
  // those are not user edits. Wire the canvas loading flag so history skips them (else re-resolving a placeholder
  // icon href, or migrating a legacy connector, shows up as a phantom undoable change + marks the tab dirty).
  history.setLoadingGuard(canvas.isLoadingJSON);
  clipboard.init(graph, paper, selection);
  // Review comments (1.29.0): Notes that point at a shape. The module gets the editor, the selection and the Drive
  // account's name injected, so it imports neither properties.js nor the Drive layer.
  comments.init(graph, paper, {
    editText: properties.editCellText,
    select: selection.selectOnly,
    clearSelection: selection.clearSelection,
    refresh: () => properties.refresh(),
    selectedIds: () => selection.getSelectedIds(),
    authorSource: () => persistence.getDriveUserName?.() || '',
  });
  commentsList.init(graph);   // the Comments panel (View > All Comments, a comment's right-click menu)
  selection.onChange((ids) => comments.markSelectionComments(ids));   // a selected shape's comments are marked

  // Custom templates library (capture from multi-select, drop from stencil). The 4th arg is the post-insert
  // heal for OFFICIAL templates (compacted saves): the same migrateLinks+migrateNodes the load path runs,
  // injected so templates.js stays importable in node tests (no JointJS global there).
  templates.init(graph, selection, history, () => { canvas.migrateLinks(); canvas.migrateNodes(); });

  // Data Mapping table view (read-only projection; toggled from the toolbar).
  tableView.init({ graph });

  const moduleRefs = {
    graph,
    paper,
    canvas,
    selection,
    history,
    clipboard,
    templates,
    persistence,
    toolbar,
    theme,
    stencil,
    tabs,
    mermaidImport,
    tableView,
    walkthrough,
    present,
  };

  // Load localhost dev Google-Drive creds (gitignored dev/dev-config.json) BEFORE the toolbar gates the Drive UI on
  // isDriveConfigured() — so localhost shows Drive automatically, without committing creds. No-op on prod / no file.
  await persistence.ensureDriveConfig();
  // Inside Slot only (window.slot present) and only if Drive was connected here before: restore the connection
  // now, without a click - Slot has no popup blocker. Fire-and-forget; a browser gets null and nothing happens.
  if (!EMBED) persistence.autoConnectInSlot();   // the read-only embed (1.28.0) never connects Drive itself

  if (!EMBED) keyboard.init(moduleRefs);   // a viewer has no shortcuts
  toolbar.init(moduleRefs);
  present.init(moduleRefs);

  // Contextual walkthrough — wires the Help toolbar button (Help is click-only; no
  // keyboard shortcut, so "?" stays free for text input). The active diagram type
  // (tabs.getActiveTabType) gates which step set runs at start().
  walkthrough.init(moduleRefs);

  // --- Phase 5: Properties panel ---
  properties.init(graph, paper, selection);
  // Canvas right-click "Auto size" reuses the properties-pane sizer (wired here to avoid a module cycle).
  selection.setAutoSizer(properties.autoSizeCell);
  selection.setLaneMatcher({
    label: properties.MATCH_HEIGHT_LABEL,
    isAvailable: properties.isProcessDiagram,
    run: properties.runMatchContainerHeights,
  });
  // The canvas right-click menu mirrors the SAME bottom-of-properties actions per shape (#6) via this provider.
  selection.setActionProvider(properties.buildCellActions);
  // Connector right-click ER endpoint quick-set (→ / 1:1 / 1:M / M:1) → properties.setLinkEndpoints (item R1).
  selection.setEndpointSetter(properties.setLinkEndpoints);
  // Copy/Paste style clipboard for the MULTI-select right-click menu (single-element uses the action provider).
  selection.setStyleApi({ copy: properties.copyCellStyle, has: properties.hasStyleClip, paste: properties.pasteCellStyle });
  // Embedding rules for the multi-select "Group" action (capture redesign stage d) — canEmbed + a captor-type
  // test from canvas/embedding.js (the single source of truth), passed as a callback to avoid a module cycle.
  selection.setCaptureApi({
    canEmbed: canvas.canEmbed,
    isCaptorType: (t) => canvas.HALO_PARENT_TYPES.has(t),
    enclosedShapes: canvas.enclosedCapturableShapes,   // free shapes sitting inside a captor but not grouped
    groupInto: canvas.groupChildrenInto,               // embed a set of shapes into a captor (one undo)
  });
  // Change Review "Apply as Highlight States" bakes the diff via the same Shape-state setter (wired to avoid a cycle).
  toolbar.setShapeStateApplier?.(properties.applyShapeState);
  // "Copy as PNG" right-click action — rasters the selection to the OS clipboard (paste into Slack/docs as an image).
  selection.setCopyAsPng(persistence.copyCellsAsPng);

  // --- Phase 5b: Canvas accessibility — narrate selection to assistive tech ---
  a11y.init({ graph, selection });

  // --- Phase 6: Persistence (export/import only, no auto-load) ---
  persistence.init(graph, paper, canvas);

  // --- Phase 7: Tabs (restores session, manages auto-save) ---
  // Data Cloud mapping mode getters (v1.15.0) — set BEFORE tabs.init so the
  // DataObject view + property panel read the correct mode while the session
  // restore renders cells (mapping mode reveals every field's connectable ports).
  properties.setMappingModeGetter(() => tabs.getActiveMappingMode());
  shapes.setMappingModeGetter(() => tabs.getActiveMappingMode());
  // DataObject collapse toggle → one undo entry (the `collapsed` prop + its follow-on resize).
  shapes.setDataObjectHistoryBatcher((fn) => { history.startBatch(); try { fn(); } finally { history.endBatch(); } });
  // Collapse/expand re-packs its lane (gap-close both ways) only when Auto-Fit Containers is on.
  shapes.setAutoFitGetter(() => canvas.isAutoSizingEnabled());
  canvas.setMappingModeGetter(() => tabs.getActiveMappingMode());
  canvas.setDiagramTypeGetter(() => tabs.getActiveTabType());

  // One active window: claim the shared session BEFORE restoring it, so an older window stops writing first.
  // The read-only embed (1.28.0) writes nothing and takes no part in the one-window handoff.
  if (EMBED) singleWindow.haltSessionWrites(); else singleWindow.claimSession();
  tabs.init(graph, paper, canvas, selection, history, persistence, stencil);
  tabs.setupAutoSave();
  // Flush that debounced save when the page is backgrounded or going away - see setupSessionFlush.
  tabs.setupSessionFlush();
  // Tab right-click "Compare" diffs the ACTIVE tab against the right-clicked one, in place (toolbar owns the
  // review overlay + banner; tabs just supplies which tab is the baseline).
  tabs.setCompareTabHandler?.(toolbar.compareActiveWithTab);
  // A file with suggestAutoLayout: true (SQL Studio's rough grid) gets one prompt; accepting runs the menu's Auto
  // Layout on THAT tab, so a tab switch in between cannot lay out another diagram. The join colour offer for the same
  // tab waits until this prompt is answered: one question at a time, colours on the chosen layout.
  persistence.setAutoLayoutSuggestHandler((name) => {
    const type = tabs.getActiveTabType();
    if (type === 'gantt' || type === 'sequence') return;   // no Auto Layout to offer (runPrimaryAutoLayout)
    const tabId = tabs.getActiveTabId();
    const release = holdJoinColours(tabId);
    offerAutoLayout(tabId, name, (id) => {
      if (tabs.getActiveTabId() !== id) tabs.switchTab(id);
      if (tabs.getActiveTabId() === id) toolbar.runPrimaryAutoLayout();
    }, { onDismiss: release });
  });

  // An open Data Mapping table edit session vetoes a tab switch until the user
  // resolves it (Save / Discard the unapplied field edits) — see table-view.guardLeave.
  tabs.setSwitchGuard((proceed) => tableView.guardLeave(proceed));
  // The same guard before a pasted share link reloads the page (review R6).
  persistence.setLeaveGuard((proceed) => tableView.guardLeave(proceed));
  // The diagram-edit guard's "Keep editing" returns to the Table view (clicking the toolbar toggle keeps
  // the session intact) after undoing the stray diagram change — see table-view.revertDiagramEdit (#5).
  tableView.setRequestTableView(() => document.getElementById('btn-view-table')?.click());

  // The storage managers' "This browser" chip reads the REAL session-write health, not a constant.
  setBrowserBackupHealthGetter(() => tabs.isSessionBackupHealthy());

  // Re-render the property panel whenever the tab or mapping mode changes - and after every undo / redo, so no panel
  // row keeps an index or a state copy from before the replay (audit 2026-09-23).
  tabs.onChange(() => properties.refresh());
  history.onReplay(() => properties.refresh());
  // A replayed icon edit restores the href as recorded, baked in the theme ink of that moment: repaint it in the
  // current theme (review S2-4). refreshIcons writes as a cosmetic change, so this records nothing and dirties nothing.
  history.onReplay(() => canvas.refreshIcons());

  // Tag captured templates with the active diagram type (metadata only — the
  // library is global, shown across every diagram type).
  templates.setDiagramTypeGetter(() => tabs.getActiveTabType());

  // Give persistence the templates API (read / export / merge-import) so the
  // Export Manager + backup-reminder overlay can include templates without a
  // circular import.
  persistence.setTemplatesBackupApi({
    getTemplates: templates.getTemplates,
    exportFn: templates.exportTemplatesJSON,
    importMerge: templates.importTemplatesArray,
    syncWithDrive: templates.syncTemplatesWithDrive,   // item 17: remote-store calls this after a Drive connect
  });
  persistence.setThumbnailRenderer(templates.renderTemplateThumbnail);   // Phase C: the Review conflict modal's diff-highlighted preview cards

  // --- Phase 7b: Mermaid import (needs tabs + canvas + graph) ---
  mermaidImport.init(moduleRefs);

  // --- Phase 7c: wiring self-check (S8) ---
  // Every DECLARED pctx/cctx callback slot must be wired by now (canvas.init + persistence.init
  // + the setters above + tabs.init). Because every call site optional-chains these handles
  // (`pctx.fn?.()`), a wiring a future refactor drops fails SILENTLY - the Drive/save/load flow
  // just no-ops. Surface it loudly instead. (dev/tests/e2e/wiring.spec.js asserts [] on all engines.)
  const _unwired = { pctx: persistence.assertPctxWired(), cctx: canvas.assertCctxWired() };
  if (_unwired.pctx.length || _unwired.cctx.length) {
    console.error('[wiring] unwired required callbacks after init -', _unwired);
  }

  // --- Phase 8: Mobile interactions ---
  canvas.initMobileDragHandles();

  // --- Phase 9: Check for shared diagram in URL hash ---
  // The read-only embed (1.28.0, js/embed.js) loads the diagram in its address and stops here: no external import,
  // What's New, move card, backup reminder, template sync, tour or unload guard.
  if (EMBED) {
    await startEmbed({ paper, graph, canvas, loadFromURL: () => persistence.loadFromURL() });
    window.__dfBootDone?.();   // the boot watchdog's all-clear, which the full boot gives at its end
    return;
  }
  // Held: loadFromURL strips the address before it awaits, so an update reload mid-open would lose the link.
  holdUpdateReload(persistence.loadFromURL());

  // --- Phase 9a: External-site live import (postMessage). A 3rd-party web app can open us with
  // `#import=postmessage` (new tab) and hand over a Diagramforce JSON with no backend and no URL
  // size limit; it routes through loadJSONText — the same sanitize + open-as-tab path as file/paste
  // import. See js/persistence/external-import.js + DIAGRAM_JSON_SPEC.md. ---
  if (externalImport.isExternalImportBoot()) {
    // Held like loadFromURL: the trigger is stripped before the payload arrives (review R4).
    holdUpdateReload(externalImport.startExternalImport({
      // ONE diagram per push: a bundle or a templates file would write browser saves and templates (and push them to
      // Drive) behind the user's back - more than "the site showed you a diagram" (audit 2026-09-23).
      onImportJSON: (json) => {
        if (present.isPresenting()) present.exit();   // show the tab it opens (Present hides the tab bar)
        return persistence.loadJSONText(json, undefined, { singleDiagramOnly: true });
      },
      // Headless render (skill's render-diagram.mjs, or any opener that wants an image back): the same import, then
      // the Save-menu export of the tab it opened. The image may only ever show the requester's own diagram, so
      // the import must have opened a NEW tab, and that tab must still be on screen once the image is taken.
      onRender: async (json, opts) => {
        if (present.isPresenting()) present.exit();
        // No one can answer the compatibility dialog of a headless render, so refuse up front what would open it:
        // no appVersion, or an older MAJOR (versioning.js classifyVersionDiff). Any 1.x loads as usual.
        let saved = null;
        try { saved = JSON.parse(json)?.appVersion || null; } catch { /* loadJSONText reports the parse error */ }
        if (!saved) throw new Error(`the diagram has no appVersion - add "appVersion": "${persistence.APP_VERSION}"`);
        if (Number(String(saved).split('.')[0]) < Number(persistence.APP_VERSION.split('.')[0])) {
          throw new Error(`the diagram was saved by Diagramforce ${saved}, a major version behind ${persistence.APP_VERSION} - open it in the app first`);
        }
        const before = new Set(tabs.getAllTabs().map((t) => t.id));
        const ok = await persistence.loadJSONText(json, undefined, { singleDiagramOnly: true });
        const opened = tabs.getActiveTabId();
        if (!ok || !opened || before.has(opened)) throw new Error('Diagramforce could not open this diagram (validate it with validate-diagram.mjs)');
        const img = await persistence.renderImage(opts);
        if (tabs.getActiveTabId() !== opened) throw new Error('the active tab changed while rendering - try again');
        return img;
      },
      onTimeout: () => {   // nothing arrived (opened directly / opener never posted) — re-offer the
        // normal flow, but don't stack over a modal or a tab the user opened meanwhile.
        if (tabs.getAllTabs().length === 0 && !document.querySelector('.df-new-modal')) showNewDiagramModal();
      },
    }));
  }

  // --- Phase 9b: One-time "What's new" overlay on a new RELEASE (R23) ---
  // Replaces the per-load minor-version notice. Shows ONCE when a returning user
  // arrives on a newer major/minor build; a first-ever visitor is silently
  // recorded (the walkthrough owns their onboarding). Decision is synchronous so
  // we can skip the backup reminder this session and never stack two dialogs.
  whatsNew.init(persistence.APP_VERSION);
  whatsNew.setMigrationHandler(migrationBridge.startDomainMigration);   // wire the "Bring my diagrams over" button
  whatsNew.setMigrationDismissHandler(migrationBridge.dismissMigrationPrompt);   // ...and its "nothing to bring over" exit
  whatsNew.setMigrationPendingCheck(migrationBridge.isMigrationPending);   // keep the move card reachable after later releases
  // Domain move: on diagramforce.com only, force-show the "we've moved - bring your diagrams over" card once. A pure
  // no-op on the old host (and once migrated/prompted). Folded into showedWhatsNew so the deferred backup reminder and
  // first-run tour defer to it, and so the normal What's-New path is skipped when the moved card takes the screen.
  // A first visit gets the guided tour and nothing else (owner, 2026-11-29): What's New is for someone who used an
  // earlier release, and the move card is one too. Both are marked handled so neither opens on the next visit.
  const firstRun = walkthrough.isFirstRun();
  if (firstRun) { migrationBridge.skipMovedEntryOnFirstRun(); whatsNew.markSeen(); }
  const showedMoved = !firstRun && migrationBridge.maybeShowMovedEntry();
  // If the session was restored from an older release, hand What's-New the OLD session version as the baseline - a
  // user updating in from a pre-What's-New release has no seen-key yet, but they're returning, not brand-new (this is
  // why they used to get the old inline "Session Restored" notice instead of What's New). A MAJOR update already shows
  // the Compatibility Warning (a reset decision), so skip What's New there to avoid stacking two dialogs (it stays
  // reachable from the About modal's version chip).
  const sessionUpdate = tabs.getSessionUpdate ? tabs.getSessionUpdate() : null;
  const showedWhatsNew = showedMoved || (firstRun || (sessionUpdate && sessionUpdate.diff === 'major')
    ? false
    : whatsNew.maybeShowWhatsNew(sessionUpdate ? sessionUpdate.fromVersion : null));

  // --- Phase 9c: Periodic backup reminder ---
  // Deferred (setTimeout 0), mirroring the storage-pressure gauge, so it never
  // blocks first paint. Shows the "Backup your diagrams" overlay if it's been
  // ≥7 days since the last export (or since first content, if never exported).
  // Skipped this session if the What's-New overlay is already taking the screen.
  setTimeout(() => { if (!showedWhatsNew) persistence.maybeShowBackupReminder(); }, 0);

  // Custom Templates Drive sync (item 17) — opportunistic boot pull+merge when a Drive token is already valid
  // this session (no sign-in popup). The connect-time sync (remote-store onDriveConnected) covers fresh logins.
  setTimeout(() => templates.syncTemplatesOnBoot(), 0);

  // First-visit walkthrough — runs only when `df_first_visit_help_shown` is absent. It waits
  // for a diagram canvas to exist (the first screen is usually the Create-New-Diagram overlay),
  // then starts the single guided tour. Defers its own paint and never touches the graph / history.
  walkthrough.maybeStartFirstRunTour();

  // --- Phase 10: beforeunload guard (Gap 21, v1.12.0; narrowed 1.21.6) ---
  // The last line of defence when the session backup CANNOT save. Modern browsers ignore the custom string
  // (showing their own generic prompt) but both the legacy `returnValue` and event.preventDefault() are
  // required for cross-browser support.
  //
  // It used to fire on `hasAnyDirty()` alone, and that was wrong in both directions (owner-reported 2026-07-27:
  // "coming back to the tab shows a leave-page overlay"):
  //  - `dirty` is cleared ONLY by an explicit Save or a Drive sync, so any diagram edited and not deliberately
  //    saved stays dirty for the whole session. That is the normal working state, not a warning sign.
  //  - Safari reclaims background tabs under memory pressure, and discarding fires beforeunload. So returning
  //    to the tab produced a scary prompt about losing work that the session backup had already persisted.
  // Meanwhile the ACTUAL loss window - the debounced save never being flushed - went unguarded, and the prompt
  // would not have helped anyway, since it only asks and never saves. setupSessionFlush() above closes that.
  //
  // So the guard now asks the question its own comment always described: is the safety net broken? The session
  // store knows - it catches quota errors, evicts, retries, and gives up - and now reports it. Dirty AND
  // unhealthy: with nothing dirty there is nothing to lose even when writes are failing.
  window.addEventListener('beforeunload', evt => {
    if (!tabs.hasAnyDirty() || tabs.isSessionBackupHealthy()) return;
    evt.preventDefault();
    evt.returnValue = '';
    return '';
  });

  // Booted: tell the watchdog (js/boot-watchdog.js), which otherwise shows its banner after a grace period.
  window.__dfBootDone?.();
}

main().catch(err => {
  console.error('SF Diagrams: Initialization failed', err);
  window.__dfBootFailed?.(err);   // a banner: the diagrams are still saved, Reload (review I10)
});

// --- Service worker (offline support) ---
// Same-origin only; falls through gracefully if the browser doesn't support it
// or the registration fails. Cache invalidation is handled inside sw.js by
// keying on CACHE_VERSION — a version bump lands in a fresh cache and old
// caches are purged on activation.
//
// DEVELOPMENT BYPASS: on localhost / 127.0.0.1 / file:// we actively
// UNREGISTER any existing service worker and skip registration. The
// cache-first strategy is great for shipped builds (offline-capable,
// fast loads) but murder during development — without a version bump
// after every edit, the SW serves stale CSS/JS and you have to use
// reset.html to see changes. Production hostnames keep the SW for the
// PWA experience. End users are NOT affected by this bypass.
const isDevHost = ['localhost', '127.0.0.1', '0.0.0.0', ''].includes(location.hostname)
  || location.protocol === 'file:';

// What a new version does once it has taken over (production's controllerchange below; e2e calls updateReady). Not
// mid-flow: a link being opened, an open dialog or an unapplied Table-view edit holds it until done. The about box is
// a static .df-modal, hidden by a class, so it never counts. Then it reloads by itself only when that loses nothing:
// no undo or redo step, no edit the browser session could not save, no text field in use. Otherwise a toast offers
// the reload and the user chooses (owner decision 2026-10-15, B2).
setUpdateReadyHandler(() => reloadWhenIdle({
  getState: () => ({
    urlOpen: isUpdateReloadHeld(),
    tableEditing: tableView.isEditing(),
    modalOpen: !!document.querySelector('.df-modal:not(.df-modal--hidden)'),
  }),
  getLoss: () => {
    const el = document.activeElement;
    return {
      history: tabs.hasAnyHistory(),
      unsavedEdits: tabs.hasAnyDirty() && !tabs.isSessionBackupHealthy(),
      typing: !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable),
    };
  },
  reload: () => window.location.reload(),
  offer: () => showToast('Diagramforce has been updated.', 'info', { sticky: true, action: { label: 'Reload', onClick: () => window.location.reload() } }),
}));

// Slot asks this before it releases the tab by its own rules, through the same read-only script call it uses for other
// pages, and keeps a tab that answers yes for up to an hour more (Slot's side). Only in Slot, and read-only. The
// answer is { unsaved, reasons }; undo history never counts (releaseLoss). Contract: drive/sync-model.md#slot.
if (isInSlot()) {
  Object.defineProperty(window, 'diagramforceUnsavedWork', {
    value: () => {
      try {
        return releaseLoss({
          tableEdits: tableView.hasUnappliedEdits(),
          labelTyping: properties.isLabelEditChanged(),
          drivePush: persistence.drivePushPending(),
          unsavedEdits: tabs.hasAnyDirty() && !tabs.isSessionBackupHealthy(),
        });
      } catch (e) { return { unsaved: false, reasons: ['error'], error: String(e && e.message || e) }; }   // as an older build
    },
    writable: false, configurable: false, enumerable: false,
  });
}

// The read-only embed (1.28.0) registers no service worker: each frame is one diagram, read once.
if ('serviceWorker' in navigator && !EMBED) {
  if (isDevHost) {
    // Tear down any SW left behind by an earlier visit so dev edits land
    // immediately. Best-effort — failures are non-fatal.
    navigator.serviceWorker.getRegistrations()
      .then(regs => regs.forEach(r => r.unregister()))
      .catch(() => { /* ignore */ });
  } else {
    // When a NEW service worker (after a version bump) activates and claims this page, reload ONCE so
    // the fresh assets actually apply. Without this, the page keeps showing the old cached build until
    // a manual reload — the recurring "I bumped the version but see no change" trap, since the SW is
    // cache-first and the already-loaded page stays on the old assets. Skip the first-ever claim (no
    // prior controller → the page already loaded from the network, nothing stale to replace).
    // When and whether it reloads by itself: the update-ready handler above (js/update-reload.js).
    const hadController = !!navigator.serviceWorker.controller;
    let swReloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (swReloading || !hadController) return;
      swReloading = true;
      updateReady();
    });
    // Defer registration until after the load event so it doesn't compete with the initial paint or
    // app bootstrap. `updateViaCache: 'none'` forces the browser to re-fetch sw.js fresh (not serve a
    // stale HTTP-cached copy), so a new version is detected promptly.
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).catch(err => {
        console.warn('SF Diagrams: Service worker registration failed', err);
      });
    });
  }
}
