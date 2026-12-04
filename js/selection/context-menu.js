// Canvas context menu — desktop right-click + touch long-press (S9, extracted from selection.js).
// The floating .df-ctx-menu (per-element / multi-select / blank-canvas variants), the touch long-press
// entry, and the grouping / link / auto-size helpers its items call. Reads the live graph + selection
// through an injected context (initContextMenu) so it never imports selection.js back (acyclic, like
// resize-handles.js). The 6 app.js-wired action APIs (auto-size, copy-as-PNG, endpoint-set,
// action-provider, style, capture) live here now; selection.js re-exports their setters + copySelectionAsPng
// so app.js / keyboard.js wiring is unchanged.

import * as clipboard from '../clipboard.js?v=1.29.2';
import * as history from '../history.js?v=1.29.2';
import { addComment } from '../comments.js?v=1.29.2';
import { wireMenuDismiss } from '../menu.js?v=1.29.2';
import { saveSelectionAsTemplate } from '../templates.js?v=1.29.2';
import { noteError } from '../diagnostics.js?v=1.29.2';
import { kbd } from '../keyboard.js?v=1.29.2';
import { menuBuilder, navigateMenu } from '../menu-layout.js?v=1.29.2';

// ── Injected selection context (wired by selection.init → initContextMenu). Read at CALL time; the
// selectedIds Set is shared BY REFERENCE with selection.js so the menu sees the live selection. ──
let graph;
let selectedIds;
let getSelectedElements, selectOnly, selectMany, selectAll, deleteSelected;
export function initContextMenu(ctx) {
  graph = ctx.graph;
  selectedIds = ctx.selectedIds;
  getSelectedElements = ctx.getSelectedElements;
  selectOnly = ctx.selectOnly;
  selectMany = ctx.selectMany;
  selectAll = ctx.selectAll;
  deleteSelected = ctx.deleteSelected;
}

// ── Long-press context menu (touch / mobile) ──────────────────────
const LONG_PRESS_MS = 450;
const LONG_PRESS_SLOP = 10;   // px a finger may wander before the press counts as a drag or pan
let longPressTimer = null;
let longPressOrigin = null;       // the press point while the press that may open (or opened) the menu is down
let longPressMenuOpened = false;  // the open menu came from that press's timer
let longPressMenu = null;
let longPressMenuDismiss = null;   // wireMenuDismiss teardown for the open context menu (V3)

export function startLongPressMenu(cellView, evt) {
  // Touch entry to the canvas context menu. Gated on coarse pointer too (not just narrow width) so a TABLET
  // in desktop layout (>768px, touch, no hover, no right-click) still gets the menu - it is the only touch
  // route to Paste / Select-all and the per-element actions. `cellView` is null for a blank-canvas long-press.
  const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
  if (!coarse && window.innerWidth > 768) return;
  cancelLongPressMenu();
  const clientX = evt.clientX;
  const clientY = evt.clientY;
  const model = cellView ? cellView.model : null;
  longPressOrigin = { x: clientX, y: clientY };
  longPressTimer = setTimeout(() => {
    longPressTimer = null;
    // Ensure the element is selected so actions apply to it (no-op for a blank long-press).
    if (model && !selectedIds.has(model.id)) selectOnly(model.id);
    if (navigator.vibrate) navigator.vibrate(20);
    showContextMenu(clientX, clientY, model, { placement: 'above' });
    longPressMenuOpened = true;
  }, LONG_PRESS_MS);
}

/** A move of the pressing finger (element or blank pointermove). Within LONG_PRESS_SLOP it is tremor and changes
 *  nothing; past it the press is a drag or pan: the pending timer is cancelled and a menu that timer already opened is
 *  closed. Every move used to cancel, so only a perfectly still finger got the menu, and an opened menu stayed over
 *  the canvas after the drag (review S3-4). */
export function trackLongPressMove(evt) {
  if (!longPressOrigin) return;
  if (Math.hypot(evt.clientX - longPressOrigin.x, evt.clientY - longPressOrigin.y) <= LONG_PRESS_SLOP) return;
  const opened = longPressMenuOpened;
  cancelLongPressMenu();
  if (opened) closeContextMenu();
}

/** The press ended (lift, cancel) or a new one began: stop the timer. A menu it opened stays open. */
export function cancelLongPressMenu() {
  if (longPressTimer) {
    clearTimeout(longPressTimer);
    longPressTimer = null;
  }
  longPressOrigin = null;
  longPressMenuOpened = false;
}

