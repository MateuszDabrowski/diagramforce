// Property-panel shared render tail (CLEANUP S2, slice 7) — the three functions every per-type renderer ends
// with, extracted so the renderer leaves (BPMN/Gantt/Org/Sequence/core) can import them without the facade:
//   autoSizeCell(cell) - the ONE per-type sizer (panel "Auto Size" + right-click + multi-select; DataObjects fit
//     field rows, Note/Container/OrgPerson own fits, else DEFAULT_SIZES); wired into selection via app.js.
//   buildCellActions(cell) - the single-element context-menu action descriptors (front/back, convert, clone,
//     copy/paste style, save-shape, delete); wired into selection via app.js.
//   finishStandardProps(cell, opts) - the shared Size & Order + footer tail every render*Props calls last.
// Reads graph/selection + the panel DOM refs (bodyEl/footerEl) via prctx; imports the convert/widgets/clipboard/
// components/type-meta leaves; never imports the facade. The facade re-exports autoSizeCell + buildCellActions
// (app.js namespace access) and the staying renderers import finishStandardProps + autoSizeCell back.
import { kbd } from '../keyboard.js?v=1.30.3';
import { prctx } from './context.js?v=1.30.3';
import * as history from '../history.js?v=1.30.3';
import { isComment, addComment, setResolved, detach as detachComment } from '../comments.js?v=1.30.3';
import * as commentsList from '../comments-list.js?v=1.30.3';
import { cctx } from '../canvas/context.js?v=1.30.3';   // leaf context object (no imports of its own) — safe here
import { matchContainerHeights } from '../canvas/auto-layout.js?v=1.30.3';
import { HALO_PARENT_TYPES } from '../canvas/embedding.js?v=1.30.3';   // the exact set fitParentToChildren wraps
import { showToast } from '../feedback.js?v=1.30.3';
import { cloneElementWithConnectors, copy as clipboardCopy, countConnectedConnectors, countConnectors } from '../clipboard.js?v=1.30.3';
import { resizeDataObjectToFit } from '../components.js?v=1.30.3';
import { saveCellAsShape } from '../templates.js?v=1.30.3';
import { COLOR_SCHEMA } from './color-schema.js?v=1.30.3';
import { convertFromIcon, convertToContainer, convertToIcon, convertToNode } from './convert.js?v=1.30.3';
import { DEFAULT_SIZES } from './type-meta.js?v=1.30.3';
import { addApplySizeBtn, addAutoSizeBtn, addCloneBtn, addConvertBtn, addDeleteBtn, addNumber, addNumberPair, addOrderButtons, addRotationField, bringToFront, cloneCellPlain, copyCellStyle, hasStyleClip, pasteCellStyle, section, sendToBack } from './widgets.js?v=1.30.3';

/** Auto-size one element to its sensible default: DataObjects fit their field rows; everything else resets to
 *  DEFAULT_SIZES for its type. The single source of truth shared by the properties-pane "Auto Size" button and
 *  the canvas right-click "Auto size" (wired via prctx.selection.setAutoSizer in app.js). No-op for links.
 *  ONE undo step: an icon node's resize lands through the 80 ms merge while its inset attrs record at once, so
 *  unbatched it took two undos (review J1-13). Batches nest, so a multi-select caller wraps the loop in its own. */
export function autoSizeCell(cell) {
  history.startBatch();
  try { fitCell(cell); } finally { history.endBatch(); }
}

