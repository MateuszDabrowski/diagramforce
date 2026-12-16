// Toolbar — wires all button clicks to module actions
// Also keeps undo/redo button states in sync

import { diagramEmbedsImages } from './image-component.js?v=1.30.2';
import { showToast, trapFocus, buildModal } from './feedback.js?v=1.30.2';
import { resizeDataObjectToFit } from './components.js?v=1.30.2';
import { isAutoSizingEnabled, setAutoSizingEnabled, refitAllParents, isConnectorGroupingEnabled, setConnectorGroupingEnabled, rerouteAllLinks, isCrossingBumpsEnabled, setCrossingBumpsEnabled, isFocusDimmingEnabled, setFocusDimmingEnabled, isGridVisible, DATAMODEL_COLUMN_GAP } from './canvas.js?v=1.30.2';
import * as comments from './comments.js?v=1.30.2';
import * as commentsList from './comments-list.js?v=1.30.2';
import { escHtml, compareSemver } from './util.js?v=1.30.2';
// The version, via the persistence CONTEXT leaf rather than persistence.js itself: persistence.js imports the
// toolbar, so importing it back here would close a cycle. context.js has zero imports by design.
import { pctx } from './persistence/context.js?v=1.30.2';
import { showWhatsNewNow } from './whats-new.js?v=1.30.2';
import { openDiagnosticsModal } from './toolbar/diagnostics-report.js?v=1.30.2';
import { kbd, SHORTCUT_GROUPS, MOUSE_TIPS, RIGHT_CLICK_TIPS } from './keyboard.js?v=1.30.2';
import { tctx, btn, setupDropdown } from './toolbar/context.js?v=1.30.2';
import { setupSyncControl } from './toolbar/sync-control.js?v=1.30.2';
import { showLoadManagerModal, showLoadModal, showDriveLibraryModal, showPasteImportModal, initWindowFileDrop } from './toolbar/load-manager.js?v=1.30.2';
import { showSaveManagerModal } from './toolbar/save-manager.js?v=1.30.2';
import { setShapeStateApplier, compareActiveWithTab, openReviewPicker } from './toolbar/review.js?v=1.30.2';
// Re-export for app.js: setShapeStateApplier (app.js:144) + compareActiveWithTab (app.js:170, optional-chained - a missing re-export silently kills tab right-click Compare).
export { setShapeStateApplier, compareActiveWithTab } from './toolbar/review.js?v=1.30.2';
import { setViewMode, updateDisplayMenuVisibility, updateDisplayToggleLabels, updateGanttToggleLabels, updateSequenceToggleLabels, refreshDisplayDotIndicator, refreshViewMenuState, isDisplayFlagOn, applyDisplayFlagToAll, dataObjectsAllCollapsed, getGanttTimelineSetting, applyToAllGanttTimelines } from './toolbar/display-options.js?v=1.30.2';
import { startFlowAnimation, stopFlowAnimation } from './toolbar/flow-animation.js?v=1.30.2';
import { noteError } from './diagnostics.js?v=1.30.2';