// Per-element auto-size handler, registered by app.js (properties.autoSizeCell) — a callback so selection.js
// doesn't import properties.js (which imports selection — that would be a module cycle).
let _autoSizer = null;
export function setAutoSizer(fn) { _autoSizer = fn; }
// Match Container Height (1.23.0), injected rather than imported — same reason as _autoSizer/_actionProvider:
// this module must not reach into js/properties/. `{ label, isAvailable, run(laneIds) }`, wired in app.js.
let _laneMatcher = null;
export function setLaneMatcher(api) { _laneMatcher = api; }

// "Copy as PNG" — rasters the current selection to the OS clipboard (paste into Slack / docs / chat as an image).
// Wired in app.js to persistence.copyCellsAsPng. Absent → the menu item is hidden.
let _copyAsPng = null;
export function setCopyAsPng(fn) { _copyAsPng = fn; }
/** Copy the CURRENT selection to the OS clipboard as a PNG. `opts.silent` keeps it quiet (the Cmd+C overload path).
 *  No-op when nothing copyable is selected. */
export function copySelectionAsPng(opts) { _copyAsPng?.(getSelectedElements(), opts); }

// Link endpoint quick-set handler, registered by app.js (properties.setLinkEndpoints). Sets a link's source +
// target ER markers from a preset (→ / 1:1 / 1:M / M:1). A callback so selection.js doesn't import properties.js.
let _endpointSetter = null;
export function setEndpointSetter(fn) { _endpointSetter = fn; }
function applyEndpointPreset(srcKey, tgtKey) {
  if (!_endpointSetter) return;
  const links = getSelectedElements().filter(c => c.isLink && c.isLink());
  if (!links.length) return;
  history.startBatch();
  try { links.forEach(l => _endpointSetter(l, srcKey, tgtKey)); } finally { history.endBatch(); }
}

// Per-element action descriptor provider (properties.buildCellActions), registered by app.js — so the canvas
// right-click menu mirrors the SAME bottom-of-properties actions (clone variants, convert, order, auto size)
// for that shape type (#6). A callback, not an import, to avoid the selection<->properties module cycle.
let _actionProvider = null;
export function setActionProvider(fn) { _actionProvider = fn; }

// Copy/Paste STYLE clipboard (#1), registered by app.js → { copy, has, paste } from properties.js. Used by the
// MULTI-select context menu (the single-element menu gets these via _actionProvider/buildCellActions). A
// callback, not an import, to avoid the selection<->properties module cycle.
let _styleApi = null;
export function setStyleApi(api) { _styleApi = api; }

// Embedding rules for the multi-select "Group" action (capture redesign stage d), registered by app.js →
// { canEmbed(parentType, childType), isCaptorType(type) } from canvas/embedding.js (canEmbed + a
// HALO_PARENT_TYPES membership test). A callback, not an import, to avoid the selection<->canvas cycle
// (the single source of truth for "who can embed what" stays in embedding.js).
let _captureApi = null;
export function setCaptureApi(api) { _captureApi = api; }

/** The Group target for a multi-selection, or null when Group shouldn't be offered. Group appears only when
 *  EXACTLY ONE selected element (a free-form captor - Container/Zone/BPMN/Task/TaskGroup) can legally embed
 *  every OTHER selected element; that one becomes the parent and the rest its children. Two captors that
 *  can't nest (e.g. two Containers, or a Container + Zone where neither embeds the other) → ambiguous → no
 *  Group. Nothing to do (all others already this captor's children) → no Group either. Structured parents
 *  (Gantt timeline, sequence lane) are excluded via isCaptorType - they use exact-overlap, not this. */
function groupTarget(els) {
  if (!_captureApi || !els || els.length < 2) return null;
  const candidates = els.filter((cap) =>
    _captureApi.isCaptorType(cap.get('type'))
    && els.every((c) => c === cap || _captureApi.canEmbed(cap.get('type'), c.get('type'))));
  if (candidates.length !== 1) return null;
  const captor = candidates[0];
  const children = els.filter((c) => c !== captor);
  if (!children.length || children.every((c) => c.get('parent') === captor.id)) return null;
  return { captor, children };
}

/** Embed each child into the captor in one undo entry. A child already in a DIFFERENT parent is un-embedded
 *  first (JointJS embed() throws on an already-embedded cell); one already in this captor is skipped.
 *  Positions are kept (like the multi-drag group capture) - the change:parent listener (embedding.js) then
 *  tucks any Task/TaskGroup child and auto-fits the captor around the new members. */
function groupIntoCaptor(captor, children) {
  history.startBatch();
  try {
    for (const c of children) {
      const pid = c.get('parent');
      if (pid === captor.id) continue;
      if (pid) { const p = graph.getCell(pid); if (p) p.unembed(c); }
      captor.embed(c);
    }
  } finally { history.endBatch(); }
}