function fitCell(cell) {
  if (!cell || !cell.isElement || !cell.isElement()) return;
  const type = cell.get('type');
  // "Auto size" ALWAYS releases a user-pinned size first (v1.23.0), on EVERY capture frame - not just
  // sf.Container. resize-handles.js pins any HALO_PARENT_TYPES frame you drag a handle on, so without this a
  // hand-resized Zone / BpmnPool / Subprocess / Loop / Task stayed opted out of the content-hug permanently,
  // with no route back through the UI. Cleared before the type branches so every path below inherits it.
  if (cell.get('manualSize')) cell.set('manualSize', false);
  if (type === 'sf.DataObject') { resizeDataObjectToFit(cell); return; }
  // A Note fits its HEIGHT to the rendered description (item 1.2) rather than snapping to the default 200x120 -
  // its view measures the content and grows/shrinks to it. Fall back to the default size if the view is absent.
  if (type === 'sf.Note') {
    const view = prctx.paper.findViewByModel(cell);
    if (view && typeof view.fitNoteToContent === 'function') { view.fitNoteToContent(); return; }
  }
  // df.Table / df.Legend OWN their size at the model level (height from rows / width from the label). Re-run
  // their fit instead of forcing DEFAULT_SIZES, which would compress the rows or ignore the label until the
  // next edit.
  if (type === 'df.Table') {
    cell._normalize?.();   // rectangle + width floor (model)
    const view = prctx.paper.findViewByModel(cell);
    if (view && typeof view._renderTable === 'function') view._renderTable();   // re-measure + fit height (view)
    return;
  }
  if (type === 'df.Legend' && typeof cell._fitWidth === 'function') { cell.set('manualWidth', false); cell._fitWidth(); return; }   // Auto size = back to label-fit
  // df.Pill: its 32x32 default is a 1-2 character circle, so falling to DEFAULT_SIZES squeezed longer text out of the
  // stadium (K4). Back to the default height, then the model's text fit sets the width.
  if (type === 'df.Pill' && typeof cell._fitWidth === 'function') {
    const h = DEFAULT_SIZES['df.Pill']?.height || 32;
    if (cell.size().height !== h) cell.resize(cell.size().width, h);
    cell._fitWidth();
    return;
  }
  // A process Decision fits its text (1.30.1), diamond or hexagon: the 120 x 80 default cut a long question to an
  // ellipsis, and a hexagon at the default height wasted the room it exists to save. Same centre, so a column of
  // decisions stays straight.
  if (type === 'sf.FlowDecision' && typeof cell.fitToText === 'function') { cell.fitToText(); return; }
  // V8 reconcile: fold in the smart per-type auto-sizes the property PANEL used to do on its own, so the
  // right-click "Auto size" (and multi-select Auto Size) reach the same result as the panel button.
  //  · Icon SimpleNode → a 64×64 square with the icon inset.
  if (type === 'sf.SimpleNode' && cell.get('iconMode')) {
    cell.resize(64, 64);
    cell.attr({ body: { rx: 32, ry: 32 }, icon: { x: 16, y: 16, width: 32, height: 32 } });
    return;
  }
  //  · ANY capture frame holding children → hug them. Keyed on HALO_PARENT_TYPES (Container / Zone / TaskGroup /
  //    BpmnPool / BpmnSubprocess / BpmnLoop / Task) — the exact set the embedding engine wraps — NOT on
  //    sf.Container alone, which is what this used to test. A Zone with five captured containers fell past the
  //    branch to DEFAULT_SIZES and snapped to 400x300, discarding the layout: reported on a hand-sized "Parent
  //    BU" zone whose contents were 1996x868. The bug predates the pin, but the pin made it reachable — Auto
  //    size is the documented way to release a pinned frame, so users now click it on Zones.
  //    Runs the SAME content-hug a child drag runs, so the button and the drag can't disagree (they used to:
  //    60/20/20/20 here vs the embedding fit's padding). The pin was already released above. A frame with NO
  //    children still falls through to its default size, which is the only sensible answer there.
  if (HALO_PARENT_TYPES.has(type)) {
    const embeds = cell.getEmbeddedCells().filter((c) => c.isElement());
    if (embeds.length > 0) {
      try { if (cctx.fitParentToChildren) { cctx.fitParentToChildren(cell); return; } } catch { /* fall through */ }
      try { cell.fitEmbeds({ padding: { top: 60, left: 20, right: 20, bottom: 20 } }); return; } catch { /* fall through */ }
    }
  }
  //  · OrgPerson → reset height to 1 so the view's _updateCard auto-heights the card to its content, then notify
  //    handles/ports with a PROPERLY-ARG'd change:size (a bare trigger passes undefined to change:size handlers
  //    that read the cell → "undefined.get" - a latent bug the panel closure had, surfaced by the reconcile test).
  if (type === 'sf.OrgPerson') {
    cell.resize(cell.size().width, 1, { silent: true });
    const view = prctx.paper.findViewByModel(cell);
    if (view?.update) view.update();
    cell.trigger('change:size', cell, cell.size(), {});
    return;
  }
  //  · SequenceActor → the figure+label block (92 px) when the lifeline is hidden, else the default height.
  if (type === 'sf.SequenceActor') {
    const d = DEFAULT_SIZES['sf.SequenceActor'];
    if (d) cell.resize(d.width, cell.get('showLifeline') ? d.height : 92);
    return;
  }
  const def = DEFAULT_SIZES[type];
  if (def) cell.resize(def.width, def.height);
}

/** True on a process diagram — the same `canvas-container` dataset gate link-props.js reads. */
export function isProcessDiagram() {
  return document.getElementById('canvas-container')?.dataset.diagramType === 'process';
}

export const MATCH_HEIGHT_LABEL = 'Match Container Height';

/** Run the lane normalisation and report it. `laneIds` scopes it to a selection; omit for the whole diagram.
 *  Shared by the single-container and multi-select menus so the two can never drift apart. */