let modules = {};
// The diagram type's own Auto Layout, as the View menu offers it (set in init; null before it). The suggestion prompt
// (toolbar/layout-suggest.js) runs exactly what the person would pick there.
let _primaryAutoLayout = null;
/** Run the active diagram type's View menu Auto Layout. False where the type has none (Gantt, Sequence). */
export function runPrimaryAutoLayout() { return _primaryAutoLayout ? _primaryAutoLayout() : false; }
export function init(_modules) {
  modules = _modules;
  tctx.modules = _modules;

  // Dropping a diagram file anywhere on the window opens it - the shortcut for Load. Wired here because the
  // handler needs tctx.modules.persistence, which is what the two lines above just set.
  initWindowFileDrop();

  // Collapsible storage rows on mobile: tapping a row's disclosure caret toggles its detail line
  // (storage chips / edited date) + the trailing action. Delegated once on the document so it works
  // inside ANY manager modal (Save / Load / Close-Tabs) regardless of when its DOM is built. The caret
  // is CSS-hidden on desktop, so this is effectively mobile-only. stopPropagation keeps the tap from
  // also toggling a row-level checkbox/label.
  document.addEventListener('click', (evt) => {
    const caret = evt.target.closest?.('.df-srow__disclosure');
    if (!caret) return;
    evt.preventDefault();
    evt.stopPropagation();
    const row = caret.closest('.df-srow');
    if (!row) return;
    const open = row.classList.toggle('df-srow--open');
    caret.setAttribute('aria-expanded', open ? 'true' : 'false');
    caret.setAttribute('aria-label', open ? 'Hide details' : 'Show details');
  });

  // Dropdown-style toggle: if THIS button's anchored manager is already the open one, a second click closes it
  // (like the Display menu); otherwise open it. buildModal stashes the trigger on `overlay.__dfAnchor`, so we can
  // tell which button owns the open panel. Opening another manager still swaps in one click (buildModal's
  // close-others), and the navbar stays clickable while a manager is open (.df-modal--anchored pointer-events).
  const toggleAnchored = (btnEl, open) => {
    const openM = document.querySelector('.df-modal--anchored');
    if (openM && openM.__dfAnchor === btnEl && typeof openM.__dfClose === 'function') { openM.__dfClose(); return; }
    // Single top-bar panel: close any open toolbar dropdown (Display / Drive) before opening a manager.
    document.querySelectorAll('.df-toolbar__dropdown--open').forEach(dd => dd.classList.remove('df-toolbar__dropdown--open'));
    open();
  };

  // Save → the Save Manager overlay directly (v1.17.0; the old dropdown's Export-JSON/CSV/Image items are now
  // per-row Export + the footer's "Export Selected" / "templates & backups" inside the manager).
  btn('btn-save').addEventListener('click', (e) => toggleAnchored(e.currentTarget, () => showSaveManagerModal()));

  // Share → the Share Manager overlay directly (v1.17.0; the old dropdown is gone). Right-click = the quick
  // "Copy Diagramforce Link" shortcut. Drive sharing lives inside the Share Manager.
  btn('btn-share-url').addEventListener('click', (e) => toggleAnchored(e.currentTarget, () => modules.persistence.shareAsURL()));
  document.getElementById('btn-share-url').addEventListener('contextmenu', (e) => { e.preventDefault(); modules.persistence.copyShareURL(); });
  // (Templates are now exported/imported through the general Export/Import-to-JSON
  // manager — no dedicated menu items.)

  // Share-as-URL is unavailable while the diagram contains image cells —
  // embedded image bytes blow past every messaging/chat URL-length limit.
  // We mirror the state on the dropdown menu item (with explanatory tooltip)
  // and also gate inside `persistence.shareAsURL` for the keyboard shortcut /
  // hamburger entry.
  const SHARE_IMAGE_MSG = 'Share as JSON, or sign in to Google Drive - a Diagramforce link is unavailable while this diagram contains images';
  // Not-connected + images: same as above, but also point at Google Drive (which stores images). Signing in is
  // what unlocks Share here (it flips `connected` → the image-mode Share Manager offers the Drive link), so the
  // copy says "Sign in", not "Save" - the disabled Share button can't itself start a save.
  const SHARE_IMAGE_NO_DRIVE_MSG = 'Share as JSON - a Diagramforce link is unavailable while this diagram contains images';
  // Connected + images: Share stays enabled — the Share Manager locks the link section and offers Drive sharing.
  const SHARE_IMAGE_DRIVE_MSG = 'Share via Google Drive or as JSON - a Diagramforce link is unavailable while this diagram contains images';
  const EMPTY_DIAGRAM_MSG = 'Add a shape to enable export.';
  const GIF_ENCODING_MSG = 'Wait until the current GIF export finishes.';
  const refreshShareAvailability = () => {
    const isEmpty = !modules.graph || modules.graph.getCells().length === 0;
    // GIF encoding lock — set by persistence.js while gifenc is busy; ALL
    // export items disable so the user can't queue a second slow encode.
    const gifBusy = modules.persistence.isGifEncodingInProgress?.() ?? false;
    // Share button (now the top-level navbar "Share") — disabled if the diagram has images OR is empty OR
    // GIF is encoding; otherwise its title carries the right-click-to-copy hint.
    const shareBtn = btn('btn-share-url');
    if (shareBtn) {
      const hasImg = diagramEmbedsImages(modules.graph);
      const connected = !!modules.persistence.isDriveConnected?.();
      const driveOn = !!modules.persistence.isDriveConfigured?.();
      // Images block the URL link only. The Share Manager (showShareModal image mode) locks the link section and
      // offers the Drive link and Copy JSON, so Share stays ENABLED for an image diagram whether or not Drive is
      // connected (since 1.24.0 - before Copy JSON, a not-connected user had no path and got the disabled state).
      // The lock is per share type, inside the pane; the button itself locks only for nothing-to-share cases.
      shareBtn.disabled = isEmpty || gifBusy;
      shareBtn.title = isEmpty ? EMPTY_DIAGRAM_MSG
        : gifBusy ? GIF_ENCODING_MSG
        : hasImg ? (connected ? SHARE_IMAGE_DRIVE_MSG : (driveOn ? SHARE_IMAGE_MSG : SHARE_IMAGE_NO_DRIVE_MSG))
        : 'Share - right-click to copy the link';
    }
    // The hamburger twin follows the same lock (gotchas-ui 8.9), or a phone shares an empty diagram (M13). Save's
    // twin stays live: the Save Manager lists the OTHER open diagrams and refuses empty and GIF-busy rows itself.
    const hShare = document.querySelector('#hamburger-menu [data-action="share"]');
    if (hShare) {
      hShare.disabled = isEmpty || gifBusy;
      if (hShare.disabled) hShare.title = isEmpty ? EMPTY_DIAGRAM_MSG : GIF_ENCODING_MSG;
      else hShare.removeAttribute('title');
    }
    // Save button (top-level navbar "Save") — locked when the active diagram is empty (nothing to save) or GIF
    // is encoding, mirroring the Share lock so an empty canvas can't open a Save/Export that would no-op.
    const saveBtn = btn('btn-save');
    if (saveBtn) {
      saveBtn.disabled = isEmpty || gifBusy;
      // kbd(): a literal "(Ctrl+S)" here undid the boot's platform rewrite on a Mac after the first edit (S8-10).
      saveBtn.title = gifBusy ? GIF_ENCODING_MSG : (isEmpty ? EMPTY_DIAGRAM_MSG : `Save (${kbd('Ctrl+S')})`);
    }
    // (Export/CSV gating moved into the Save Manager itself — per-row Export is enabled per diagram, and the
    // canvas-only image/CSV exports gate inside their own modals.)
  };
  if (modules.graph) {
    modules.graph.on('add', refreshShareAvailability);
    modules.graph.on('remove', refreshShareAvailability);
    // `graph.fromJSON()` (tab load, import, restore, share-load) fires a single
    // 'reset' — NOT per-cell 'add'/'remove' — so without this the export/share
    // items stayed stale-disabled after an import until the next tab switch.
    modules.graph.on('reset', refreshShareAvailability);
  }
  if (modules.tabs) modules.tabs.onChange(refreshShareAvailability);
  // Listen for GIF encoding state flips so the disable refreshes when
  // encoding starts/finishes.
  modules.persistence.setGifEncodingListener?.(refreshShareAvailability);
  refreshShareAvailability();

  // Wire Load-from-Browser modal so a bundle import can reveal the restored
  // diagrams (persistence opens it after saving them to localStorage).
  modules.persistence.setShowLoadModal?.((importStats) => showLoadModal(importStats));
  // Wire the "Your Drive diagrams" library so tabs.js's New-Diagram modal can offer cross-device restore.
  modules.persistence.setShowDriveLibrary?.(() => showDriveLibraryModal());
  // Wire the unified Load-from-Paste modal so the New-Diagram modal's "Open" tab can offer it.
  modules.persistence.setShowPasteImport?.((opts) => showPasteImportModal(opts));
  // ...and its File card, which opens Load on the File tab (review D3: it had its own JSON-only picker).
  modules.persistence.setShowFileImport?.(() => showLoadManagerModal('file'));

  // Load → the tabbed Load Manager overlay (Browser / Google Drive / File / Paste), opened directly. The old
  // per-source dropdown items are now its tabs.
  btn('btn-load').addEventListener('click', (e) => toggleAnchored(e.currentTarget, () => showLoadManagerModal()));

  // Consolidated cloud-sync control (Google Drive) — icon + menu left of Share Link.
  setupSyncControl();

  // Display dropdown (hidden for Gantt, some options data-model only)
  setupDropdown('btn-display');
  // Re-read the toggle checkmarks each time the Display button is clicked (menu open) - Collapse Objects can be
  // changed by the per-object chevron OUTSIDE this menu, so its checked state must reflect the live graph on open.
  btn('btn-display').addEventListener('click', () => refreshViewMenuState());

  // Gap 14 (v1.12.0) — see `refreshDisplayDotIndicator()` at module scope.
  // Convenience alias inside init() so the local toggle handlers can call
  // it without prefixing.
  const _refreshDisplayDot = refreshDisplayDotIndicator;
  const btnApi = document.getElementById('btn-display-api');
  const btnLen = document.getElementById('btn-display-lengths');
  const btnKeysOnly = document.getElementById('btn-display-keys-only');
  btnApi.addEventListener('click', () => {
    const current = isDisplayFlagOn('showLabels');
    applyDisplayFlagToAll('showLabels', !current);
    updateDisplayToggleLabels();
  });
  btnLen.addEventListener('click', () => {
    const current = isDisplayFlagOn('showFieldLengths');
    applyDisplayFlagToAll('showFieldLengths', !current);
    updateDisplayToggleLabels();
  });
  // Object Relationships (Data Mapping) — view-only filter that hides/shows the
  // header-level ER relationship links so field-level mapping curves can be audited
  // in isolation. Drives canvas.setObjectRelationshipsVisible (no model mutation).
  const btnObjectRels = document.getElementById('btn-display-object-rels');
  btnObjectRels?.addEventListener('click', () => {
    const next = !modules.canvas.isObjectRelationshipsVisible();
    modules.canvas.setObjectRelationshipsVisible(next);
    btnObjectRels.classList.toggle('is-checked', next);
  });
  // Collapse Objects (Data Model / Data Mapping) — collapse EVERY DataObject to its header, or expand them all.
  // Checked only when ALL objects are collapsed (some-collapsed reads unchecked), so one click from a mixed state
  // collapses the rest. Reuses applyDisplayFlagToAll('collapsed', …) (one history batch) + the per-object resize.
  const btnCollapse = document.getElementById('btn-display-collapse');
  btnCollapse?.addEventListener('click', () => {
    const allCollapsed = dataObjectsAllCollapsed();
    applyDisplayFlagToAll('collapsed', !allCollapsed);   // not-all → collapse all (true); all → expand all (false)
    const graph = modules.graph;
    if (graph) graph.getElements().forEach(el => { if (el.get('type') === 'sf.DataObject') resizeDataObjectToFit(el); });
    updateDisplayToggleLabels();
  });
  // (Data Cloud mapping is now its own diagram TYPE — "Data Mapping" — so the old
  // per-diagram mapping-mode toggle was removed from the Display menu.)
  // Auto Sizing toggle (v1.11.6) — applies to all diagram types that support
  // embedding. Flipping the flag immediately re-fits every parent against its
  // current children (so re-enabling tightens everything that drifted while
  // disabled), or no-ops if the user just disabled it.
  const btnAutoSize = document.getElementById('btn-display-auto-size');
  const refreshAutoSizeLabel = () => {
    btnAutoSize?.classList.toggle('is-checked', isAutoSizingEnabled());
    _refreshDisplayDot();
  };
  refreshAutoSizeLabel();
  btnAutoSize?.addEventListener('click', () => {
    const next = !isAutoSizingEnabled();
    setAutoSizingEnabled(next);
    refreshAutoSizeLabel();
    // On re-enable, refit every embedding parent against its current children
    // so anything that drifted while auto-sizing was off snaps back.
    if (next) refitAllParents();
  });

  // Connector Grouping toggle (v1.11.10 — CR-5.1) — bundles links crowding the
  // same physical port into shared trunks by visual semantics. Default OFF.
  // Flipping it re-routes every link on the active graph so the change is
  // instant. Presentation-only — the graph data model is untouched.
  const btnGrouping = document.getElementById('btn-display-connector-grouping');
  const refreshGroupingLabel = () => {
    // Label is fixed ("Spread Overlapping Connectors"); state shown by the
    // checkbox icon. Checked (default) = spreading is on; unchecked = all
    // connectors converge at the port centre.
    btnGrouping?.classList.toggle('is-checked', isConnectorGroupingEnabled());
    _refreshDisplayDot();
  };
  refreshGroupingLabel();
  btnGrouping?.addEventListener('click', () => {
    setConnectorGroupingEnabled(!isConnectorGroupingEnabled());
    refreshGroupingLabel();
    rerouteAllLinks();
  });

  // Crossing Bumps toggle (CR-5.2 PoC) — EDA-style "jump over" arcs at
  // points where two connectors cross without being connected.  Pure
  // overlay rendering (no router or path mutation), so toggling just
  // pokes the overlay layer to clear / re-paint.  Default ON.
  const btnBumps = document.getElementById('btn-display-crossing-bumps');
  const refreshBumpsLabel = () => {
    btnBumps?.classList.toggle('is-checked', isCrossingBumpsEnabled());
    _refreshDisplayDot();
  };
  refreshBumpsLabel();
  btnBumps?.addEventListener('click', () => {
    setCrossingBumpsEnabled(!isCrossingBumpsEnabled());
    refreshBumpsLabel();
  });

  // Focus Dimming toggle (v1.12.4) — when off, selecting an element no
  // longer dims unrelated components/connectors. selection.js consults
  // isFocusDimmingEnabled() inside updateLinkDimming and short-circuits
  // when disabled; we call refreshDimming() here so flipping the toggle
  // re-applies (or clears) the overlay against the current selection
  // without needing the user to reselect. Default ON.
  const btnFocusDim = document.getElementById('btn-display-focus-dimming');
  const refreshFocusDimLabel = () => {
    btnFocusDim?.classList.toggle('is-checked', isFocusDimmingEnabled());
    _refreshDisplayDot();
  };
  refreshFocusDimLabel();
  btnFocusDim?.addEventListener('click', () => {
    setFocusDimmingEnabled(!isFocusDimmingEnabled());
    refreshFocusDimLabel();
    modules.selection?.refreshDimming?.();
  });

  // Show Comments (1.29.0): writes `hidden` on every review comment (js/comments.js), so the choice saves with the diagram
  // and exports, share links and embeds follow it. Offered only while the diagram HAS comments; the count names the
  // open (unresolved) ones.
  const btnComments = document.getElementById('btn-display-comments');
  const btnCommentsList = document.getElementById('btn-comments-list');
  const refreshCommentsItem = () => {
    if (!btnComments) return;
    const sum = comments.commentsSummary();
    if (btnCommentsList) btnCommentsList.style.display = sum.total ? '' : 'none';   // All Comments: the list, beside it
    btnComments.style.display = sum.total ? '' : 'none';
    btnComments.classList.toggle('is-checked', sum.total > 0 && !sum.hidden);
    const count = btnComments.querySelector('.df-display-comments__count');
    if (count) count.textContent = sum.total ? ` (${sum.open} open)` : '';
  };
  btnComments?.addEventListener('click', () => {
    comments.setCommentsHidden(!comments.commentsSummary().hidden);
    refreshCommentsItem();
  });
  btnCommentsList?.addEventListener('click', () => commentsList.toggle());
  modules.graph?.on('add remove reset change:comment', () => refreshCommentsItem());
  refreshCommentsItem();

  // "Show Tab Group Labels" (default ON) — off hides the group-pill name (icon + count only) via a body
  // class. Pure presentation; persisted in localStorage. Applied on init so it survives reloads.
  const btnGroupLabels = document.getElementById('btn-display-group-labels');
  const showGroupLabels = () => localStorage.getItem('df.showGroupLabels') !== '0';
  const applyGroupLabels = () => {
    document.body.classList.toggle('df-hide-group-labels', !showGroupLabels());
    btnGroupLabels?.classList.toggle('is-checked', showGroupLabels());
  };
  applyGroupLabels();
  btnGroupLabels?.addEventListener('click', () => {
    localStorage.setItem('df.showGroupLabels', showGroupLabels() ? '0' : '1');
    applyGroupLabels();
  });

  btnKeysOnly.addEventListener('click', () => {
    const current = isDisplayFlagOn('keyFieldsOnly');
    applyDisplayFlagToAll('keyFieldsOnly', !current);
    // Toggling keyFieldsOnly changes how many field rows render → height needs
    // to follow, and any DataObject embedded in a Container/Zone may now
    // overflow / underflow its parent. resizeDataObjectToFit runs the same
    // height calc as a field add/remove and triggers the v1.11.0 downward
    // parent-grow when applicable.
    const graph = modules.graph;
    if (graph) {
      graph.getElements().forEach(el => {
        if (el.get('type') === 'sf.DataObject') resizeDataObjectToFit(el);
      });
    }
    updateDisplayToggleLabels();
  });

  // Gantt display toggles
  btn('btn-gantt-assignee').addEventListener('click', () => {
    const current = isDisplayFlagOn('showAssignee');
    applyDisplayFlagToAll('showAssignee', !current);
    updateGanttToggleLabels();
  });
  btn('btn-gantt-progress').addEventListener('click', () => {
    const current = isDisplayFlagOn('showProgress');
    applyDisplayFlagToAll('showProgress', !current);
    updateGanttToggleLabels();
  });

  // Gantt timeline week controls — apply to every GanttTimeline on the tab. First-day-of-week cycles Sun→Sat.
  btn('btn-gantt-week-start').addEventListener('click', () => {
    const opts = [1, 0, 6]; // Monday (ISO 8601) → Sunday (Americas) → Saturday (MENA)
    const cur = ((Number(getGanttTimelineSetting('weekStartDay', 1)) % 7) + 7) % 7;
    applyToAllGanttTimelines('weekStartDay', opts[(opts.indexOf(cur) + 1) % opts.length]);
    updateGanttToggleLabels();
  });
  btn('btn-gantt-weekend-start').addEventListener('click', () => {
    const opts = [6, 5]; // Saturday (Sat–Sun weekend) → Friday (Fri–Sat weekend)
    const cur = ((Number(getGanttTimelineSetting('weekendStartDay', 6)) % 7) + 7) % 7;
    applyToAllGanttTimelines('weekendStartDay', opts[(opts.indexOf(cur) + 1) % opts.length]);
    updateGanttToggleLabels();
  });
  // Project Summary Row — a read-only overview lane at the top of every timeline.
  btn('btn-gantt-project-summary').addEventListener('click', () => {
    const cur = getGanttTimelineSetting('showProjectSummary', false) === true;
    applyToAllGanttTimelines('showProjectSummary', !cur);
    updateGanttToggleLabels();
  });

  // Sequence display toggles — diagram-wide (applies to every Participant)
  btn('btn-sequence-bottom-labels').addEventListener('click', () => {
    const current = isDisplayFlagOn('showBottomLabel');
    applyDisplayFlagToAll('showBottomLabel', !current);
    updateSequenceToggleLabels();
  });

  // Sequence Auto Layout — unify port count + align lanes so same-index ports
  // share the same canvas Y, making connectors parallel.
  btn('btn-sequence-auto-layout').addEventListener('click', () => {
    document.getElementById('display-dropdown')?.classList.remove('df-toolbar__dropdown--open');
    const plan = modules.canvas.analyzeSequenceLayout();
    if (plan.status === 'empty') {
      showToast('Add at least two actors or participants with lifelines to use Auto Layout.', 'warning', { duration: 3500 });
      return;
    }
    const run = () => {
      modules.history.startBatch();
      try { modules.canvas.applySequenceAutoLayout(plan); }
      finally { modules.history.endBatch(); }
    };
    if (plan.status === 'ok') { run(); return; }
    showSequenceAutoLayoutConfirm(plan, run);
  });

  // Auto Layout — Process diagrams use the Mermaid-style hierarchical layout
  // (DFS back-edge detection + longest-path layering + barycentric ordering),
  // which handles cycles and branching far more cleanly than the generic
  // force-directed layout. All other diagram types keep the original layout.
  //
  // v1.12.1 — switched from startBatch/endBatch wrapping to the explicit
  // `recordPositionsBatch()` helper. The old approach relied on the
  // change:position debounced merge committing before endBatch closed,
  // which was unreliable under fast consecutive auto-layouts (e.g.
  // horizontal then vertical) — pending entries could leak across
  // batches and produce a single undo collapsing both layouts. The new
  // helper snapshots positions before and after, builds one explicit
  // composite, and bypasses the merge entirely.
  const runAutoLayout = (direction, opts) => {
    const type = modules.tabs.getActiveTabType?.();
    // False when the layout found fewer than two top-level shapes to arrange (everything inside one pool, say). The
    // port snap, reroute and label passes below then stay off: they cleared vertices and reset labels on a run
    // that moved nothing, with no word to the user (review H2-5).
    let placed = true;
    const layout = () => modules.history.recordPositionsBatch(() => {
      if (type === 'datamapping') {
        // Dedicated lane layout: top-aligned lanes + 36px-spaced objects inside Layer
        // zones. Mapping links are field-port anchored, so DON'T snap them to side ports.
        placed = modules.canvas.applyDataMappingLayout() !== false;
      } else if (type === 'flow') {
        // Flow (S3): a type-owned vertical tree layout (positions only; NOT the barycentre core; it frames itself
        // via fitToCells). applyFlowLayout ALSO snaps each link's ports (bottom→top by vertical direction, Go To
        // excepted) + re-centres labels — it must NOT go through the generic snapLinksToPorts, whose "facing port"
        // heuristic side-attaches a decision's off-column branches (the reported fork side-attach).
        placed = modules.canvas.applyFlowLayout() !== false;
      } else if (type === 'process') {
        // Process uses the barycentre layered layout (now WITH full-spine straightening, auto-layout.js), in
        // the chosen direction. Full-spine keeps a flow's SPINE straight - including the branch that CONTINUES
        // after a split (Start->Process->Decision->...->Terminator reads as a line) - which is what Mermaid's
        // hierarchical layout (the previous flat-flow path) could NOT do at single-child continuations.
        // autoLayout also treats BPMN pools / subprocesses / loops as rigid container units (children translate
        // along, staying inside) AND it's the undo-tested path, so it handles flat + contained flows alike.
        placed = modules.canvas.autoLayout(direction, { align: 'barycenter' }) > 0;
        if (!placed) return;
        try { modules.mermaidImport.snapLinksToPorts(modules.graph, modules.canvas.lastLayoutAxis?.() || direction); } catch (e) { noteError('layout:snap-ports', e); }
        // Route the final pass NOW (shared bus, separation, trunk merging) so the labels below are placed on the
        // routes that will stay - otherwise the labels of two merged links landed on the same spot. Inside the batch.
        try { rerouteAllLinks(); } catch (e) { noteError('layout:reroute', e); }
        // Outcome labels ("Yes", "No, notify owner") describe the PIPE, not the target - so unlike datamodel
        // below, collision-only: a label moves off its route midpoint ONLY if it collides, and then to the
        // nearest clear point on its own path. Measured on a two-gateway BPMN fixture: two outcome labels
        // stacked at their corridor midpoints (133px^2); collision-only cleared it moving ONE label 9px,
        // where target-centring moved all four labels 17-66px for the same zero-overlap result.
        try { modules.canvas.resolveConnectorLabels({ collisionOnly: true }); } catch (e) { noteError('layout:labels', e); }
      } else if (type === 'datamodel') {
        // Data Model (1.22.0): the generic layout, with TWO deviations measured on a real 10-object data
        // graph. (a) `maxRankExtent: 0` - rank wrapping off. The M7 cap wrapped 7 same-parent siblings into
        // sub-rows spliced as consecutive ranks; every parent-to-row-2 link then had to pass THROUGH the
        // row-1 band (object links are pinned to top/bottom ports), and sfManhattan's obstacle avoidance
        // detoured it around the 380px cards - the reported wrap-around routes. One rank per depth removes
        // the obstacle; width-aware packing and subtree ordering were both simulated and do NOT (any second
        // sub-row still sits column-aligned under the first). M7 is off for every type since 2026-10-31
        // (auto-layout.js); this explicit 0 keeps data models off whatever that default becomes. (b) join labels
        // get the flow-style target-centred placement afterwards - snapLinksToPorts reseeds every label to its
        // route midpoint, which can sit on top of a card.
        // (c) `hub`: a star (one table joined to many) takes the hub layout in either direction, then every side port
        // turns to face the card at its other end (option C, 2026-10-16; auto-layout.js planHubLayout / refaceDataModelPorts).
        placed = modules.canvas.autoLayout(direction, { ...(opts || {}), maxRankExtent: 0, crossGap: DATAMODEL_COLUMN_GAP, hub: true }) > 0;
        if (!placed) return;
        try { modules.canvas.refaceDataModelPorts(); } catch (e) { noteError('layout:reface-ports', e); }
        try { modules.mermaidImport.snapLinksToPorts(modules.graph, modules.canvas.lastLayoutAxis?.() || direction); } catch (e) { noteError('layout:snap-ports', e); }
        // Data models route on the shared bus since 1.25.8, so they need the final pass before labels too (see the
        // process branch): without it 5 of mcn-consent's 40 lines moved out from under their join labels.
        try { rerouteAllLinks(); } catch (e) { noteError('layout:reroute', e); }
        try { modules.canvas.resolveConnectorLabels(); } catch (e) { noteError('layout:labels', e); }
      } else {
        // Architecture + org. snapLinksToPorts reseeds every label to its route midpoint, and until 1.22.0
        // nothing resolved them afterwards - labels could land on cards or each other. NOT the datamodel
        // mode: an architecture label ("REST", "Event Bus") or an org dotted-line label describes the PIPE,
        // so the midpoint is the semantically-right spot and only collisions need fixing. Measured (7-label
        // architecture corridor + 3-label org chart): target-centring dragged an org label 151px onto its
        // target card's axis and moved non-colliding labels 23-58px; collision-only fixed the same overlaps
        // (0 label-label, 0 label-card) moving ONLY the colliding label, 8-99px to the nearest clear spot.
        placed = modules.canvas.autoLayout(direction, opts) > 0;
        if (!placed) return;
        try { modules.mermaidImport.snapLinksToPorts(modules.graph, modules.canvas.lastLayoutAxis?.() || direction); } catch (e) { noteError('layout:snap-ports', e); }
        try { rerouteAllLinks(); } catch (e) { noteError('layout:reroute', e); }   // final routes first: see the process branch
        try { modules.canvas.resolveConnectorLabels({ collisionOnly: true }); } catch (e) { noteError('layout:labels', e); }
      }
    }, () => { try { modules.canvas.fitContent(); } catch {} });   // re-fit on undo/redo so the camera follows the layout
    // First step (owner decision, 2026-10-15): a shape lying wholly inside a frame's body but embedded nowhere is
    // embedded into that frame, so it moves with the frame instead of being laid out on its own
    // (embedding.js captureEnclosedShapes). Not on a flow: its stage bands and Group zones frame their cards without
    // embedding them, by design. The embeds join the layout's undo step. When nothing moved they are put back unseen,
    // so that run still changes nothing, and so does a layout that threw (`ran`).
    let capture = null, ran = false;
    modules.history.startBatch();
    try {
      if (type !== 'flow') capture = modules.canvas.captureEnclosedShapes();
      layout();
      ran = true;
    } finally {
      if (capture && ran && placed) {
        modules.canvas.commitCaptured(capture);
        const { pairs } = capture;
        modules.history.recordCommand(() => modules.canvas.setCaptured(pairs, false), () => modules.canvas.setCaptured(pairs, true));
      } else if (capture) modules.canvas.releaseCaptured(capture);
      modules.history.endBatch();
    }
    document.getElementById('display-dropdown')?.classList.remove('df-toolbar__dropdown--open');
    if (!placed) {
      // Stacked pools move as one (review S3-1), so two pools with everything inside also land here.
      const pools = type === 'process' ? ' Stacked pools count as one.' : '';
      showToast(`Nothing moved: Auto Layout arranges top-level shapes, and this diagram has fewer than two.${pools} Shapes inside a container keep their places.`, 'info', { duration: 5000 });
    }
  };
  btn('btn-auto-layout-h').addEventListener('click', () => runAutoLayout('horizontal'));
  btn('btn-auto-layout-v').addEventListener('click', () => runAutoLayout('vertical'));
  // The promoted single "Auto Layout" (Data Model / Architecture / Org): Layered = barycentre
  // cross-alignment (children under parents). detectAxis reads the flow axis from the diagram's own
  // geometry (Stage C M2) instead of forcing vertical, so a left→right lane design isn't rotated into
  // a column; 'vertical' stays the fallback when the axis can't be read.
  btn('btn-auto-layout-layered')?.addEventListener('click', () => runAutoLayout('vertical', { align: 'barycenter', detectAxis: true }));
  // The same choice display-options.js makes for the menu: Data Mapping's lane layout ("Auto Layout" = the horizontal
  // entry), Process's Horizontal (BPMN reads left to right), and the layered run for the promoted types.
  _primaryAutoLayout = () => {
    const type = modules.tabs.getActiveTabType?.();
    if (type === 'gantt' || type === 'sequence') return false;
    if (type === 'datamapping' || type === 'process') runAutoLayout('horizontal');
    else runAutoLayout('vertical', { align: 'barycenter', detectAxis: true });
    return true;
  };

  // Re-face Connectors — a standalone tidy that re-attaches every link to the side port facing its other
  // end (the mermaid-import port heuristic, reused). Node positions are untouched; hand-routed links (manual
  // vertices) are skipped. recordPositionsBatch snapshots + diffs the source/target endpoints so the whole
  // re-port is ONE undo step (same path snapLinksToPorts rides after auto-layout); change:source/target then
  // reroutes each link. rerouteAllLinks() forces the redraw immediately rather than waiting on the rAF cascade.
  btn('btn-reface-connectors')?.addEventListener('click', () => {
    let changed = 0;
    modules.history.recordPositionsBatch(() => {
      try { changed = modules.mermaidImport.refaceConnectors(modules.graph); } catch (e) { noteError('layout:reface', e); }
    });
    rerouteAllLinks();
    showToast(
      changed > 0
        ? `Re-faced ${changed} connector${changed === 1 ? '' : 's'} to face their targets ✓`
        : 'Connectors already face their targets - nothing to re-face.',
      changed > 0 ? 'success' : 'info',
    );
    document.getElementById('display-dropdown')?.classList.remove('df-toolbar__dropdown--open');
  });

  // Help menu — consolidates the old standalone ? (guided tour) + i (about) icons + What's new into ONE
  // dropdown. btn-help-tour is wired in walkthrough.js (start); the other two here.
  setupDropdown('btn-help');
  btn('btn-help-whatsnew')?.addEventListener('click', () => showWhatsNewNow());
  btn('btn-help-ai')?.addEventListener('click', () => openAiModal());
  btn('btn-help-sfmeta')?.addEventListener('click', () => openSfMetadataModal());
  btn('btn-help-shortcuts')?.addEventListener('click', () => openShortcutsModal());
  btn('btn-help-diagnostics')?.addEventListener('click', () => openDiagnosticsModal(modules));
  btn('btn-help-about')?.addEventListener('click', () => showAboutModal());

  // Change Review — close the Display menu, then open the baseline picker.
  btn('btn-present').addEventListener('click', () => { modules.present.enter(); });
  btn('btn-review-changes').addEventListener('click', () => {
    document.getElementById('display-dropdown')?.classList.remove('df-toolbar__dropdown--open');
    openReviewPicker();
  });

  // Diagram | Table view switch (Data Mapping)
  btn('btn-view-diagram').addEventListener('click', () => setViewMode('diagram'));
  btn('btn-view-table').addEventListener('click', () => setViewMode('table'));

  // Map bridge (Data Model only) — clone this model into a new Data Mapping diagram,
  // wrapping every object in a default "Source" layer. tabs.cloneToMappingTab() owns
  // the deep-clone + atomic load; here we just trigger it and confirm via a toast.
  document.getElementById('btn-map-bridge')?.addEventListener('click', () => {
    const newId = modules.tabs?.cloneToMappingTab?.();
    if (newId) showToast('Mapped - objects cloned into a new Data Mapping diagram.', 'success');
    else showToast('Nothing to map - add at least one object first.', 'info');
  });

  // Animate Connectors toggle — a standard Display checkbox (default OFF). While on, the "Export as Image"
  // overlay swaps PNG→GIF and hides static WEBP (it reads `.df-animate-flow` when it opens).
  btn('btn-animate-flow').addEventListener('click', () => {
    const paperEl = document.getElementById('paper');
    const isOn = paperEl.classList.toggle('df-animate-flow');
    document.getElementById('btn-animate-flow')?.classList.toggle('is-checked', isOn);
    if (isOn) startFlowAnimation(); else stopFlowAnimation();
  });

  // Update Display menu when tab changes
  if (modules.tabs) {
    modules.tabs.onChange(() => { updateDisplayMenuVisibility(); refreshDisplayDotIndicator(); });
    updateDisplayMenuVisibility();
  }

  // Undo / Redo
  btn('btn-undo').addEventListener('click', () => modules.history.undo());
  btn('btn-redo').addEventListener('click', () => modules.history.redo());

  modules.history.onChange(() => {
    const canUndo = modules.history.canUndo();
    const canRedo = modules.history.canRedo();
    btn('btn-undo').disabled = !canUndo;
    btn('btn-redo').disabled = !canRedo;
    // Sync mobile undo button
    const undoM = document.getElementById('btn-undo-mobile');
    if (undoM) undoM.disabled = !canUndo;
    // Sync hamburger menu undo/redo items
    const hMenu = document.getElementById('hamburger-menu');
    if (hMenu) {
      const hUndo = hMenu.querySelector('[data-action="undo"]');
      const hRedo = hMenu.querySelector('[data-action="redo"]');
      if (hUndo) hUndo.disabled = !canUndo;
      if (hRedo) hRedo.disabled = !canRedo;
    }
    // An undone or redone View flag (showBottomLabel, showAssignee, collapse) changes the menu's checkmarks and dot.
    refreshViewMenuState();
  });

  // Zoom
  btn('btn-zoom-in').addEventListener('click', () => modules.canvas.zoomIn());
  btn('btn-zoom-out').addEventListener('click', () => modules.canvas.zoomOut());
  btn('btn-zoom-fit').addEventListener('click', () => modules.canvas.fitContent());
  document.getElementById('zoom-level')?.addEventListener('click', () => modules.canvas.resetZoom?.());

  // Grid toggle
  // Snap to Grid — moved out of the center toolbar into the Display menu (v1.19.0).
  // Toggles the dot grid AND the drag-snap (paper gridSize 4 vs 1). Default ON.
  const btnSnapGrid = document.getElementById('btn-display-snap-grid');
  const refreshSnapGridLabel = () => {
    btnSnapGrid?.classList.toggle('is-checked', isGridVisible());
    _refreshDisplayDot();
  };
  refreshSnapGridLabel();
  btnSnapGrid?.addEventListener('click', () => {
    modules.canvas.toggleGrid();
    refreshSnapGridLabel();
  });

  // Theme toggle (system -> light -> dark). The repaint runs on EVERY resolved-theme change, not on the click:
  // in system mode the OS can switch the theme with no click at all.
  btn('btn-theme').addEventListener('click', () => modules.theme.toggle());
  modules.theme.onChange(() => {
    // Update grid color after theme change
    if (modules.canvas.refreshGrid) modules.canvas.refreshGrid();
    // Update icons on elements that use default (non-custom) label color
    if (modules.canvas.refreshIcons) modules.canvas.refreshIcons();
  });

  // Stencil toggle (class state managed by stencil module)
  btn('btn-toggle-stencil').addEventListener('click', () => {
    modules.stencil.toggle();
  });

  // (The Load overlay is a buildModal instance now — it wires its own close/escape; no static-modal close here.)

  // About modal (opened from the Help menu's "About" item, wired above; this is the modal's own close button)
  btn('btn-close-about').addEventListener('click', hideAboutModal);
  btn('about-modal-overlay').addEventListener('click', hideAboutModal);

  // Mobile fit-to-content button (duplicate of btn-zoom-fit)
  const fitMobile = document.getElementById('btn-zoom-fit-mobile');
  if (fitMobile) {
    fitMobile.addEventListener('click', () => modules.canvas.fitContent());
  }

  // Mobile undo button
  const undoMobile = document.getElementById('btn-undo-mobile');
  if (undoMobile) {
    undoMobile.addEventListener('click', () => modules.history.undo());
  }

  // Hamburger menu
  setupHamburgerMenu();

  // Close dropdowns on outside click
  document.addEventListener('click', (evt) => {
    document.querySelectorAll('.df-toolbar__dropdown--open').forEach(dd => {
      if (!dd.contains(evt.target)) dd.classList.remove('df-toolbar__dropdown--open');
    });
    // Also close hamburger menu
    const hWrap = document.querySelector('.df-toolbar__hamburger-wrap');
    if (hWrap && !hWrap.contains(evt.target)) {
      hWrap.classList.remove('df-toolbar__hamburger-wrap--open');
      const hBtn = document.getElementById('btn-hamburger');
      if (hBtn) hBtn.setAttribute('aria-expanded', 'false');
    }
  });

  // Adaptive zoom centering — switch to compact mode if overlap detected
  setupToolbarCentering();
}