/** Reverse each selected connector's direction (swap source/target endpoints + flip any vertices). */
function reverseSelectedLinks() {
  const links = getSelectedElements().filter(c => c.isLink && c.isLink());
  if (!links.length) return;
  history.startBatch();
  try {
    links.forEach(l => {
      const src = l.get('source'); const tgt = l.get('target');
      l.set('source', tgt); l.set('target', src);
      const v = l.get('vertices');
      if (Array.isArray(v) && v.length) l.set('vertices', [...v].reverse());
    });
  } finally { history.endBatch(); }
}

/** Simplify each selected connector — drop manual waypoints so the router redraws a clean orthogonal path. */
function simplifySelectedLinks() {
  const links = getSelectedElements().filter(c => c.isLink && c.isLink());
  if (!links.length) return;
  history.startBatch();
  try { links.forEach(l => l.unset('vertices')); } finally { history.endBatch(); }
}

/** Auto-size each selected element via the registered sizer (properties.autoSizeCell). */
function autoSizeSelection() {
  if (!_autoSizer) return;
  const els = getSelectedElements().filter(c => c.isElement && c.isElement());
  if (!els.length) return;
  history.startBatch();
  try { els.forEach(c => _autoSizer(c)); } finally { history.endBatch(); }
}

// Canvas context-menu glyphs (item 18). Clone + Delete are the EXACT SVGs the properties pane uses, so the same
// action reads identically wherever it appears; the rest are matching 16-box line glyphs.
const _ctxSvg = (inner) => `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
const CTX_ICON = Object.assign(Object.create(null), {
  comment: _ctxSvg('<path d="M2.5 3.5A1.5 1.5 0 014 2h8a1.5 1.5 0 011.5 1.5v6A1.5 1.5 0 0112 11H7l-3 2.5V11a1.5 1.5 0 01-1.5-1.5z"/>'),
  resolve: _ctxSvg('<path d="M2.5 3.5A1.5 1.5 0 014 2h8a1.5 1.5 0 011.5 1.5v6A1.5 1.5 0 0112 11H7l-3 2.5V11a1.5 1.5 0 01-1.5-1.5z"/><path d="M5.5 6.5l1.8 1.8L10.5 5"/>'),
  clone: _ctxSvg('<rect x="5" y="5" width="9" height="9" rx="2"/><path d="M3 11H2.5A1.5 1.5 0 011 9.5V2.5A1.5 1.5 0 012.5 1h7A1.5 1.5 0 0111 2.5V3"/>'),
  copy: _ctxSvg('<rect x="4" y="3" width="8" height="11" rx="1.5"/><path d="M6 3V1.8h4V3"/>'),
  copyPng: _ctxSvg('<rect x="2.5" y="3.5" width="11" height="9" rx="1.5"/><circle cx="5.5" cy="6.5" r="1"/><path d="M3 11.5l3-3 2 2 2.5-2.5 2.5 2.5"/>'),
  delete: _ctxSvg('<path d="M3 4h10M6 4V2.5A.5.5 0 016.5 2h3a.5.5 0 01.5.5V4M4.5 4l.5 9.5h6l.5-9.5M7 7v4M9 7v4"/>'),
  paste: _ctxSvg('<rect x="3" y="3" width="10" height="11" rx="1.5"/><path d="M6 3V1.8h4V3M5.5 8h5M5.5 11h3.5"/>'),
  selectAll: _ctxSvg('<rect x="2.5" y="2.5" width="11" height="11" rx="1.5" stroke-dasharray="2.4 1.8"/>'),
  addSel: _ctxSvg('<rect x="2.5" y="2.5" width="11" height="11" rx="1.5" stroke-dasharray="2.4 1.8"/><path d="M8 5.5v5M5.5 8h5"/>'),
  reverse: _ctxSvg('<path d="M2 6h9M9 4l2 2-2 2M14 10H5M7 8l-2 2 2 2"/>'),
  // ER endpoint quick-set glyphs (line + the destination marker on the right): plain arrow, bar|bar (1:1),
  // bar→crow (1:M), crow→bar (M:1).
  endArrow:   _ctxSvg('<path d="M2 8h9M9 5l3 3-3 3"/>'),
  endOneOne:  _ctxSvg('<path d="M3 8h10M3 5v6M13 5v6"/>'),
  endOneMany: _ctxSvg('<path d="M3 8h10M3 5v6M13 5l-3 3 3 3"/>'),
  endManyOne: _ctxSvg('<path d="M3 8h10M3 5l3 3-3 3M13 5v6"/>'),
  simplify: _ctxSvg('<path d="M2 11h3.5l3-6H13"/><circle cx="2" cy="11" r="1"/><circle cx="13" cy="5" r="1"/>'),
  // Copy style = a paint droplet (sample the look); Paste style = a brush applying it (#1).
  copyStyle: _ctxSvg('<path d="M8 2c0 0 4 4.5 4 7a4 4 0 0 1-8 0c0-2.5 4-7 4-7z"/>'),
  pasteStyle: _ctxSvg('<path d="M12 3l1 1-5 5-1.5.5.5-1.5zM6.5 8.5L3 12l-1 2 2-1 3.5-3.5"/>'),
  autosize: _ctxSvg('<path d="M3 7V3h4M13 9v4H9M3 3l4 4M13 13l-4-4"/>'),
  // Match Container Height — two lanes squared off to a common top and bottom, with a row rule across them.
  matchHeight: _ctxSvg('<rect x="2" y="2.5" width="4.5" height="11" rx="1"/><rect x="9.5" y="2.5" width="4.5" height="11" rx="1"/><path d="M1 8h14"/>'),
  saveShape: _ctxSvg('<path d="M4 2h8a1 1 0 011 1v11l-5-3-5 3V3a1 1 0 011-1z"/>'),   // bookmark = save to My Shapes
  // Convert / Bring-to-Front / Send-to-Back (#6) — filled glyphs matching the properties-panel buttons.
  convert: _ctxSvg('<path d="M1 4h11l-3-3M15 12H4l3 3"/>'),
  front: '<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M2 2h12v2H2zM4 6h8v2H4zM6 10h4v4H6z"/></svg>',
  back: '<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M6 2h4v4H6zM4 8h8v2H4zM2 12h12v2H2z"/></svg>',
  // Ungroup: a (dashed) container with an arrow leaving it — dissolve a group (release captured
  // children) or leave a group (pull a captured shape out of its parent).
  ungroup: _ctxSvg('<rect x="2" y="3.5" width="7.5" height="9" rx="1.5" stroke-dasharray="2.2 1.6"/><path d="M8.5 8H14M11.5 5.5L14 8l-2.5 2.5"/>'),
  // Group: a (dashed) container with an arrow entering it — capture the selected shapes into a container.
  group: _ctxSvg('<rect x="6.5" y="3.5" width="7.5" height="9" rx="1.5" stroke-dasharray="2.2 1.6"/><path d="M1.5 8H7M4.5 5.5L7 8l-2.5 2.5"/>'),
});
// Section-label icons (1.29.0 menu layout): one per section, the same glyph as the tile of that name where there is one,
// so an icon keeps one meaning in every menu.
const SEC_ICON = {
  select: CTX_ICON.addSel, clone: CTX_ICON.clone, convert: CTX_ICON.convert, comment: CTX_ICON.comment,
  ends: CTX_ICON.endOneMany, group: CTX_ICON.group, style: CTX_ICON.copyStyle, order: CTX_ICON.front,
  size: CTX_ICON.autosize, save: CTX_ICON.saveShape,
};
// The multi-select wording of the per-shape actions it mirrors across a single-type selection.
const MULTI_TIP = Object.assign(Object.create(null), {
  toContainer: 'Turn the selected nodes into containers that hold other shapes.',
  toIcon: 'Show the selected nodes as icons with their names underneath.',
  toNode: 'Turn the selected items into node boxes.',
  front: 'Draw the selected shapes above the shapes they overlap.',
  back: 'Draw the selected shapes below the shapes they overlap.',
});

/** Whether a cell participates in any grouping — it either CAPTURED children (a captor) or IS captured
 *  (has a parent). Drives whether the Ungroup menu item is offered. */
function isGroupedCell(el) {
  return !!((el.getEmbeddedCells && (el.getEmbeddedCells() || []).length) || el.get('parent'));
}

/** Ungroup ONE element, role-first: a captor (holds children) DISSOLVES its group — un-embed every
 *  direct child (they keep their positions), so the now-empty container can be deleted on its own; a
 *  captured LEAF (no children of its own) instead LEAVES its group — un-embed itself from its parent.
 *  The captor role wins for a shape that is both, so a nested container spills its own contents (a
 *  further right-click then offers to pull the emptied container out of its parent). Caller batches
 *  history so one Cmd+Z reverses the whole ungroup; the change:parent listener (embedding.js) then
 *  reverts an emptied container to its default footprint. */
function ungroupElement(el) {
  const kids = (el.getEmbeddedCells() || []).slice();   // copy: unembed mutates the embeds array
  if (kids.length) { for (const k of kids) el.unembed(k); return; }
  const parent = el.get('parent') && graph.getCell(el.get('parent'));
  if (parent) parent.unembed(el);
}

/** Ungroup a set of elements in one undo entry (single-element menu passes [model]; the multi-select
 *  variant passes the whole selection, applying the role-based ungroup to each). Ungroup must leave the
 *  affected CONTAINER untouched: the embedding auto-fit (embedding.js) otherwise hugs the dwindling
 *  children and DRAGS the container's left edge (a captor emptied one child at a time drifts to where the
 *  last child was). So snapshot each affected container's position+size BEFORE and restore it AFTER — only
 *  the parent/child relationship changes, never the container's geometry. */
function ungroupCells(els) {
  const targets = (els || []).filter((c) => c && c.isElement && c.isElement() && isGroupedCell(c));
  if (!targets.length) return;
  // The containers whose geometry the ungroup would disturb: a captor being emptied, or a captured
  // child's parent losing that child. Snapshot each once.
  const pinned = new Map();   // id -> { el, pos, size }
  const pin = (container) => {
    if (container && !pinned.has(container.id)) pinned.set(container.id, { el: container, pos: { ...container.position() }, size: { ...container.size() } });
  };
  for (const el of targets) {
    if ((el.getEmbeddedCells() || []).length) pin(el);                                  // captor being emptied
    else { const p = el.get('parent') && graph.getCell(el.get('parent')); pin(p); }     // captured child's parent
  }
  history.startBatch();
  try {
    targets.forEach(ungroupElement);
    // Undo any auto-fit drift: restore each container to exactly where/what it was.
    for (const { el, pos, size } of pinned.values()) {
      const s = el.size();
      if (s.width !== size.width || s.height !== size.height) el.resize(size.width, size.height);
      const p = el.position();
      if (p.x !== pos.x || p.y !== pos.y) el.position(pos.x, pos.y);
    }
  } finally { history.endBatch(); }
}
/**
 * The floating canvas context menu — shared by desktop right-click and the touch long-press. `model` is the
 * right-clicked cell, or `null` for the blank-canvas menu (Paste / Select all). `opts.placement`: 'cursor'
 * (default, desktop — drops below-right of the pointer) or 'above' (touch long-press — centered above the press).
 * `opts.prevSelection`: ids selected BEFORE the right-click, so a cell menu can offer "Add to selection".
 */
export function showContextMenu(clientX, clientY, model, opts = {}) {
  closeContextMenu();
  const placement = opts.placement || 'cursor';

  const menu = document.createElement('div');
  menu.className = 'df-ctx-menu';

  // The shared menu layout (menu-layout.js, 1.29.0): tiles, then labelled sections in one fixed sequence (Select,
  // Clone, Convert, the item's own, Group, Style, Order, Size, Save), then Delete alone. Every option keeps its full
  // name as its accessible name, shows a short word inside its section and explains itself in a one-line tooltip.
  const m = menuBuilder(menu);
  const run = (fn) => () => { closeContextMenu(); fn(); };
  // An option from a buildCellActions descriptor: the section shows its short word, the full label names it.
  const opt = (a, extra) => a && { id: a.id, label: a.short || a.label, name: a.label, tip: a.tip, onSelect: run(a.handler), ...extra };
  const tile = (a) => opt(a, { icon: CTX_ICON[a?.iconKey] || '' });

  if (model) {
    const single = selectedIds.size <= 1;
    const prev = (opts.prevSelection || []).filter((id) => id !== model.id);
    // Re-add the previously-selected cells alongside this one: a growing multi-select built by right-clicking.
    const addSel = prev.length > 0 && { id: 'addToSelection', label: 'Add to selection', tip: 'Select this together with what you had selected before.', onSelect: run(() => selectMany([...prev, model.id])) };
    const png = (what) => _copyAsPng && { id: 'png', label: 'As PNG', name: 'Copy as PNG', icon: CTX_ICON.copyPng, tip: `Copy ${what} as an image to paste into a chat or a document (${kbd('Ctrl+C')} copies one too).`, onSelect: run(() => _copyAsPng(getSelectedElements())) };
    const delKey = ` (${kbd('Delete')})`;
    let deleteTip = single ? `Delete this shape${delKey}.` : `Delete everything selected${delKey}.`;

    if (model.isLink()) {
      const it = single ? 'this connector' : 'the selected connectors';
      deleteTip = single ? `Delete this connector${delKey}.` : `Delete everything selected${delKey}.`;
      m.tiles([
        { id: 'clone', label: 'Clone', icon: CTX_ICON.clone, tip: `Duplicate ${it} next to the original (${kbd('Ctrl+D')}).`, onSelect: run(() => clipboard.duplicate()) },
        { id: 'reverse', label: 'Reverse', name: 'Reverse direction', icon: CTX_ICON.reverse, tip: `Swap the start and end of ${it}.`, onSelect: run(reverseSelectedLinks) },
        { id: 'simplify', label: 'Simplify', name: 'Simplify path', icon: CTX_ICON.simplify, tip: `Remove the manual bends so ${it} routes itself again.`, onSelect: run(simplifySelectedLinks) },
        // A review comment on the connector itself (1.29.0): its line ends on the connector's middle.
        single && { id: 'comment', label: 'Comment', name: 'Add comment', icon: CTX_ICON.comment, tip: 'Attach a review comment to this connector.', onSelect: run(() => addComment(model)) },
      ]);
      m.section('Select', SEC_ICON.select, [addSel]);
      // Quick-set the most common ER endings without opening the properties marker pickers (item R1).
      if (_endpointSetter) {
        m.section('Ends', SEC_ICON.ends, [
          { id: 'endStandard', label: 'Standard', name: 'Set to standard', tip: 'A plain line with an arrow at the end.', onSelect: run(() => applyEndpointPreset('none', 'arrow')) },
          { id: 'endOneOne', label: '1:1', name: 'Set to 1:1', tip: 'One-to-one: a bar at both ends.', onSelect: run(() => applyEndpointPreset('one', 'one')) },
          { id: 'endOneMany', label: '1:M', name: 'Set to 1:M', tip: "One-to-many: a bar at the start and a crow's foot at the end.", onSelect: run(() => applyEndpointPreset('one', 'many')) },
          { id: 'endManyOne', label: 'M:1', name: 'Set to M:1', tip: "Many-to-one: a crow's foot at the start and a bar at the end.", onSelect: run(() => applyEndpointPreset('many', 'one')) },
        ]);
      }
    } else if (_actionProvider && single) {
      // Single element: the same actions as the bottom of its properties panel (#6), from buildCellActions.
      const acts = _actionProvider(model) || [];
      const by = (id) => acts.find((a) => a.id === id);
      m.tiles([tile(by('clone')), tile(by('copy')), png('this shape'), tile(by('comment') || by('resolve'))]);
      m.section('Select', SEC_ICON.select, [addSel]);
      m.section('Clone', SEC_ICON.clone, [opt(by('cloneDangling'), { full: true }), opt(by('cloneConnected'), { full: true })]);
      m.section('Convert', SEC_ICON.convert, [opt(by('toContainer')), opt(by('toIcon')), opt(by('toNode'))]);
      // Two lines (owner, 2026-12-02: one line of four made the menu wider than the rest): the thread, then the shape.
      m.section('Comment', SEC_ICON.comment, [opt(by('reply')), opt(by('allComments')),
        opt(by('selectTarget'), { br: true }), opt(by('detach'), { br: !by('selectTarget') })]);
      // Grouping for one element. "N shapes inside" appears on a captor (Zone/Container/...) with un-grouped shapes
      // sitting inside it (the capture overlay's dashed-halo set): one click embeds them all, like the floating Group
      // pill. "Ungroup" dissolves a captor's group, or takes a captured shape out of its group.
      const enclosed = (_captureApi?.isCaptorType?.(model.get('type')) && _captureApi.enclosedShapes)
        ? (_captureApi.enclosedShapes(model) || []) : [];
      const n = enclosed.length;
      const captor = (model.getEmbeddedCells() || []).length > 0;
      m.section('Group', SEC_ICON.group, [
        n > 0 && _captureApi?.groupInto && { id: 'groupInside', label: `${n} shape${n === 1 ? '' : 's'} inside`, name: `Group ${n} shape${n === 1 ? '' : 's'} inside`, tip: `Group the ${n === 1 ? 'shape' : `${n} shapes`} sitting inside this one, so ${n === 1 ? 'it moves' : 'they move'} with it.`, onSelect: run(() => _captureApi.groupInto(model, enclosed)) },
        isGroupedCell(model) && { id: 'ungroup', label: 'Ungroup', tip: captor ? 'Release the shapes in this group, leaving them where they are.' : 'Take this shape out of the group it is in.', onSelect: run(() => ungroupCells([model])) },
      ]);
      m.section('Style', SEC_ICON.style, [opt(by('copyStyle')), opt(by('pasteStyle'))]);
      m.section('Order', SEC_ICON.order, [opt(by('front')), opt(by('back'))]);
      m.section('Size', SEC_ICON.size, [opt(by('autoSize')), opt(by('matchHeight'))]);
      m.section('Save', SEC_ICON.save, [opt(by('saveShape'))]);
    } else {
      // Multi-select: the whole-selection actions, the two connector clones (offered when the selection has
      // connectors to clone), PLUS the per-shape actions that make sense uniformly when EVERY selected element is the
      // same type (Convert, Order), each applied to every element in one undo step (#8). A mixed-type selection keeps
      // the reduced set. Copy style needs one coherent source, so only a single-type selection offers it; Paste style
      // always applies to all.
      const els = getSelectedElements().filter((c) => c.isElement && c.isElement());
      const homogeneous = els.length > 0 && new Set(els.map((c) => c.get('type'))).size === 1;
      const repActs = (homogeneous && _actionProvider) ? (_actionProvider(els[0]) || []) : [];
      // Mirror one per-shape action across the selection. Each element's own handler is captured NOW (before any
      // Convert mutates the graph), then they all run in one batch.
      const mirror = (id) => {
        const a = repActs.find((x) => x.id === id);
        if (!a) return null;
        const handlers = els.map((c) => (_actionProvider(c) || []).find((x) => x.id === id)?.handler).filter(Boolean);
        return opt({ ...a, tip: MULTI_TIP[id] || a.tip, handler: () => {
          history.startBatch();
          try { handlers.forEach((h) => { try { h(); } catch (e) { noteError('menu:action', e); /* one bad cell shouldn't abort the rest */ } }); }
          finally { history.endBatch(); }
        } });
      };
      m.tiles([
        { id: 'clone', label: 'Clone', icon: CTX_ICON.clone, tip: `Duplicate the selection, with the connectors between the selected shapes (${kbd('Ctrl+D')}).`, onSelect: run(() => clipboard.duplicate()) },
        { id: 'copy', label: 'Copy', icon: CTX_ICON.copy, tip: `Copy the selection to paste it here or into another diagram (${kbd('Ctrl+C')}).`, onSelect: run(() => clipboard.copy()) },
        png('the selection'),
      ]);
      // The connector variants clone the selection as ONE unit, as the multi-select panel does: one shared offset,
      // links inside the selection rewired clone to clone, every clone selected (review I8).
      m.section('Clone', SEC_ICON.clone, [
        clipboard.countExternalConnectors(els) > 0 && { id: 'cloneDangling', label: 'With connectors', name: 'Clone with Connectors', full: true, tip: 'Duplicate the selection with its outside connectors, left loose at their far ends.', onSelect: run(() => clipboard.cloneSelectionWithMode('dangling')) },
        clipboard.countExternalConnectedConnectors(els) > 0 && { id: 'cloneConnected', label: 'With connected connectors', name: 'Clone with connected Connectors', full: true, tip: 'Duplicate the selection with its outside connectors, still attached to the same shapes.', onSelect: run(() => clipboard.cloneSelectionWithMode('connected')) },
      ]);
      m.section('Convert', SEC_ICON.convert, ['toContainer', 'toIcon', 'toNode'].map(mirror));
      // Group: when exactly one selected captor can embed every other selected element, capture them all into it
      // (stage d), the inverse of a multi-select drag-into-a-container. Ungroup: the role-based ungroup applied to
      // EVERY selected element in one undo entry. Offered when any element is grouped.
      const grp = groupTarget(els);
      m.section('Group', SEC_ICON.group, [
        grp && { id: 'group', label: 'Group', tip: 'Put the other selected shapes inside the selected container.', onSelect: run(() => groupIntoCaptor(grp.captor, grp.children)) },
        els.some(isGroupedCell) && { id: 'ungroup', label: 'Ungroup', tip: 'Release the shapes in selected groups, and take selected shapes out of theirs.', onSelect: run(() => ungroupCells(els)) },
      ]);
      if (_styleApi) {
        m.section('Style', SEC_ICON.style, [
          repActs.some((a) => a.id === 'copyStyle') && { id: 'copyStyle', label: 'Copy', name: 'Copy style', tip: 'Copy the colours of the selected shapes to apply them to others.', onSelect: run(() => _styleApi.copy(els[0])) },
          _styleApi.has() && { id: 'pasteStyle', label: 'Paste', name: 'Paste style', tip: 'Apply the colours you copied to every selected shape.', onSelect: run(() => _styleApi.paste(els)) },
        ]);
      }
      m.section('Order', SEC_ICON.order, ['front', 'back'].map(mirror));
      // Match Container Height across the SELECTION (the single-container entry does the whole diagram). Needs at
      // least two selected top-level containers: one lane has nothing to match, and a nested container is content.
      const laneIds = _laneMatcher?.isAvailable?.()
        ? els.filter((c) => c.get('type') === 'sf.Container' && !c.get('parent')).map((c) => c.id) : [];
      m.section('Size', SEC_ICON.size, [
        _autoSizer && { id: 'autoSize', label: 'Auto size', tip: 'Resize every selected shape to fit its content.', onSelect: run(autoSizeSelection) },
        laneIds.length >= 2 && { id: 'matchHeight', label: 'Match height', name: _laneMatcher.label, tip: 'Give the selected container lanes the same height.', onSelect: run(() => _laneMatcher.run(laneIds)) },
      ]);
      // Save as Template: the whole-selection counterpart to the single shape's Save Shape (every selected shape and
      // connector as one reusable My Templates block, like the multi-select properties footer button).
      m.section('Save', SEC_ICON.save, [{ id: 'saveTemplate', label: 'Save as template', name: 'Save as Template', tip: 'Keep the selected shapes and connectors as one block in My Templates.', onSelect: run(() => saveSelectionAsTemplate()) }]);
    }
    m.sep();
    m.end({ id: 'delete', label: 'Delete', icon: CTX_ICON.delete, danger: true, tip: deleteTip, onSelect: run(() => {
      if (navigator.vibrate) navigator.vibrate(30);
      deleteSelected();
    }) });
  } else {
    // Blank canvas: Paste (disabled when the clipboard is empty) + Select all.
    m.tiles([
      { id: 'paste', label: 'Paste', icon: CTX_ICON.paste, disabled: !clipboard.hasClipboard(), tip: `Paste the shapes you copied (${kbd('Ctrl+V')}).`, onSelect: run(() => clipboard.paste()) },
      { id: 'selectAll', label: 'Select all', icon: CTX_ICON.selectAll, tip: `Select every shape and connector in this diagram (${kbd('Ctrl+A')}).`, onSelect: run(() => selectAll()) },
    ]);
  }
  m.finish();

  document.body.appendChild(menu);

  // Position — clamp to viewport.
  const mr = menu.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let x, y;
  if (placement === 'above') {
    x = clientX - mr.width / 2;
    y = clientY - mr.height - 12;
    if (y < 8) y = clientY + 16;
  } else {
    x = clientX + 2;     // drop from just below-right of the cursor
    y = clientY + 2;
  }
  x = Math.max(8, Math.min(vw - mr.width - 8, x));
  y = Math.max(8, Math.min(vh - mr.height - 8, y));
  menu.style.left = x + 'px';
  menu.style.top = y + 'px';

  longPressMenu = menu;
  // Shared dismissal lifecycle (V3): persistent outside-press close + Escape-closes-without-clearing-selection.
  longPressMenuDismiss = wireMenuDismiss(menu, closeContextMenu);

  // Keyboard (review I12): a real menu. The arrows and Home / End move through the enabled options in reading order
  // (menu-layout.js navigateMenu), also when it was opened with the mouse, and never nudge the selection behind it;
  // Enter / Space press the focused option; Tab closes it; Escape is wireMenuDismiss's. Opened from the keyboard
  // (`opts.keyboard`), it starts on its first option, and closing it returns focus to where it was opened.
  menu.setAttribute('role', 'menu');
  menu.addEventListener('contextmenu', (e) => e.preventDefault());   // no browser menu on top of this one
  longPressMenuOpener = document.activeElement;
  longPressMenuKeys = (e) => {
    if (e.target?.closest?.('input, textarea, select, [contenteditable="true"]')) return;   // a field keeps its keys
    if (e.key === 'Tab') { closeContextMenu(); return; }
    navigateMenu(e, menu);
  };
  document.addEventListener('keydown', longPressMenuKeys, true);
  if (opts.keyboard) menu.querySelector('[role^="menuitem"]:not(:disabled)')?.focus();
}

let longPressMenuKeys = null;     // the open menu's capture keydown (arrows / Home / End / Tab)
let longPressMenuOpener = null;   // the element focused when the menu opened

function closeContextMenu() {
  longPressMenuOpened = false;
  if (longPressMenuDismiss) { longPressMenuDismiss(); longPressMenuDismiss = null; }
  if (longPressMenuKeys) { document.removeEventListener('keydown', longPressMenuKeys, true); longPressMenuKeys = null; }
  if (longPressMenu) {
    // Focus inside the menu would fall to the page when it goes: hand it back to where the menu was opened.
    const hadFocus = longPressMenu.contains(document.activeElement);
    longPressMenu.remove();
    longPressMenu = null;
    if (hadFocus && longPressMenuOpener?.isConnected) longPressMenuOpener.focus?.({ preventScroll: true });
  }
  longPressMenuOpener = null;
}