export function runMatchContainerHeights(laneIds = null) {
  const r = matchContainerHeights(laneIds);
  if (r.status === 'empty') {
    showToast('Match Container Height needs at least two containers with shapes inside them.', 'warning', { duration: 3500 });
    return r;
  }
  prctx.refresh?.();
  showToast(`Matched ${r.lanes} containers ✓`, 'success');
  return r;
}

export function buildCellActions(cell) {
  if (!cell || !cell.isElement?.()) return [];
  const type = cell.get('type');
  const iconMode = !!cell.get('iconMode');
  const acts = [];

  // Each action: `id` places it in the canvas menu layout (selection/context-menu.js), `label` is its full name (the
  // menu's accessible name), `short` the word the menu shows inside its section, `tip` the one-sentence tooltip.
  // Clone variants + Copy (the addCloneBtn set).
  acts.push({ id: 'clone', label: 'Clone', short: 'Clone', iconKey: 'clone', group: 'clone', tip: `Duplicate this shape next to the original (${kbd('Ctrl+D')}).`, handler: () => cloneCellPlain(cell) });
  if (countConnectors(cell) > 0) acts.push({ id: 'cloneDangling', label: 'Clone with Connectors', short: 'With connectors', iconKey: 'clone', group: 'clone', tip: 'Duplicate this shape with its connectors, left loose at their far ends.', handler: () => cloneElementWithConnectors(cell, 'dangling') });
  if (countConnectedConnectors(cell) > 0) acts.push({ id: 'cloneConnected', label: 'Clone with connected Connectors', short: 'With connected connectors', iconKey: 'clone', group: 'clone', tip: 'Duplicate this shape with its connectors, still attached to the same shapes.', handler: () => cloneElementWithConnectors(cell, 'connected') });
  acts.push({ id: 'copy', label: 'Copy', short: 'Copy', iconKey: 'copy', group: 'copy', tip: `Copy this shape to paste it here or into another diagram (${kbd('Ctrl+C')}).`, handler: () => clipboardCopy() });

  // Copy / Paste STYLE (colours) — its own group so it reads apart from the clipboard Copy above (#1).
  if (COLOR_SCHEMA[type]) {
    acts.push({ id: 'copyStyle', label: 'Copy style', short: 'Copy', iconKey: 'copyStyle', group: 'style', tip: "Copy this shape's colours to apply them to other shapes.", handler: () => copyCellStyle(cell) });
    if (hasStyleClip()) acts.push({ id: 'pasteStyle', label: 'Paste style', short: 'Paste', iconKey: 'pasteStyle', group: 'style', tip: 'Apply the colours you copied to this shape.', handler: () => pasteCellStyle([cell]) });
  }

  // Convert (only where the panel offers it): SimpleNode <-> Container/Icon, Container -> Node.
  if (type === 'sf.SimpleNode' && !iconMode) {
    acts.push({ id: 'toContainer', label: 'Convert to Container', short: 'To container', iconKey: 'convert', group: 'convert', tip: 'Turn this node into a container that holds other shapes.', handler: () => convertToContainer(cell) });
    acts.push({ id: 'toIcon', label: 'Convert to Icon', short: 'To icon', iconKey: 'convert', group: 'convert', tip: 'Show this node as its icon with the name underneath.', handler: () => convertToIcon(cell) });
  } else if (type === 'sf.SimpleNode' && iconMode) {
    acts.push({ id: 'toNode', label: 'Convert to Node', short: 'To node', iconKey: 'convert', group: 'convert', tip: 'Turn this icon back into a node box.', handler: () => convertFromIcon(cell) });
  } else if (type === 'sf.Container') {
    acts.push({ id: 'toNode', label: 'Convert to Node', short: 'To node', iconKey: 'convert', group: 'convert', tip: 'Turn this container into a node box.', handler: () => convertToNode(cell) });
  }

  // Review comments (1.29.0): any shape takes one; a comment resolves, reopens, selects its shape or lets go of it.
  if (isComment(cell)) {
    const c = cell.get('comment');
    acts.push(c.resolved
      ? { id: 'resolve', label: 'Reopen comment', short: 'Reopen', iconKey: 'comment', group: 'comment', tip: 'Mark this comment as open again.', handler: () => setResolved(cell, false) }
      : { id: 'resolve', label: 'Resolve comment', short: 'Resolve', iconKey: 'resolve', group: 'comment', tip: 'Mark this comment as done and fade it on the canvas.', handler: () => setResolved(cell, true) });
    const target = c.for ? prctx.graph?.getCell(c.for) : null;
    if (target) {
      const what = target.isLink?.() ? 'connector' : 'shape';
      acts.push({ id: 'selectTarget', label: `Select ${what}`, short: `Select ${what}`, iconKey: 'comment', group: 'comment', tip: `Select the ${what} this comment is on.`, handler: () => prctx.selection?.selectOnly?.(target.id) });
    }
    acts.push({ id: 'reply', label: 'Reply to comment', short: 'Reply', iconKey: 'comment', group: 'comment', tip: 'Answer this comment in the comments list. The reply shows under it on the canvas.', handler: () => commentsList.open({ replyTo: cell }) });
    if (c.for) acts.push({ id: 'detach', label: 'Detach from shape', short: 'Detach', iconKey: 'comment', group: 'comment', tip: 'Make this a free comment that no longer follows its shape.', handler: () => detachComment(cell) });
    acts.push({ id: 'allComments', label: 'All comments', short: 'All comments', iconKey: 'comment', group: 'comment', tip: 'List every comment in this diagram with its replies.', handler: () => commentsList.open() });
  } else {
    acts.push({ id: 'comment', label: 'Add comment', short: 'Comment', iconKey: 'comment', group: 'comment', tip: 'Attach a review comment to this shape.', handler: () => addComment(cell) });
  }

  // Order (z within the same tier).
  acts.push({ id: 'front', label: 'Bring to Front', short: 'To front', iconKey: 'front', group: 'order', tip: 'Draw this shape above the shapes it overlaps.', handler: () => bringToFront(cell) });
  acts.push({ id: 'back', label: 'Send to Back', short: 'To back', iconKey: 'back', group: 'order', tip: 'Draw this shape below the shapes it overlaps.', handler: () => sendToBack(cell) });

  // Auto size (every element type except sf.Image, which the panel omits).
  if (type !== 'sf.Image') acts.push({ id: 'autoSize', label: 'Auto size', short: 'Auto size', iconKey: 'autosize', group: 'size', tip: 'Resize this shape to fit its content.', handler: () => autoSizeCell(cell) });
  // Match Container Height (1.23.0) — process diagrams drawn as Container lanes. From the SINGLE-container menu
  // it acts on EVERY lane in the diagram, not just this one: a uniform height is a property of the set, so
  // scoping it to the one you right-clicked would be meaningless. (The multi-select menu scopes it to the
  // selection instead — selection.js, same helper.) Process-only because it assumes the lanes-of-cards idiom.
  if (type === 'sf.Container' && isProcessDiagram()) {
    acts.push({ id: 'matchHeight', label: MATCH_HEIGHT_LABEL, short: 'Match height', iconKey: 'matchHeight', group: 'size', tip: 'Give every container lane in this diagram the same height.', handler: () => runMatchContainerHeights() });
  }

  // Save Shape - stash this shape (content + style) in My Shapes for reuse (the single-shape counterpart to the
  // multi-select "Save as Template"). Images can't be saved (storage), and a review comment is not a reusable shape.
  if (type !== 'sf.Image' && !isComment(cell)) acts.push({ id: 'saveShape', label: 'Save Shape', short: 'Save shape', iconKey: 'saveShape', group: 'save', tip: 'Keep this shape with its style in My Shapes for reuse.', handler: () => saveCellAsShape(cell) });

  return acts;
}