// --- Dropdown helpers ---

// --- Load Modal ---

/**
 * Build the inline import-summary copy shown at the top of the Load modal right
 * after a bundle import. Leads with diagrams (this modal lists diagrams); a
 * trailing clause covers templates, which land in the stencil, not this list.
 */
// Shared "Drive sign-in needed" affordance for PASSIVE Drive surfaces (Load → Drive tab, Version history). ONE
// consistent look: an orange, centred "Sign in to Google Drive" button on its own line. Surfaces gate on
// `isSignedIn()` (a pure token check — NO getToken, so it can't pop OR briefly flash Google's account picker;
// see GOTCHAS 2.7c) and render this when there's no live token. The button is the ONLY place auth fires, and
// only on the user's click; `onSignedIn` re-renders the surface once a token lands.
// --- Load Manager (tabbed overlay: Browser / Google Drive / File / Paste) ---
// One overlay replaces the old Load dropdown + its three separate modals. Each tab renders into a shared pane
// and installs its own footer. The legacy entry names (showLoadModal / showDriveLibraryModal /
// showPasteImportModal) survive as thin redirects so the persistence callbacks + the New-Diagram modal keep
// working unchanged. `importStats` (optional) is passed by persistence right after a bundle import to render a
// transient success summary on the Browser tab.
// --- Sequence Auto Layout Confirmation Modal ---
// Shown when the current port counts differ across lanes (or any lane has
// custom port ratios) AND there are connectors that might shift. Lists each
// lane whose port layout will be regenerated so the user can see the impact
// before committing.
function showSequenceAutoLayoutConfirm(plan, onConfirm) {
  document.querySelector('.df-seq-autolayout-modal')?.remove();

  const rows = plan.mismatches.map(m => {
    const reason = m.hasCustomRatios
      ? `${m.count} ports, custom spacing`
      : `${m.count} port${m.count === 1 ? '' : 's'}`;
    return `
      <div class="df-modal__row">
        <span class="df-modal__row-name" style="flex:1">${escHtml(m.label)}</span>
        <span style="color:var(--text-secondary);font-size:12px">${escHtml(reason)} → ${plan.targetCount} evenly-spaced</span>
      </div>`;
  }).join('');

  const { footer, close } = buildModal({
    title: 'Auto Layout may shift connectors',
    className: 'df-save-modal df-seq-autolayout-modal',
    dialogClass: 'df-save-modal__dialog', // 520px
    bodyHtml: `
      <p style="margin:0 0 12px 0;color:var(--text-secondary);font-size:13px;line-height:1.5">
        Every lane will be set to <strong>${plan.targetCount} evenly-spaced ports</strong> so connectors between same-index ports become parallel. The lanes below will have their port layout regenerated - existing connectors on those lanes may move vertically.
      </p>
      <div class="df-modal__row-list">${rows}</div>`,
    footerHtml: '<button class="df-modal__btn df-modal__btn--primary df-seq-autolayout-apply" style="margin-left:auto">Apply Auto Layout</button>',
  });
  footer.querySelector('.df-seq-autolayout-apply').addEventListener('click', () => {
    close();
    onConfirm();
  });
}

