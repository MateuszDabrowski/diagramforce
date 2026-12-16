// External-label auto-placement (CR-6.2) — extracted from canvas.js (Phase 4,
// Slice 9).
//
// Shapes with descriptions positioned OUTSIDE the body (Decision diamond, Event
// circle, DataObject) get their label side picked automatically based on which
// port sides have connecting links:
//   1st choice:  bottom (the current default)
//   2nd choice:  top
//   3rd choice:  right
//   4th choice:  left
//   fallback:    bottom (if all four sides are in use, accept the
//                collision rather than leave the label off-canvas)
// A label already on a side no link uses stays there (1.25.7): that is the
// author's choice, from the file or a previous placement.
//
// No save schema field — position is recomputed on every link topology change
// (add/remove, change:source, change:target) plus once at end of JSON load.
// Pure visual layout; the user doesn't need to think about it.
//
// Reads the live graph/paper + the load guard via the canvas context (cctx);
// canvas.js calls initExternalLabelAutoplace() once in init() after the cctx
// hydration block, and keeps cctx.isLoadingJSON synced in setLoadingJSON().
import { cctx } from './context.js?v=1.30.2';

const EXTERNAL_LABEL_SHAPES = new Set([
  'sf.BpmnEvent',
  'sf.BpmnGateway',
  'sf.BpmnDataObject',
]);

export const EXTERNAL_LABEL_SIDES = ['bottom', 'top', 'right', 'left'];

export const LABEL_SIDE_ATTRS = Object.assign(Object.create(null), {
  bottom: { x: 'calc(0.5 * w)', y: 'calc(h + 10)', textAnchor: 'middle', textVerticalAnchor: 'top' },
  top:    { x: 'calc(0.5 * w)', y: -10,            textAnchor: 'middle', textVerticalAnchor: 'bottom' },
  right:  { x: 'calc(w + 10)',  y: 'calc(0.5 * h)', textAnchor: 'start', textVerticalAnchor: 'middle' },
  left:   { x: -10,             y: 'calc(0.5 * h)', textAnchor: 'end',   textVerticalAnchor: 'middle' },
});

/**
 * Pure side-selection: pick the label side by priority bottom → top → right → left,
 * choosing the FIRST side that has no connecting link; if all four are in use, fall
 * back to bottom (accept the collision rather than leave the label off-canvas).
 * Exported for unit testing (the router.js precedent — extract the pure decision).
 * @param {Set<string>} usedSides sides ('bottom'|'top'|'right'|'left') that have a link
 * @returns {string} the chosen side, always a key of LABEL_SIDE_ATTRS
 */
export function pickLabelSide(usedSides) {
  for (const side of EXTERNAL_LABEL_SIDES) {
    if (!usedSides.has(side)) return side;
  }
  return 'bottom';
}

/**
 * The side a label currently sits on, read loosely from its attrs (the spec lets an author write only the attrs that
 * differ, e.g. `{ y: -10, textVerticalAnchor: 'bottom' }` for above), or null when it matches none of the four.
 * Pure, exported for unit testing.
 */
export function labelSideOf(label) {
  const x = label?.x, y = label?.y;
  const s = (v) => String(v ?? '').replace(/\s+/g, '');
  if (/^calc\(w\+\d+\)$/.test(s(x))) return 'right';
  if (typeof x === 'number' && x < 0) return 'left';
  if (typeof y === 'number' && y < 0) return 'top';
  if (y == null || /^calc\(h\+\d+\)$/.test(s(y))) return 'bottom';
  return null;
}

/**
 * The side to show a label on: where it already is while no link uses that side, else the first free side by
 * priority. Keeping a free side respects the author: a skill-written end event with its label to the right (spec
 * layout rule 1) was moved below on every load, under a note beside it (a client's HLD figure, 2026-10-14), because
 * bottom comes first. Pure, exported for unit testing.
 */
export function chooseLabelSide(current, usedSides) {
  return current && !usedSides.has(current) ? current : pickLabelSide(usedSides);
}

function computeUsedPortSides(cell) {
  const { graph } = cctx;
  const usedSides = new Set();
  if (!cell?.id || !graph) return usedSides;
  const cellId = cell.id;
  for (const link of graph.getLinks()) {
    const src = link.get('source');
    const tgt = link.get('target');
    if (src?.id === cellId && src.port) {
      const port = cell.getPort?.(src.port);
      if (port?.group) usedSides.add(port.group);
    }
    if (tgt?.id === cellId && tgt.port) {
      const port = cell.getPort?.(tgt.port);
      if (port?.group) usedSides.add(port.group);
    }
  }
  return usedSides;
}

function refreshExternalLabelPosition(cell) {
  const { paper } = cctx;
  if (!cell?.get || !paper) return;
  if (!EXTERNAL_LABEL_SHAPES.has(cell.get('type'))) return;
  const used = computeUsedPortSides(cell);
  const existing = cell.attr('label') || {};
  const chosen = chooseLabelSide(labelSideOf(existing), used);
  const sideAttrs = LABEL_SIDE_ATTRS[chosen];
  // Skip if already correct (avoids redundant attr writes that re-render
  // unnecessarily on every link change for unaffected cells).
  if (existing.x === sideAttrs.x && existing.y === sideAttrs.y
      && existing.textAnchor === sideAttrs.textAnchor
      && existing.textVerticalAnchor === sideAttrs.textVerticalAnchor) return;
  cell.attr('label', { ...existing, ...sideAttrs }, { silent: true });
  // silent: true keeps it out of history (auto-positioning isn't a
  // user-initiated change), but the view doesn't re-render on its own;
  // explicit view.update() pushes the new attrs through.
  paper.findViewByModel(cell)?.update?.();
}

export function initExternalLabelAutoplace() {
  const { graph, paper } = cctx;
  if (!paper || !graph) return;

  const refreshFromLink = (link) => {
    if (!link || cctx.isLoadingJSON) return;
    const srcId = link.get('source')?.id;
    const tgtId = link.get('target')?.id;
    if (srcId) refreshExternalLabelPosition(graph.getCell(srcId));
    if (tgtId) refreshExternalLabelPosition(graph.getCell(tgtId));
  };

  graph.on('add', (cell) => {
    if (cctx.isLoadingJSON) return;
    if (cell.isLink()) refreshFromLink(cell);
    else refreshExternalLabelPosition(cell);
  });
  graph.on('remove', (cell) => {
    if (cctx.isLoadingJSON) return;
    if (cell.isLink()) {
      // Link's endpoints are still on the model at removal time, so
      // refreshFromLink reads them before the GC sweeps the references.
      refreshFromLink(cell);
    }
  });
  graph.on('change:source change:target', refreshFromLink);

  // Initial pass — covers JSON-loaded diagrams and freshly-instantiated
  // diagrams where add events fired before this listener was wired up.
  // Deferred so it runs after the first paint and any post-load
  // bookkeeping.
  const fullPass = () => {
    for (const cell of graph.getElements()) {
      refreshExternalLabelPosition(cell);
    }
  };
  setTimeout(fullPass, 150);
  // ...and after EVERY later load too (a tab switch, an import, a Mermaid build, a Drive open): each listener above
  // skips while cctx.isLoadingJSON, and the boot pass was the only full one, so a diagram loaded after boot kept a
  // label on a side its links use until the next topology change (audit 2026-09-23). One deferred pass per load.
  let pending = null;
  graph.on('reset add', () => {
    if (!cctx.isLoadingJSON || pending) return;
    pending = setTimeout(() => { pending = null; fullPass(); }, 0);
  });
}