// ── Standard props tail (Size & Order section + footer buttons) ──────

export function finishStandardProps(cell, { sizeMode = 'pair', squareLabel = 'Size', autoSize = false, applySize = false,
  rotation = false, sizeExtras = null, convert = null, clone = true } = {}) {
  const type = cell.get('type');
  const size = section(prctx.bodyEl, 'Size & Order');
  if (sizeMode === 'pair') {
    addNumberPair(size,
      'Width', cell.size().width, w => cell.resize(w, cell.size().height),
      'Height', cell.size().height, h => cell.resize(cell.size().width, h));
  } else if (sizeMode === 'square') {
    addNumber(size, squareLabel, cell.size().width, v => cell.resize(v, v));
  } else if (sizeMode === 'widthOnly') {
    addNumber(size, 'Width', cell.size().width, w => cell.resize(w, cell.size().height));
  }
  if (sizeExtras) sizeExtras(size);
  if (rotation) addRotationField(size, cell);
  // autoSize: `true` routes the panel button through autoSizeCell — the SAME smart per-type sizer the right-click
  // "Auto size" uses (V8 reconcile), so the two buttons can't diverge. A FUNCTION is still accepted for any future
  // one-off, but the five formerly-divergent types now live in autoSizeCell instead.
  if (autoSize) addAutoSizeBtn(size, typeof autoSize === 'function' ? autoSize : () => autoSizeCell(cell));
  if (applySize) addApplySizeBtn(size, cell);
  addOrderButtons(size, cell);
  if (convert) convert.forEach(cv => addConvertBtn(prctx.footerEl, cv.label, cv.onClick));
  if (clone) addCloneBtn(prctx.footerEl, cell);
  addDeleteBtn(prctx.footerEl, () => { prctx.graph.removeCells([cell]); prctx.selection.clearSelection(); });
}