// --- Load from Paste (unified) Modal ---
// One box that auto-detects Diagramforce JSON (single diagram / export bundle / templates) vs Mermaid code and
// loads either. Live feedback names the recognised format + target; unrecognised input is reported inline.
// Replaced the separate "Paste JSON" + "Paste Mermaid" modals (item 11). Mermaid → Diagramforce mappings:
/** Multi-select Save / Share to Google Drive — pick which OPEN diagrams to push to the user's
 *  own Drive, and optionally create "anyone with the link" share links. Reuses the Export
 *  Manager's row + select-all pattern. The active diagram is pre-selected, so "save this one"
 *  stays one click. Signs in once for the whole batch (handled in remoteStore.saveTabsToDrive). */
// SAVE MANAGER — the per-open-diagram "where is this saved, and save it" surface (the template for the future
// Share / Load managers). Lists every NON-EMPTY open diagram with a shape count and a chip per storage backend
// — Browser · My Drive · Shared Drive — and saves the checked rows to any available destination. The three
// chips map 1:1 to the three save actions. Drive controls appear only when Drive is configured; a Browser-only
// user sees just the Browser chip + a "Save to Browser" button. Sharing is intentionally NOT here — it lives in
// the Share Manager (Share as URL / the Drive share dialog), per the Save / Share / Load split.
// "Your Drive diagrams" — the personal library of the user's own masters in their My-Drive Diagramforce
// folder. List → Open / Delete (trash). Async (network + auth), so it owns its loading/empty/error states.

// ── Change Review (NBA-1, v1.19.0) — NON-DESTRUCTIVE diff visualisation ──────────────────────
// Pick a baseline (a Drive revision of THIS diagram, or another open tab), diff it against the live
// canvas, and tint Added / Changed / Removed via the transient review overlay (review-overlay.js).
// No model mutation, no dirty flag, no history. One review at a time; Escape or the bar exits.

// ── Keyboard shortcuts reference (Help → Keyboard shortcuts) ─────────────────
// Renders SHORTCUT_GROUPS / MOUSE_TIPS / RIGHT_CLICK_TIPS (single source of truth in keyboard.js) as a modal.
// Combos run through kbd() so macOS shows ⌘-glyphs and other platforms show Ctrl/Alt words.
function openShortcutsModal() {
  // kbd('+') would split to nothing (it splits on '+'); the +/- zoom keys are platform-neutral single keys.
  // "Left / Right" lists alternative keys: one badge each, joined by a slash.
  const keyBadges = (combo) => {
    if (combo === '+' || combo === '-') return `<kbd class="df-kbd">${escHtml(combo)}</kbd>`;
    if (combo.includes(' / ')) return combo.split(' / ').map(keyBadges).join('<span class="df-kbd-sep">/</span>');
    return kbd(combo).split('+').map((k) => `<kbd class="df-kbd">${escHtml(k)}</kbd>`).join('<span class="df-kbd-sep">+</span>');
  };
  const row = (combo, desc) => `<div class="df-shortcuts__row"><span class="df-shortcuts__keys">${keyBadges(combo)}</span><span class="df-shortcuts__desc">${escHtml(desc)}</span></div>`;
  const plainRow = (k, d) => `<div class="df-shortcuts__row"><span class="df-shortcuts__keys df-shortcuts__keys--plain">${escHtml(k)}</span><span class="df-shortcuts__desc">${escHtml(d)}</span></div>`;
  const group = (g) => `<div class="df-shortcuts__group"><h3>${escHtml(g.title)}</h3>${g.items.map(([c, d]) => row(c, d)).join('')}</div>`;
  let bodyHtml = `<div class="df-shortcuts__grid">${SHORTCUT_GROUPS.map(group).join('')}</div>`;
  bodyHtml += `<div class="df-shortcuts__group df-shortcuts__group--wide"><h3>Mouse</h3>${MOUSE_TIPS.map(([k, d]) => plainRow(k, d)).join('')}</div>`;
  bodyHtml += `<div class="df-shortcuts__group df-shortcuts__group--wide"><h3>Right-click&hellip;</h3>${RIGHT_CLICK_TIPS.map(([k, d]) => plainRow(k, d)).join('')}</div>`;
  const { footer, close } = buildModal({
    title: 'Keyboard shortcuts', width: '480px', className: 'df-shortcuts-modal', bodyHtml,
    // margin-left:auto - the Help menu's three modals must dismiss the same way. This one sat bottom-LEFT
    // while What's New and Diagram with AI sat bottom-right; one dropdown offering three different exits.
    footerHtml: '<button class="df-modal__btn df-modal__btn--accent df-shortcuts__done" style="margin-left:auto">Got it</button>',
  });
  footer?.querySelector('.df-shortcuts__done')?.addEventListener('click', () => close());
}

// ── "Diagram with AI" (Help menu) ───────────────────────────────────────────
// Discoverability, not new capability: the Claude skill and the LLM JSON spec both shipped in 1.20.x/1.21.0
// and were reachable only from a What's-New entry that scrolls away the moment the next release lands.
//
// Both assets are served from THIS origin (they are part of the deployed file set), so Download is a plain
// `download` link - no fetch, no CSP exception, no CORS. View goes to GitHub, which renders Markdown and shows
// history; the raw same-origin URL would just dump text in a tab.
/** The marketplace the plugin is published in (1.28.0): github.com/MateuszDabrowski/claude, name `mateuszdabrowski`.
 *  It reads the plugin folder from the prod repo, so each promote publishes the new version. */
export const AI_MARKETPLACE = 'MateuszDabrowski/claude';
// Owner calls: the UPLOAD leads (2026-12-01, reversing 2026-11-29's "the marketplace leads"). Updating from a
// marketplace in the Claude app is buried - Plugins > the marketplace at the very bottom > Add > Manage marketplaces >
// ... > Check for updates > back > the plugin > Update - where an upload is the same three steps every time, and the
// skill already says when a newer version is out. The marketplace stays for Claude Code, where updating is one command.
// The alternatives are each COLLAPSED under a title that names who it is for; "If you don't use Claude" comes first: a
// small phone (360 x 740) shows only the first title above the fold.
const AI_PLUGIN = {
  id: 'skill', file: 'claude-plugin/diagramforce.plugin',
  view: 'https://github.com/MateuszDabrowski/diagramforce/tree/main/claude-plugin/diagramforce',
};
const AI_ASSETS = [
  {
    id: 'spec',
    who: 'If you don\'t use Claude',
    title: 'Author diagrams with any LLM',
    blurb: 'Not using Claude? Hand the published JSON format to any model. The diagram it writes opens here complete, straight from a file or a paste.',
    file: 'DIAGRAM_JSON_SPEC.md',
    view: 'https://github.com/MateuszDabrowski/diagramforce/blob/main/DIAGRAM_JSON_SPEC.md',
    downloadLabel: 'Download spec',
  },
];
const AI_DL_KEY = (id) => `df.ai.downloaded.${id}`;

/** Remember WHICH RELEASE the user downloaded, so a later visit can say the copy they hold is behind.
 *  Deliberately per-browser and advisory: it cannot know about a download on another machine, so the copy
 *  must never claim the asset IS stale - only that a newer one exists here. */
function aiStaleNote(id) {
  const current = pctx.appVersion;
  let had = null;
  try { had = localStorage.getItem(AI_DL_KEY(id)); } catch { /* private mode */ }
  if (!had || !current || compareSemver(had, current) >= 0) return '';
  return `<p class="df-ai__stale">You downloaded the <strong>${escHtml(had)}</strong> copy in this browser. Current is <strong>${escHtml(current)}</strong> - worth re-downloading.</p>`;
}

function openAiModal() {
  // Each alternative is a <details>, closed unless this browser holds a copy that is behind (the note must be seen).
  const section = (a) => {
    const stale = aiStaleNote(a.id);
    return `
    <details class="df-ai__item df-ai__more" data-ai-more="${escHtml(a.id)}"${stale ? ' open' : ''}>
      <summary class="df-ai__who">${escHtml(a.who)}</summary>
      <h3 class="df-ai__title">${escHtml(a.title)}</h3>
      <p class="df-ai__blurb">${escHtml(a.blurb)}</p>
      ${stale}
      <!-- View is the SECONDARY action - a plain text link, not a second button competing with Download for
           the eye. Download is the one the user came for, so it takes the button and the right-hand slot. -->
      <div class="df-ai__actions">
        <a class="df-ai__view" href="${escHtml(a.view)}" target="_blank" rel="noopener">View on GitHub</a>
        <a class="df-modal__btn df-modal__btn--link-outline df-ai__dl" href="./${escHtml(a.file)}" download data-ai="${escHtml(a.id)}">${escHtml(a.downloadLabel)}</a>
      </div>
    </details>`;
  };
  // The main route: what the plugin does, then the upload in three steps, and how an update works. A copy taken in this
  // browser that is behind the release is flagged here (aiStaleNote).
  const main = `
    <section class="df-ai__item df-ai__item--main">
      <h3 class="df-ai__title">Build diagrams with Claude</h3>
      <p class="df-ai__blurb">Describe a diagram, show Claude a screenshot, or point it at your Salesforce org, and the free Diagramforce plugin hands back a diagram ready to open.</p>
      <ol class="df-ai__steps">
        <li>Download the plugin.</li>
        <li>In Claude, open <strong>Plugins &gt; Add &gt; Upload plugin</strong>.</li>
        <li>Choose <code class="df-ai__code">diagramforce.plugin</code>.</li>
      </ol>
      <p class="df-ai__blurb df-ai__desk">To update, do the same with the newer file: it replaces the old one. Claude says when a newer version is out.</p>
      <p class="df-ai__blurb df-ai__desk">Diagramforce is also in a plugin marketplace, for Claude Code and the Claude app: <a href="#" class="df-ai__jump" data-ai-jump="code">install from the marketplace</a>.</p>
      ${aiStaleNote(AI_PLUGIN.id)}
      <div class="df-ai__actions">
        <a class="df-ai__view" href="${escHtml(AI_PLUGIN.view)}" target="_blank" rel="noopener">View on GitHub</a>
        <a class="df-modal__btn df-modal__btn--accent df-ai__dl" href="./${escHtml(AI_PLUGIN.file)}" download data-ai="${escHtml(AI_PLUGIN.id)}">Download plugin</a>
      </div>
    </section>`;
  // The marketplace, for whoever prefers one: in Claude Code an update is one command (auto-update is off for a
  // marketplace that is not Anthropic's until turned on in /plugin); in the Claude app its update path is the long one,
  // which is why the upload leads (owner, 2026-12-01). The main section points here (owner, 2026-12-04: "upload, with a
  // hint that there is also marketplace, and then the LLM spec alternative").
  const code = `
    <details class="df-ai__item df-ai__more" data-ai-more="code">
      <summary class="df-ai__who">If you prefer a marketplace</summary>
      <h3 class="df-ai__title">Install from the marketplace</h3>
      <p class="df-ai__blurb"><strong>Claude Code:</strong> run <code class="df-ai__code">claude plugin marketplace add ${escHtml(AI_MARKETPLACE)}</code>, then <code class="df-ai__code">claude plugin install diagramforce@mateuszdabrowski</code>. Update with <code class="df-ai__code">claude plugin update diagramforce@mateuszdabrowski</code>, or turn on auto-update for the marketplace in <code class="df-ai__code">/plugin</code> &gt; Marketplaces.</p>
      <p class="df-ai__blurb"><strong>Claude app:</strong> add the marketplace by its name (Copy marketplace) in <strong>Plugins</strong>, the marketplace at the very bottom, <strong>Add &gt; Manage marketplaces</strong>. It updates from the same place: <strong>... &gt; Check for updates</strong>, then <strong>Update</strong> on Diagramforce.</p>
      <div class="df-ai__actions">
        <a class="df-ai__view" href="https://github.com/${escHtml(AI_MARKETPLACE)}" target="_blank" rel="noopener">View on GitHub</a>
        <button type="button" class="df-modal__btn df-modal__btn--link-outline df-ai__copy">Copy marketplace</button>
      </div>
    </details>`;
  const { body, footer, close } = buildModal({
    title: 'Diagram with AI', width: '500px', className: 'df-ai-modal',
    bodyHtml: main + `<div class="df-ai__alts">${AI_ASSETS.map(section).join('')}${code}</div>`,
    footerHtml: '<button class="df-modal__btn df-ai__done" style="margin-left:auto">Got it</button>',
  });
  // Stamp on click, not on some "download finished" event - there isn't one for a `download` anchor, and a
  // click is the honest signal ("you took a copy of this release"). Never blocks the navigation.
  body?.querySelectorAll('.df-ai__dl').forEach((a) => a.addEventListener('click', () => {
    try { localStorage.setItem(AI_DL_KEY(a.dataset.ai), pctx.appVersion || ''); } catch { /* private mode */ }
  }));
  const copy = body?.querySelector('.df-ai__copy');
  copy?.addEventListener('click', () => {
    const done = () => { copy.textContent = 'Copied'; setTimeout(() => { copy.textContent = 'Copy marketplace'; }, 1500); };
    const failed = () => {
      // Select the command holding the name so a manual copy is one keystroke away.
      const codeEl = body.querySelector('[data-ai-more="code"] .df-ai__code');
      try { const r = document.createRange(); r.selectNodeContents(codeEl); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); } catch { /* no selection API */ }
      showToast('Could not copy automatically. The name is selected: copy it with Cmd+C or Ctrl+C.', 'warning');
    };
    try { navigator.clipboard.writeText(AI_MARKETPLACE).then(done, failed); } catch { failed(); }
  });
  // The main section's marketplace hint opens that section and brings it into view.
  body?.querySelector('.df-ai__jump')?.addEventListener('click', (e) => {
    e.preventDefault();
    const more = body.querySelector(`[data-ai-more="${e.currentTarget.dataset.aiJump}"]`);
    if (!more) return;
    more.open = true;
    more.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  });
  footer?.querySelector('.df-ai__done')?.addEventListener('click', () => close());
}

// ── "Use SF Metadata" (Help menu, 1.22.0) ───────────────────────────────────
// The org-import release made "what real metadata can this draw?" the most useful question a new user can
// ask, and the answer was scattered across What's New entries and the GitHub README. One permanent entry,
// same shape as Diagram with AI (whose classes it reuses - same visual pattern, one set of CSS to keep right).
// Routes are honest about WHERE they run: the paste routes are in-app; the org-querying ones need the skill.
const SF_META = [
  {
    title: 'Salesforce Flows',
    blurb: 'Drop a flow anywhere on the window, or into Load - either its .flow-meta.xml source file or the Tooling API response. Diagramforce draws every element, decision outcome, fault path and Go To, positioned the way Flow Builder had it. With the Claude skill and org access, the summary card links back to Flow Builder and marketing sends name their CMS asset, consent subscription and segment.',
  },
  {
    title: 'Objects into a Data Model',
    blurb: 'Run one FieldDefinition query that names your objects and paste the result into Load. You get a Data Model with a card per object, keys marked, and a line for each lookup between them, and you choose which fields to show. Data 360 works the same way: one REST call returns every data model object, and Load asks which ones to draw. The Claude plugin goes further: it picks the objects and fields from what you describe.',
  },
  {
    title: 'Context Definitions',
    blurb: 'Fetch one context definition with a single REST call and paste it into Load. You get the objects each mapping reads, the context nodes with every attribute\'s tags, and a connector for each attribute mapping. Choose the mappings to show, Quote and Order side by side for example.',
  },
  {
    title: 'Data 360 Transforms',
    blurb: 'Fetch one batch data transform with a single REST call and paste it into Load. You get a Flow diagram with a card per step, laid out as on the transform canvas: inputs, filters, transforms, appends, joins, aggregates and outputs, each card holding its settings, such as filter conditions, join keys and formulas.',
  },
  {
    title: 'Agentforce Agents',
    blurb: 'Run one query and paste the result into Load, or paste one agent\'s retrieved metadata file. You get an Architecture diagram of each agent: its topics with their actions, and the flows, Apex classes and prompt templates the actions call, each drawn once so a shared flow shows every caller. The query covers every agent and names your own targets by record id; the metadata file names them.',
  },
  {
    title: 'Data 360 Calculated Insights',
    blurb: 'Fetch your calculated insights with one REST call and paste the response into Load, then pick one. You get a Data Mapping of its SQL: the data model objects it reads with the columns it uses, the insight with each column marked dimension or measure and traced to its sources, and a Venn of what its joins return.',
  },
  {
    title: 'Data 360 Latency',
    blurb: 'Run five read-only list requests and paste the responses into Load. Pick the data stream a record arrives through and the jobs it waits for (identity resolution, calculated insights, a segment and its activation) and when it is created. You get a Gantt timeline in hours: each job repeating on its schedule in the org, and the record\'s path to the moment it is usable, or to the job that never runs on its own.',
  },
  {
    title: 'Data 360 Semantic Models',
    blurb: 'Fetch one semantic model with a single REST call and paste it into Load, then pick the objects to draw. You get a Data Model of the model\'s objects with their dimensions and measures, its logical views, and its joins, marked many-to-one, many-to-many or one-to-one. Many of those joins exist only in the model, not between the data model objects themselves. Or trace the model\'s metrics: a Data Mapping of each metric through its calculated fields to the object fields they read, every line carrying its formula or filter.',
  },
  {
    title: 'SQL Queries',
    blurb: 'Paste a SELECT from a Marketing Cloud Query Activity, Data 360 or a warehouse into Load, or drop its .sql file. You get a Data Mapping with a card per table and the columns the query reads, a line for each join, the result columns with where each comes from, and a Venn of the rows the joins and the WHERE return.',
  },
  {
    title: 'Data 360 Mappings',
    blurb: 'Retrieve your ObjectSourceTargetMap metadata, or save one REST call, and paste it into Load. Diagramforce draws the chain from data stream to data lake object to data model object, one connector per mapped field. Formulas sit on their own Data Stream card, wired to the source fields they read, and with org access every card gets its real category.',
  },
  {
    title: 'Data Graphs',
    blurb: 'Fetch a data graph definition with one REST call and paste it in. You get the root, every related object, the join named on each connector, and a facts card recording what the graph is for.',
  },
  {
    title: 'Role Hierarchy',
    blurb: 'Run one UserRole query with the Salesforce CLI and paste the result into Load. You get an Org Chart with a card per role, showing who holds it, how many people share it, or that it is vacant. Portal roles are skipped unless you keep them, and the Claude skill can draw a single branch of a large org.',
  },
];

function openSfMetadataModal() {
  const section = (a) => `
    <section class="df-ai__item">
      <h3 class="df-ai__title">${escHtml(a.title)}</h3>
      <p class="df-ai__blurb">${escHtml(a.blurb)}</p>
    </section>`;
  const { body, footer, close } = buildModal({
    title: 'Use Salesforce Metadata', width: '480px', className: 'df-sfmeta-modal',
    // "Everything stays on your machine" is the accurate claim - the browser tab and the Salesforce CLI both
    // run locally, and Diagramforce has no server. (An earlier draft said "nothing is uploaded anywhere",
    // which the owner rightly flagged: you DO load the CLI's file into the browser. That is still your
    // machine, so say that instead.)
    bodyHtml: `<p class="df-ai__blurb" style="margin-bottom:4px">Diagramforce draws diagrams from your real Salesforce metadata, and everything stays on your machine: files you paste or drop open right here in the browser, and org queries run through the Salesforce CLI, driven by the <a href="#" class="df-ai__view df-sfmeta__ai-link">Claude plugin</a>. Diagramforce has no server to send anything to.</p>${SF_META.map(section).join('')}`,
    footerHtml: '<button class="df-modal__btn df-modal__btn--accent df-sfmeta__done" style="margin-left:auto">Got it</button>',
  });
  // The skill mention is a LINK, not a "see above" - it closes this modal and opens Diagram with AI, where
  // the download lives.
  body?.querySelector('.df-sfmeta__ai-link')?.addEventListener('click', (e) => {
    e.preventDefault();
    close();
    openAiModal();
  });
  footer?.querySelector('.df-sfmeta__done')?.addEventListener('click', () => close());
}

// --- Shared modal helpers ---

/** Wire up select-all checkbox + action button for any modal with row checkboxes.
 *  The check-all can live in the list header (top) or the footer; the action
 *  button is in the footer. */
// Focus-trap handles for the two statically-rendered modals (about + load).
// Stored module-scope so the show/hide pair on each can release cleanly.
let _aboutTrapRelease = null;

function showAboutModal() {
  const el = document.getElementById('about-modal');
  el.classList.remove('df-modal--hidden');
  document.body.classList.add('df-modal-open');
  _aboutTrapRelease = trapFocus(el, { onEscape: hideAboutModal });
}

function hideAboutModal() {
  _aboutTrapRelease?.(); _aboutTrapRelease = null;
  document.getElementById('about-modal').classList.add('df-modal--hidden');
  document.body.classList.remove('df-modal-open');
}

// ── Diagram | Table view switch (Data Mapping) ──────────────────────────────
function setupHamburgerMenu() {
  const hBtn = document.getElementById('btn-hamburger');
  const hWrap = hBtn?.closest('.df-toolbar__hamburger-wrap');
  if (!hBtn || !hWrap) return;

  hBtn.addEventListener('click', (evt) => {
    evt.stopPropagation();
    const isOpen = hWrap.classList.toggle('df-toolbar__hamburger-wrap--open');
    hBtn.setAttribute('aria-expanded', String(isOpen));
  });

  const menu = document.getElementById('hamburger-menu');
  if (!menu) return;

  menu.addEventListener('click', (evt) => {
    const item = evt.target.closest('[data-action]');
    if (!item) return;
    const action = item.dataset.action;

    // Close hamburger after action
    hWrap.classList.remove('df-toolbar__hamburger-wrap--open');
    hBtn.setAttribute('aria-expanded', 'false');

    switch (action) {
      // Save + Load open their full-overlay managers directly (mobile-friendly as-is); Display still surfaces
      // its desktop dropdown as a mobile overlay so every toggle is reachable.
      case 'save':
        showSaveManagerModal();
        break;
      case 'load':
        showLoadManagerModal();
        break;
      case 'display':
        refreshViewMenuState();   // the desktop button's open-time refresh never runs on this route
        openDropdownAsMobileOverlay(document.getElementById('display-dropdown'));
        break;
      case 'view-toggle':
        // Diagram|Table switch (Mapping, Model, Gantt, Flow) - the desktop segmented control lives in
        // .df-toolbar__left (hidden on mobile), so surface it here.
        setViewMode(modules.tableView?.isActive?.() ? 'diagram' : 'table');
        break;
      case 'map-bridge':
        // Delegate to the (mobile-hidden) desktop Map button's wired handler.
        document.getElementById('btn-map-bridge')?.click();
        break;
      case 'undo':
        modules.history.undo();
        break;
      case 'redo':
        modules.history.redo();
        break;
      case 'share':
        modules.persistence.shareAsURL();
        break;
      case 'theme':
        modules.theme.toggle();   // the canvas repaint is the theme.onChange listener registered above
        break;
      case 'walkthrough':
        document.getElementById('btn-help-tour')?.click();
        break;
      case 'whatsnew':
        showWhatsNewNow();
        break;
      case 'ai':
        openAiModal();
        break;
      case 'sfmeta':
        openSfMetadataModal();
        break;
      case 'diagnostics':
        openDiagnosticsModal(modules);
        break;
      case 'about':
        showAboutModal();
        break;
    }
  });
}

/**
 * Surface a toolbar dropdown's menu as a full-width mobile overlay. The menu is moved to
 * <body> (a placeholder marks its home) so it escapes any mobile-hidden ancestor, styled via
 * `.df-toolbar__menu--mobile-overlay`, and restored on the next item-click or outside tap. The
 * menu items keep their original click handlers (they ride along with the relocated element).
 */
function openDropdownAsMobileOverlay(dropdownEl) {
  const menu = dropdownEl?.querySelector('.df-toolbar__menu');
  if (!menu) return;
  const home = menu.parentNode;
  const anchor = document.createComment('df-menu-home');
  home.insertBefore(anchor, menu);
  document.body.appendChild(menu);
  menu.classList.add('df-toolbar__menu--mobile-overlay');

  const close = () => {
    menu.classList.remove('df-toolbar__menu--mobile-overlay');
    anchor.parentNode?.insertBefore(menu, anchor);   // restore to the dropdown
    anchor.remove();
    document.removeEventListener('pointerdown', onOutside, true);
    menu.removeEventListener('click', onItem);
  };
  const onOutside = (e) => { if (!menu.contains(e.target)) close(); };
  const onItem = (e) => { if (e.target.closest('.df-toolbar__menu-item')) close(); };

  menu.addEventListener('click', onItem);
  // Defer the outside-tap listener so the tap that opened this overlay doesn't close it.
  requestAnimationFrame(() => document.addEventListener('pointerdown', onOutside, true));
}

function setupToolbarCentering() {
  const toolbar = document.getElementById('toolbar');
  const left = toolbar.querySelector('.df-toolbar__left');
  const center = toolbar.querySelector('.df-toolbar__center');
  const right = toolbar.querySelector('.df-toolbar__right');
  if (!left || !center || !right) return;

  function checkOverlap() {
    // Remove compact to measure the absolutely centred position, then decide, all in one task: the reads force
    // layout, and no frame paints between the remove and the add. Measuring a frame later painted one frame of the
    // cluster over Undo/Redo on every tab switch between two compact types.
    toolbar.classList.remove('df-toolbar--compact');
    const leftR = left.getBoundingClientRect().right;
    const rightL = right.getBoundingClientRect().left;
    const centerR = center.getBoundingClientRect();
    const pad = 12;
    if (centerR.left - pad < leftR || centerR.right + pad > rightL) {
      toolbar.classList.add('df-toolbar--compact');
    }
  }

  // Observe the side groups too: a tab switch shows the Diagram|Table switch or the Map button inside the left
  // group (and Drive adds its sync control on the right) without resizing #toolbar (Q1). Both groups are
  // flex-shrink:0 and the compact class restyles only the centre, so toggling it cannot re-trigger this observer.
  const ro = new ResizeObserver(checkOverlap);
  ro.observe(toolbar);
  ro.observe(left);
  ro.observe(right);
  checkOverlap();
}

// ── Cloud-sync control (Google Drive) ────────────────────────────────────────