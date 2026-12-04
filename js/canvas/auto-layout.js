// Auto-layout domain — extracted from canvas.js (Phase 4, Slice 3).
// Force-directed layout (autoLayout) + sequence-diagram lane alignment
// (analyzeSequenceLayout / applySequenceAutoLayout). Reads the live graph,
// paper, and fitContent through the canvas context (cctx); canvas.js is the
// sole writer and wires cctx.fitContent in init().
import { cctx } from './context.js?v=1.29.2';
import { STUB as ROUTER_STUB, PAD as ROUTER_PAD } from './router.js?v=1.29.2';
import { JOIN_LANE_GAP, assignJoinLanes, joinLaneCounts } from './join-lanes.js?v=1.29.2';
// The layered engine, extracted pure (Stage C C2) so it can also drive scoped group interiors (C5).
import { layoutGraphSubset, detectFlowAxis, planLaneNormalisation, planFlowZoneChains, planFlowZoneRefit, orderLayerColumns, planHubLayout, DATAMODEL_COLUMN_GAP } from './layout-core.js?v=1.29.2';
import { startBatch, endBatch } from '../history.js?v=1.29.2';
import { undoableLifelineOp } from './lifeline-undo.js?v=1.29.2';
// Flow tree layout (S3) — pure, does NOT use the barycentre core (avoids the F7 join defect).
import { computeFlowLayout } from './flow-layout.js?v=1.29.2';
import { flowConnectorType } from './link-styles.js?v=1.29.2';
import { resolveFlowLabelCollisions } from './flow-label-placement.js?v=1.29.2';


// ── Auto Layout (improved force-directed with tight packing) ─────────
// Groups (containers, zones, pools) are treated as single layout units —
// their embedded children move with them and maintain relative positions.
// Returns the number of top-level units it placed: 0 when there was nothing to arrange (fewer than two), so the
// caller can skip the port snap and label passes, which would otherwise rewrite connectors on a no-op (review H2-5).
// lastLayoutAxis() then names the axis it used, which `detectAxis` may have turned from the caller's `direction`.
let lastAxis = null;
export const lastLayoutAxis = () => lastAxis;
export function autoLayout(direction, opts = {}) {
  lastAxis = null;
  const { graph, paper, fitContent } = cctx;
  // v2 "Layered" (opts.align==='barycenter'): same ranks + crossing-minimised order as the default,
  // but the final COORDINATE step pulls each node toward its neighbours' barycentre so children sit
  // under their parents (the default only centres each layer by order). Default path is unchanged.
  const align = opts.align === 'barycenter' ? 'barycenter' : 'sequential';
  // Always frame the SETTLED layout. Refit group parents first (a BpmnPool reserves
  // its left header band; containers/zones hug their children) so their bounds are
  // real, fit once now, then once more on the next frame — embedding refits and
  // resize events can fire async, which would otherwise leave the fit slightly off.
  const fitAfterLayout = () => {
    cctx.refitAllParents?.();
    fitContent();
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => { cctx.fitContent?.(); });
  };
  // Nothing to arrange (fewer than two top-level units) returns BEFORE the frame settle below, so a no-op run
  // changes no geometry at all; it only frames the camera (review H2-5).
  // A review comment ON a shape (a Note with comment.for, js/comments.js) sits out: it follows its shape when the shape
  // moves, so laying it out or parking it in the margin would only fight that. A comment on nothing is a Note again.
  const elements = graph.getElements().filter((el) => !(el.get('type') === 'sf.Note' && el.get('comment')?.for));
  if (elements.length < 2) { if (elements.length) fitContent(); return 0; }


  const links = graph.getLinks();
  const grid = paper.options.gridSize || 16;

  // Build a set of embedded child IDs — these are excluded from top-level layout
  const embeddedIds = new Set();
  elements.forEach(el => {
    if (el.get('parent')) embeddedIds.add(el.id);
  });

  // PARKED ANNOTATIONS (Stage A): a free-floating Note / TextLabel / Legend / Image with NO connectors isn't part
  // of the flow - ranking it into the layout drags it into the diagram and overlaps content (the reported bug).
  // Pull these out of the layout and re-park them as a tidy right-hand margin AFTER the content settles. Only
  // UNCONNECTED, top-level ones (an annotation wired to a node stays in the flow).
  // `df.Table` is here for the converter-authored FACTS cards - a flow's `__flowmeta` / `__flowresources`, a
  // data graph's `__dgmeta`. They gloss the diagram rather than take part in it, and ranking one drags it into
  // the content: measured on a Profile data graph, the facts card landed at the BOTTOM of the tree, reported as
  // "it would be better if Table could be either on the side or above the first element". `isParkable` requires
  // NO connectors, so a table someone wired into their diagram stays in the layout where it belongs.
  const ANNOTATION_TYPES = new Set(['sf.Note', 'sf.TextLabel', 'df.Legend', 'sf.Image', 'df.Table']);
  const connectedIds = new Set();
  for (const l of links) { const s = l.get('source')?.id, t = l.get('target')?.id; if (s) connectedIds.add(s); if (t) connectedIds.add(t); }
  const isParkable = (el) => ANNOTATION_TYPES.has(el.get('type')) && !el.get('parent') && !connectedIds.has(el.id);
  const parkedAnnotations = elements.filter(isParkable);

  // Top-level elements to lay out (not embedded children, not parked annotations)
  const layoutEls = elements.filter(el => {
    if (embeddedIds.has(el.id)) return false;
    if (isParkable(el)) return false;
    return true;
  });
  // Count UNITS, not elements: two or more pools of one orientation are one unit (the pool stack below). Two stacked
  // pools with everything inside counted as two, so the run went on to the port snap and label passes and moved
  // nothing (review S3-1). Membership does not depend on sizes, so this can run before the frame settle.
  const poolCount = { h: 0, v: 0 };
  for (const el of layoutEls) if (el.get('type') === 'sf.BpmnPool') poolCount[el.prop('poolDirection') === 'vertical' ? 'v' : 'h']++;
  const unitCount = layoutEls.length - Math.max(poolCount.h - 1, 0) - Math.max(poolCount.v - 1, 0);
  if (unitCount < 2) { fitContent(); return 0; }

  // Settle every frame at its resting (content-hug) size BEFORE the units below are measured. fitAfterLayout
  // re-hugs them anyway, so a frame saved tighter than the 48 px wrap padding (any diagram from before 1.22.4)
  // grew 32 px per side AFTER it had been placed, into its neighbour. Measured on the stage-c fixtures: the
  // vertical-lanes Layer 3 zone overlapped Legacy Martech Stack by 32 px and horizontal-lanes' lanes each other by
  // 16 px, against 0 before 1.22.4 (bisected with the D0 route probe, 2026-10-12).
  cctx.refitAllParents?.();

  // Park the unconnected annotations in the right margin, stacked top-to-bottom (preserving their order), clear
  // of the laid-out content. Called AFTER content positions settle. Position changes are captured by the
  // recordPositionsBatch wrapper in runAutoLayout, so this undoes with the rest of the auto-layout.
  function parkAnnotations() {
    if (!parkedAnnotations.length) return;
    const bb = graph.getCellsBBox(layoutEls);
    if (!bb) return;
    const marginX = Math.round(bb.x + bb.width + grid * 6);
    let y = Math.round(bb.y);
    parkedAnnotations.slice().sort((a, b) => a.position().y - b.position().y).forEach((a) => {
      const cur = a.position();
      a.translate(marginX - cur.x, y - cur.y);
      y += a.size().height + 32;
    });
  }

  // POOL STACKS (review P2, 2026-10-15). BPMN pools are swimlanes, so they stay stacked ACROSS the flow whatever the
  // direction: horizontal pools top to bottom, vertical pools side by side, in their current order, left (top) edges
  // aligned. As separate units the engine ranked them along the flow: Horizontal lined stacked horizontal pools up end
  // to end, and a flow from a lower pool to an upper one could swap the lanes on Vertical. Each stack is ONE rigid unit
  // to the engine, so the rest of the diagram is laid out around it and cannot land on it (a frame left where it was is
  // what got the zone exclusion reverted, approaches/auto-layout.md). A gap the author left between two pools is kept
  // up to POOL_STACK_GAP, so touching lanes stay touching; overlapping pools close up to touch.
  const POOL_STACK_GAP = 64;
  const stackOf = new Map();   // pool id -> { id, vertical, w, h, off: Map<pool id, offset along the stack> }
  for (const vertical of [false, true]) {
    const stack = layoutEls.filter((el) => el.get('type') === 'sf.BpmnPool' && (el.prop('poolDirection') === 'vertical') === vertical);
    if (stack.length < 2) continue;
    const along = vertical ? 'x' : 'y', across = vertical ? 'y' : 'x', len = vertical ? 'width' : 'height';
    stack.sort((a, b) => a.position()[along] - b.position()[along] || a.position()[across] - b.position()[across]);
    const st = { id: `__poolstack-${vertical ? 'v' : 'h'}`, vertical, w: 0, h: 0, off: new Map() };
    let at = 0;
    stack.forEach((p, i) => {
      if (i) {
        const prev = stack[i - 1];
        at += Math.min(Math.max(p.position()[along] - (prev.position()[along] + prev.size()[len]), 0), POOL_STACK_GAP);
      }
      st.off.set(p.id, at);
      at += p.size()[len];
      if (vertical) st.h = Math.max(st.h, p.size().height); else st.w = Math.max(st.w, p.size().width);
    });
    if (vertical) st.w = at; else st.h = at;
    for (const p of stack) stackOf.set(p.id, st);
  }
  const unitIdOf = (id) => stackOf.get(id)?.id ?? id;

  // Layout UNITS: each top-level element as a box. Sizes are the element's own size —
  // embedded children ride along with their parent (groups are rigid units on this path).
  // A pool stack takes the place of its first pool in the order (the engine's determinism contract).
  const units = [];
  const placed = new Set();
  for (const el of layoutEls) {
    const st = stackOf.get(el.id);
    if (st) {
      if (!placed.has(st)) { placed.add(st); units.push({ id: st.id, w: st.w, h: st.h }); }
      continue;
    }
    const s = el.size();
    units.push({ id: el.id, w: s.width, h: s.height });
  }
  const unitIds = new Set(layoutEls.map((el) => el.id));

  // Helper: resolve an element ID to its top-level layout ID
  function toLayoutId(cellId) {
    if (unitIds.has(cellId)) return cellId;
    const cell = graph.getCell(cellId);
    const parentId = cell?.get('parent');
    if (parentId && unitIds.has(parentId)) return parentId;
    // Nested deeper — walk up (visited-guarded: a parent loop must end the walk, not hang Auto Layout)
    let cur = cell;
    const seen = new Set();
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      const pid = cur.get('parent');
      if (!pid) break;
      if (unitIds.has(pid)) return pid;
      cur = graph.getCell(pid);
    }
    return null;
  }

  // Resolve every link onto the units it connects. Self-edges and links whose endpoints don't
  // resolve are dropped (layoutGraphSubset also guards, but keep the intent visible here).
  // A flow between two pools of one stack is internal to that unit, so it drops out as a self-edge too.
  const edges = [];
  for (const link of links) {
    const sId = unitIdOf(toLayoutId(link.get('source')?.id));
    const tId = unitIdOf(toLayoutId(link.get('target')?.id));
    if (sId && tId && sId !== tId) edges.push({ source: sId, target: tId });
  }

  // Detect diagram type to choose layout direction
  // Flow/BPMN → horizontal (left-to-right), everything else → vertical (top-to-bottom)
  // The AXIS is the caller's decision, not the engine's — Stage C M2 will override this in laneMode.
  let isHorizontal;
  if (direction === 'horizontal') {
    isHorizontal = true;
  } else if (direction === 'vertical') {
    isHorizontal = false;
  } else {
    // Auto-detect based on element types
    const HORIZONTAL_TYPES = new Set([
      'sf.FlowProcess', 'sf.FlowDecision', 'sf.FlowTerminator', 'sf.FlowDatabase',
      'sf.FlowDocument', 'sf.FlowIO', 'sf.FlowPredefined',
      'sf.BpmnEvent', 'sf.BpmnTask', 'sf.BpmnGateway', 'sf.BpmnSubprocess', 'sf.BpmnLoop',
    ]);
    const horizCount = layoutEls.filter(el => HORIZONTAL_TYPES.has(el.get('type'))).length;
    isHorizontal = horizCount > layoutEls.length / 2;
  }

  // GEOMETRIC AXIS DETECTION (Stage C M2) — opt-in via opts.detectAxis (the promoted "Auto Layout"
  // button). The button hard-codes 'vertical', so a diagram a human drew LEFT→RIGHT (numbered lanes
  // running across the page) is otherwise rotated into an unreadable tall column. Read the intended
  // axis back out of the EXISTING geometry and let it win — but ONLY in "lane mode", i.e. a diagram
  // that is mostly grouped content (≥2 top-level Zone/Container groups AND ≥50% of cells embedded).
  // The gate matters: a hub diagram can have 2 containers sitting side-by-side (wide x-spread) while
  // its real flow is vertical — mixed-hub is exactly that (28% embedded), so it stays OFF this path.
  if (opts.detectAxis) {
    const groups = layoutEls.filter((el) => {
      const t = el.get('type');
      return t === 'sf.Zone' || t === 'sf.Container';
    });
    const laneMode = groups.length >= 2 && (embeddedIds.size / elements.length) >= 0.5;
    if (laneMode) {
      // Read the axis from the LANE (group) arrangement — that is where the author's intent lives.
      const boxes = groups.map((g) => { const p = g.position(), s = g.size(); return { x: p.x, y: p.y, w: s.width, h: s.height }; });
      const axis = detectFlowAxis(boxes);
      if (axis.confident) isHorizontal = axis.isHorizontal;   // ambiguous spread ⇒ keep the caller's default
    }
  }

  // The layered engine (Stage C C2): ranks + crossing reduction + coordinates + component
  // stacking + overlap removal. Pure — returns local, unrounded coordinates.
  // Gaps come from the engine's defaults (GAP_X/GAP_Y keyed on the axis).
  // breakCycles (Stage C M6): architecture diagrams legitimately contain feedback edges
  // (reports/analytics flowing back upstream). Ranking on the raw graph let those poison the
  // longest-path levels — the mixed-hub fixture collapsed to a single 12-node rank (a 3729px smear)
  // and the lane diagram's flow order inverted. Ignore back-edges when RANKING; they still render.
  //
  // maxRankExtent (M7 rank wrapping) is OFF for every type (owner call 2026-10-31; datamodel since 1.22.0). A row
  // reads as a level, so a wrapped rank showed levels that are not there: on the two real diagrams in the repo's
  // history it fires on, it stacked source zones under each other. Its aspect and skew gains on mixed-hub could not
  // see that. A caller may still pass it; approaches/auto-layout.md has the history.
  // gridSingletons: unlinked units pack into a grid after the connected components instead of one column (review H2-7).
  // A data model that is a star (one table joined to many on its key columns) takes the hub layout instead, in either
  // direction: field joins leave a card sideways, so the joined tables go in columns either side of the hub (owner
  // decision 2026-10-16, option C). Anything else returns null and keeps the layered layout below, including a data
  // graph whose relationship links join whole objects (datamodel-autolayout.spec.js).
  const hubPlan = opts.hub ? planHubLayout(
    units.map((u) => { const el = graph.getCell(u.id); const p = el?.position() || { x: 0, y: 0 }; return { ...u, x: p.x, y: p.y }; }),
    hubEdges(links, toLayoutId, unitIdOf), { minGap: opts.crossGap ?? DATAMODEL_COLUMN_GAP, stub: ROUTER_STUB, laneGap: JOIN_LANE_GAP,
      joinPort: (port) => typeof port === 'string' && /^field-(left|right)-/.test(port) }) : null;
  const pos = hubPlan || layoutGraphSubset(units, edges, {
    isHorizontal, align, breakCycles: true, gridSingletons: true,
    maxRankExtent: opts.maxRankExtent ?? 0, rankMedianFactor: opts.rankMedianFactor ?? 2,
    // `crossGap`: the gap between neighbouring cards of one rank (columns, on a top-down layout). Data models pass
    // DATAMODEL_COLUMN_GAP; everything else keeps DEFAULT_GAPS.
    ...(opts.crossGap ? (isHorizontal ? { gapY: opts.crossGap } : { gapX: opts.crossGap }) : {}),
  });

  // Apply positions — move parents and let embedded children follow
  let globalMinX = Infinity, globalMinY = Infinity;
  for (const [, p] of pos) {
    globalMinX = Math.min(globalMinX, p.x);
    globalMinY = Math.min(globalMinY, p.y);
  }
  const PAD = grid * 4;
  layoutEls.forEach(el => {
    const st = stackOf.get(el.id);
    const p = pos.get(st ? st.id : el.id);
    if (!p) return;
    // A stacked pool sits at its offset along the stack (y for horizontal pools, x for vertical ones).
    const at = st ? st.off.get(el.id) : 0;
    const ax = st?.vertical ? at : 0, ay = st && !st.vertical ? at : 0;
    // Translate the whole layout to a grid-aligned origin (PAD) but keep EXACT relative positions - round to
    // INTEGER, not to the grid. A per-node grid-snap (`round(x/grid)*grid`) rounds two centre-aligned nodes of
    // DIFFERENT widths to DIFFERENT centres (e.g. a 120-wide Process at 384 and its aligned 60-wide child land on
    // 384 and 416 -> centres 444 vs 446), which jogs an otherwise-straight connector. Integer rounding shifts both
    // by the same fractional amount, so aligned centres stay aligned and the connector renders dead-straight.
    const newX = Math.round(p.x - globalMinX + PAD + ax);
    const newY = Math.round(p.y - globalMinY + PAD + ay);
    const oldPos = el.position();
    const dx = newX - oldPos.x;
    const dy = newY - oldPos.y;
    // Move the element — JointJS automatically moves embedded children
    el.translate(dx, dy);
  });

  parkAnnotations();   // re-park unconnected Note/TextLabel/Legend/Image to the right margin (Stage A)

  fitAfterLayout();
  lastAxis = isHorizontal ? 'horizontal' : 'vertical';
  return units.length;
}

// The edges the hub layout reads: unit ids plus, for an end on the unit's own port, the port name and its offset from
// the card top (a field row's port sits at its row).
function hubEdges(links, toLayoutId, unitIdOf) {
  const out = [];
  for (const link of links) {
    const s = link.get('source') || {}, t = link.get('target') || {};
    const sId = unitIdOf(toLayoutId(s.id)), tId = unitIdOf(toLayoutId(t.id));
    if (!sId || !tId || sId === tId) continue;
    const end = (ep, unitId) => {
      if (ep.id !== unitId || typeof ep.port !== 'string') return {};
      const y = cctx.graph.getCell(ep.id)?.getPort?.(ep.port)?.args?.y;
      return { port: ep.port, y: typeof y === 'number' ? y : undefined };
    };
    const a = end(s, sId), b = end(t, tId);
    out.push({ source: sId, target: tId, sourcePort: a.port, targetPort: b.port, sourcePortY: a.y, targetPortY: b.y });
  }
  return out;
}

/**
 * Data model Auto Layout, after the cards move: turn every field and relationship port on a card's left or right side
 * to face the card at the other end (owner decision 2026-10-16, option C). A join saved on the right of both cards
 * wrapped around one of them once Auto Layout put them side by side. Cards that share a column keep a shared side:
 * where the two ends disagree, both take the side away from the middle of the diagram. Top and bottom ports are left
 * to snapLinksToPorts. Returns how many links changed. Inside runAutoLayout's position batch, so it undoes with it.
 */
export function refaceDataModelPorts() {
  const { graph } = cctx;
  const sideOf = (port) => (typeof port !== 'string' ? null
    : port.startsWith('field-left-') || port === 'er-left' ? 'left'
    : port.startsWith('field-right-') || port === 'er-right' ? 'right' : null);
  const turn = (port, side) => (port.startsWith('field-')
    ? `field-${side}-${port.replace(/^field-(left|right)-/, '')}` : `er-${side}`);
  const objects = graph.getElements().filter((e) => e.get('type') === 'sf.DataObject');
  if (!objects.length) return 0;
  const bb = graph.getCellsBBox(objects);
  const midX = bb ? bb.x + bb.width / 2 : 0;
  let changed = 0;
  for (const link of graph.getLinks()) {
    const s = link.get('source') || {}, t = link.get('target') || {};
    const ss = sideOf(s.port), ts = sideOf(t.port);
    if (!ss || !ts || s.id === t.id) continue;
    const sc = graph.getCell(s.id), tc = graph.getCell(t.id);
    if (!sc || !tc) continue;
    const a = sc.getBBox(), b = tc.getBBox();
    let want;
    if (a.x + a.width <= b.x) want = ['right', 'left'];
    else if (b.x + b.width <= a.x) want = ['left', 'right'];
    else if (ss !== ts) { const away = (a.x + a.width / 2) < midX ? 'left' : 'right'; want = [away, away]; }
    else continue;
    if (want[0] === ss && want[1] === ts) continue;
    if (want[0] !== ss) link.source({ ...s, port: turn(s.port, want[0]) });
    if (want[1] !== ts) link.target({ ...t, port: turn(t.port, want[1]) });
    changed++;
  }
  return changed;
}

// ── Data Mapping Auto Layout ─────────────────────────────────────────
// One COLUMN per Data Cloud layer TYPE — every Source zone shares a column, every DLO zone the
// next, etc. — and one column per GENERIC layer (no Data Cloud layerStage: a lineage's Raw / Staging / Mart), with
// the flow running left→right:
//   generic layers (in mapping-flow order) → Source → DLO → DMO → Activation, then flow-depth columns of free objects.
// Same-type zones stack vertically within their column; an EMPTY layer zone keeps its height and sits at the
// foot of its type's column, while a zone holding only other shapes stays put. All columns top-align at TOP, and
// the whole layout is anchored at the current top-left of the laid-out zones and objects (it restarted at the
// canvas origin and left empty zones where they were, under a re-flowed column - review H2-9). A lane is moved with
// translate(), so a note or label inside it keeps its place in the lane, and the lane keeps room for it. One the
// re-stacked cards would cover moves below them instead.
// Object + zone order WITHIN a column is chosen by a barycentre sweep that shortens the
// total connector length (connected objects line up across columns). Unzoned objects each
// form a singleton unit in a flow-depth column appended at the right.
export function applyDataMappingLayout() {   // false when there was nothing to arrange (review H2-5)
  const { graph, fitContent } = cctx;
  const objects = graph.getElements().filter(e => e.get('type') === 'sf.DataObject');
  if (objects.length < 2) return false;
  // A zone that holds other shapes but no object (a note, a label, an icon) is decoration, not a lane: it stays where
  // it is, with its contents. A zone with no layerStage would open a column of its own. Only a truly EMPTY zone
  // joins its type's column, or takes a column of its own when it is a generic layer (review H2-9).
  const objectsIn = z => (z.get('embeds') || []).map(id => graph.getCell(id)).filter(c => c && c.get('type') === 'sf.DataObject');
  const zones = graph.getElements().filter(e => e.get('type') === 'sf.Zone'
    && (!(e.get('embeds') || []).length || objectsIn(e).length));

  const OBJ_GAP = 36;   // vertical gap between objects within a zone
  const ZONE_GAP = 56;  // vertical gap between stacked zones in one column
  const LANE_GAP = 200; // horizontal gap between columns
  // Zone inner padding = the frame fit's (embedding.js PARENT_FIT_PADDING), derived the same way from the router so
  // the two cannot drift. At the old 16 the lane border ran through every connector end (the router's 16px arrow
  // offset), and the first card drag re-fitted the lane to 48 anyway - wider, shifted, and out of step with its
  // neighbours (owner call 2026-09-25, 1.22.4 for the frame rule itself). 48 also clears the layer label on top.
  const PAD = ROUTER_STUB + ROUTER_PAD;   // 48: zone inner side / bottom padding
  const HEAD = PAD;                       // zone inner top inset
  // Shared upper edge for every column and the first column's left edge: the current top-left of what is laid out,
  // as applyFlowLayout anchors, so a title above the lanes stays above them.
  const laidOut = [...objects, ...zones];
  const TOP = Math.round(Math.min(...laidOut.map((e) => e.position().y)));
  const LEFT = Math.round(Math.min(...laidOut.map((e) => e.position().x)));

  // Undirected object↔object mapping adjacency (for the barycentre).
  const objIds = new Set(objects.map(o => o.id));
  const adj = new Map(objects.map(o => [o.id, []]));
  // Directed incoming (free objects → flow-depth).
  const inn = new Map(objects.map(o => [o.id, []]));
  for (const l of graph.getLinks()) {
    if (l.prop('linkKind') !== 'mapping') continue;
    const s = l.get('source')?.id, t = l.get('target')?.id;
    if (objIds.has(s) && objIds.has(t) && s !== t) { adj.get(s).push(t); adj.get(t).push(s); inn.get(t).push(s); }
  }

  // Classify zones into type-columns. A unit = one zone + its objects (or, for a free
  // object, a zone-less singleton). Column order = TYPE_ORDER, free columns appended. 'custom' is every zone without a
  // Data Cloud layerStage, and each of those is a column of its own (below).
  const TYPE_ORDER = ['custom', 'source', 'dlo', 'dmo', 'activation'];
  // `datastream` shares the SOURCE band (same blue): it lays out in the leftmost column,
  // stacked directly below the Source zone(s) — see the source-column sort below.
  const typeOf = s => {
    if (s === 'datastream') return 'source';
    return (s === 'source' || s === 'dlo' || s === 'dmo' || s === 'activation') ? s : 'custom';
  };
  // A lane's OTHER shapes (a note, a label), each with its offset from the lane's top-left. The lane is translated, so
  // they keep that offset (owner decision on review H2-9: it was moved with position(), which left them behind, over a
  // card of the re-flowed column), unless the re-stacked cards would cover one (placeDecor below). `toY` is the
  // offset it ends at.
  const decorOf = (z) => {
    const zp = z.position();
    return z.getEmbeddedCells().filter((c) => c.isElement() && c.get('type') !== 'sf.DataObject').map((c) => {
      const b = c.getBBox();
      return { cell: c, dx: b.x - zp.x, dy: b.y - zp.y, w: b.width, h: b.height, toY: b.y - zp.y };
    });
  };
  const unitsByType = new Map();
  const laned = new Set();
  const zoneOf = new Map();   // object id -> its lane's zone id
  for (const z of zones) {
    const kids = objectsIn(z);
    kids.forEach(k => { laned.add(k.id); zoneOf.set(k.id, z.id); });   // an empty zone is still a unit: it takes its place in its column
    const t = typeOf(z.get('layerStage'));
    if (!unitsByType.has(t)) unitsByType.set(t, []);
    unitsByType.get(t).push({ zone: z, objects: kids, decor: decorOf(z), reach: { right: 0, bottom: 0 } });
  }
  const columns = [];
  for (const t of TYPE_ORDER) {
    if (!unitsByType.has(t)) continue;
    if (t !== 'custom') { columns.push({ units: unitsByType.get(t) }); continue; }
    // Generic layers: a column each, ordered by the mappings between them (orderLayerColumns: a layer after every
    // layer that maps into it, the leftmost first among the rest). They shared one column until 2026-10-15, so a
    // Raw -> Staging -> Mart lineage (SQL Studio) collapsed into a single stack on Auto Layout.
    const generic = unitsByType.get(t);
    const byId = new Map(generic.map((u) => [u.zone.id, u]));
    const edges = [];
    for (const l of graph.getLinks()) {
      if (l.prop('linkKind') !== 'mapping') continue;
      const s = zoneOf.get(l.get('source')?.id), d = zoneOf.get(l.get('target')?.id);
      if (byId.has(s) && byId.has(d) && s !== d) edges.push({ source: s, target: d });
    }
    const order = orderLayerColumns(generic.map((u) => ({ id: u.zone.id, ...u.zone.position() })), edges);
    for (const id of order) columns.push({ units: [byId.get(id)] });
  }

  // Free (unzoned) objects → flow-depth pseudo-columns appended after the typed ones.
  const free = objects.filter(o => !laned.has(o.id));
  if (free.length) {
    const freeSet = new Set(free.map(o => o.id));
    const depth = new Map();
    const calc = (id, seen) => {
      if (depth.has(id)) return depth.get(id);
      if (seen.has(id)) return 0;          // cycle guard
      seen.add(id);
      let d = 0;
      for (const p of inn.get(id)) if (freeSet.has(p)) d = Math.max(d, calc(p, seen) + 1);
      seen.delete(id); depth.set(id, d); return d;
    };
    free.forEach(o => calc(o.id, new Set()));
    const byDepth = new Map();
    free.forEach(o => { const d = depth.get(o.id); if (!byDepth.has(d)) byDepth.set(d, []); byDepth.get(d).push(o); });
    [...byDepth.keys()].sort((a, b) => a - b).forEach(d =>
      columns.push({ units: byDepth.get(d).map(o => ({ zone: null, objects: [o] })) }));
  }
  if (!columns.length) return false;

  // The cards re-stack HEAD below the lane's top at OBJ_GAP, so a note kept at its offset can land under a card: one
  // between two cards, or one just below a lane packed tighter than OBJ_GAP. A shape whose box meets the cards' x-range
  // and y-span moves below the cards and the shapes that stay, in its old top-to-bottom order, at its own x. The span
  // does not depend on the card order, so this is decided once. `reach`: how far the shapes reach right and down from
  // the lane's top-left. The lane is sized past it.
  const placeDecor = (u, maxW) => {
    const objW = Math.max(...u.objects.map((o) => o.size().width));
    const x0 = PAD + (maxW - objW) / 2, x1 = x0 + objW;   // cards are centred on the column (final placement)
    const y1 = HEAD + u.objects.reduce((s, o) => s + o.size().height + OBJ_GAP, -OBJ_GAP);
    const inWay = (d) => d.dx < x1 && x0 < d.dx + d.w && d.dy < y1 && HEAD < d.dy + d.h;
    let y = Math.max(y1, ...u.decor.filter((d) => !inWay(d)).map((d) => d.dy + d.h)) + OBJ_GAP;
    for (const d of u.decor.filter(inWay).sort((a, b) => a.dy - b.dy)) { d.toY = Math.round(y); y = d.toY + d.h + OBJ_GAP; }
    for (const d of u.decor) {
      u.reach.right = Math.max(u.reach.right, d.dx + d.w);
      u.reach.bottom = Math.max(u.reach.bottom, d.toY + d.h);
    }
  };
  for (const col of columns) {
    const allObjs = col.units.flatMap((u) => u.objects);
    if (!allObjs.length) continue;
    const maxW = Math.max(...allObjs.map((o) => o.size().width));
    for (const u of col.units) if (u.zone && u.objects.length) placeDecor(u, maxW);
  }

  // Live centre-y per object, seeded from current positions; restack() rewrites it.
  const cy = new Map(objects.map(o => [o.id, o.position().y + o.size().height / 2]));
  // Stack a column top→down in its CURRENT unit/object order, recording each object's y
  // (in `_objY`) and refreshing `cy`. All columns start at TOP, so they top-align.
  const restack = (col) => {
    let y = TOP;
    for (const u of col.units) {
      u._objY = new Map();
      if (!u.objects.length) { u._top = y; y += u.zone.size().height + ZONE_GAP; continue; }   // empty layer
      u._top = y;
      if (u.zone) y += HEAD;
      for (const o of u.objects) {
        const h = o.size().height;
        u._objY.set(o.id, y);
        cy.set(o.id, y + h / 2);
        y += h + OBJ_GAP;
      }
      y -= OBJ_GAP;
      if (u.zone) y = Math.max(y + PAD, u._top + u.reach.bottom + PAD);   // room for the lane's note
      y += ZONE_GAP;
    }
  };
  columns.forEach(restack);

  // Barycentre sweeps: order objects within a unit, and units within a column, by the
  // mean centre-y of their connected neighbours — pulling connected objects level and
  // shortening connectors. Alternating L→R / R→L passes propagate both ways.
  const bary = (id) => { const ns = adj.get(id); if (!ns.length) return cy.get(id); let s = 0; for (const n of ns) s += cy.get(n); return s / ns.length; };
  for (let pass = 0; pass < 4; pass++) {
    const order = (pass % 2 === 0) ? columns : [...columns].reverse();
    for (const col of order) {
      for (const u of col.units) u.objects.sort((a, b) => bary(a.id) - bary(b.id));
      const uMean = u => u.objects.reduce((s, o) => s + bary(o.id), 0) / u.objects.length;
      col.units.sort((a, b) => {
        // Empty layers go to the foot of the column: they have no barycentre to sort by.
        const ea = a.objects.length ? 0 : 1, eb = b.objects.length ? 0 : 1;
        if (ea !== eb) return ea - eb;
        if (ea) return 0;
        // Pin Data Stream zones BELOW Source zones in the shared leftmost band (same blue,
        // conceptually "below Source") — regardless of barycentre, which would otherwise let a
        // Data Stream lane float above Source.
        const sa = a.zone?.get('layerStage') === 'datastream' ? 1 : 0;
        const sb = b.zone?.get('layerStage') === 'datastream' ? 1 : 0;
        if (sa !== sb) return sa - sb;
        return uMean(a) - uMean(b);
      });
      restack(col);
    }
  }

  // Room for the join lanes (join-lanes.js; SQL Studio's lineage, 2026-10-16): the zone's side padding fits one lane, and
  // each further lane on that side needs JOIN_LANE_GAP more, or the outer lanes draw on or past the dashed border.
  // Counted on the final card heights, as the router will see them.
  const laneRoom = (col) => {
    const yOf = new Map();
    for (const u of col.units) for (const o of u.objects) yOf.set(o.id, u._objY.get(o.id));
    const sideOf = (port) => (/^(field-left-|er-left$)/.test(String(port || '')) ? 'left' : /^(field-right-|er-right$)/.test(String(port || '')) ? 'right' : null);
    const portY = (cell, port) => (cell?.get('ports')?.items || []).find((q) => q.id === port)?.args?.y ?? null;
    const items = [];
    for (const l of graph.getLinks()) {
      if (l.get('linkKind') === 'mapping' || l.get('router')?.name !== 'sfManhattan' || (l.get('vertices') || []).length) continue;
      const s = l.get('source'), t = l.get('target');
      if (!yOf.has(s?.id) || !yOf.has(t?.id) || s.id === t.id) continue;
      const side = sideOf(s.port);
      if (!side || side !== sideOf(t.port)) continue;
      const sy = portY(graph.getCell(s.id), s.port), ty = portY(graph.getCell(t.id), t.port);
      if (typeof sy !== 'number' || typeof ty !== 'number') continue;
      const y1 = yOf.get(s.id) + sy, y2 = yOf.get(t.id) + ty;
      items.push({ id: l.id, side, edge: 0, ports: [`${s.id}::${s.port}`, `${t.id}::${t.port}`], y1: Math.min(y1, y2), y2: Math.max(y1, y2) });
    }
    return joinLaneCounts(assignJoinLanes(items, { stub: ROUTER_STUB }), items);
  };

  // Final placement: assign x per column, then position/resize zones + objects.
  let cursorX = LEFT;
  for (const col of columns) {
    const allObjs = col.units.flatMap(u => u.objects);
    // A column of empty layers only keeps the widest one's content width.
    const maxW = allObjs.length ? Math.max(...allObjs.map(o => o.size().width))
      : Math.max(...col.units.map(u => u.zone.size().width - PAD * 2));
    const hasZone = col.units.some(u => u.zone);
    const room = hasZone && allObjs.length ? laneRoom(col) : { left: 0, right: 0 };
    const extraL = JOIN_LANE_GAP * Math.max(0, room.left - 1), extraR = JOIN_LANE_GAP * Math.max(0, room.right - 1);
    const colW = Math.max(maxW + (hasZone ? PAD * 2 : 0), ...col.units.filter(u => u.zone).map(u => u.reach.right + PAD)) + extraL + extraR;
    const contentX = cursorX + (hasZone ? PAD : 0) + extraL;
    // translate(), not position(): a note or label inside the lane comes along (review H2-9).
    const moveZone = (z, x, y) => { const p = z.position(); z.translate(Math.round(x) - p.x, Math.round(y) - p.y); };
    for (const u of col.units) {
      if (!u.objects.length) {
        moveZone(u.zone, cursorX, u._top);
        u.zone.resize(Math.round(colW), Math.round(u.zone.size().height));
        continue;
      }
      if (u.zone) {
        const lastO = u.objects[u.objects.length - 1];
        const top = u._top;
        const bottom = Math.max(u._objY.get(lastO.id) + lastO.size().height, top + u.reach.bottom) + PAD;
        moveZone(u.zone, cursorX, top);
        u.zone.resize(Math.round(colW), Math.round(bottom - top));
      }
      for (const o of u.objects) {
        o.position(Math.round(contentX + (maxW - o.size().width) / 2), Math.round(u._objY.get(o.id)));
      }
      // A shape the cards would cover goes below them (placeDecor). The rest rode along with the lane.
      for (const d of u.decor || []) if (d.toY !== d.dy) d.cell.translate(0, d.toY - d.dy);
    }
    cursorX += colW + LANE_GAP;
  }

  fitContent();
  return true;
}

// ── Flow Auto Layout (S3) ────────────────────────────────────────────
// A type-owned vertical tree layout for the 'flow' diagram type. Reads df.Flow* elements + their standard.Link
// edges (fault edges — derived from the red style — route off to the side), computes positions with the PURE
// tree layout (computeFlowLayout — NOT the
// barycentre core), and writes element positions ONLY (never link vertices). Anchored at the current top-left so
// the layout doesn't teleport; the toolbar wraps this in recordPositionsBatch (one undo entry) + snapLinksToPorts
// (facing-port attach) + a re-fit. Links re-route through sfManhattan on the next render.
export function applyFlowLayout() {   // false when there was nothing to arrange (review H2-5)
  const { graph } = cctx;
  const elements = graph.getElements().filter((e) => String(e.get('type')).startsWith('df.Flow'));
  if (elements.length < 2) return false;
  const ids = new Set(elements.map((e) => e.id));
  // Pass each node's CURRENT centre-x so the layout keeps sibling branches in the left-to-right order the user
  // arranged them (rather than re-ordering by link-creation order).
  const nodes = elements.map((e) => ({ id: e.id, w: e.size().width, h: e.size().height, cx: e.position().x + e.size().width / 2 }));
  const edges = [];
  const flowLinks = [];
  for (const l of graph.getLinks()) {
    const s = l.get('source')?.id, t = l.get('target')?.id;
    if (ids.has(s) && ids.has(t)) {
      // Classify by connector TYPE: Fault = lateral, Go To = a cross-reference that must NOT shape the tree (a
      // forward Go To would otherwise drag its target down like a real edge), Standard = the spine.
      const t3 = flowConnectorType(l);
      edges.push({ source: s, target: t, kind: t3 === 'fault' ? 'fault' : t3 === 'goto' ? 'goto' : 'regular' });
      flowLinks.push(l);
    }
  }
  // Stage bands and Group zones are un-embedded sf.Zone rectangles, so nothing moved them: after a layout they framed
  // empty space or the wrong cards (review H2-4). Snapshot what each frames now; a single-entry, single-exit chain
  // (a stage and its steps) is placed as one stacked unit, as the converter does; every zone refits after placing.
  const boxOf = (c) => { const p = c.position(), s = c.size(); return { x: p.x, y: p.y, width: s.width, height: s.height }; };
  const zones = graph.getElements().filter((e) => e.get('type') === 'sf.Zone' && !e.get('parent')).map((z) => ({ id: z.id, box: boxOf(z) }));
  const cardsBefore = elements.map((e) => ({ id: e.id, box: boxOf(e) }));
  const chains = planFlowZoneChains(zones, cardsBefore, edges);
  const headOf = new Map();
  for (const [head, rest] of chains) for (const id of rest) headOf.set(id, head);
  const sizeById = new Map(nodes.map((n) => [n.id, n]));
  const layoutNodes = nodes.filter((n) => !headOf.has(n.id))
    .map((n) => (chains.has(n.id) ? { ...n, stack: chains.get(n.id).map((id) => ({ id, h: sizeById.get(id).h })) } : n));
  const layoutEdges = edges.map((e) => ({ ...e, source: headOf.get(e.source) || e.source, target: headOf.get(e.target) || e.target }));
  const pos = computeFlowLayout({ nodes: layoutNodes, edges: layoutEdges });
  // Anchor at the current bounding-box top-left so the tree lands roughly where the flow already is.
  let ox = Infinity, oy = Infinity;
  for (const e of elements) { const p = e.position(); if (p.x < ox) ox = p.x; if (p.y < oy) oy = p.y; }
  for (const e of elements) {
    const p = pos.get(e.id);
    if (p) e.position(Math.round(ox + p.x), Math.round(oy + p.y));
  }
  const refit = planFlowZoneRefit(zones, cardsBefore.map((c) => ({ id: c.id, before: c.box, after: boxOf(graph.getCell(c.id)) })));
  for (const [id, b] of refit) {
    const z = graph.getCell(id);
    z.position(Math.round(b.x), Math.round(b.y));
    z.resize(Math.round(b.width), Math.round(b.height));
  }
  // Re-snap each flow link's ports + clear stale vertices + re-centre its label. A flow is a strict TOP-DOWN
  // tree, so a link snaps by VERTICAL direction (parent above child → source-bottom / target-top), NOT by the
  // generic "facing port" heuristic which, when a branch sits a full column to the side, wrongly picks the side
  // ports (the reported decision-fork side-attach). A GO TO is a free cross-reference — leave its user-set ports.
  for (const l of flowLinks) {
    if ((l.get('vertices') || []).length) l.set('vertices', []);
    const labels = l.labels?.() || [];
    if (labels.length) l.labels(labels.map((lb) => ({ ...lb, position: { distance: 0.5, offset: 0 } })));
    if (flowConnectorType(l) === 'goto') continue;
    const s = graph.getCell(l.get('source')?.id), t = graph.getCell(l.get('target')?.id);
    if (!s || !t) continue;
    const down = (t.position().y + t.size().height / 2) >= (s.position().y + s.size().height / 2);
    const sp = down ? 'port-bottom' : 'port-top', tp = down ? 'port-top' : 'port-bottom';
    if (s.getPort?.(sp)) l.source({ id: s.id, port: sp });
    if (t.getPort?.(tp)) l.target({ id: t.id, port: tp });
  }
  // ...then RESOLVE the labels we just re-centred. Auto Layout resets every label to `distance: 0.5` above,
  // which is the right SEED - every route has changed - but on a Decision fan-out it puts two ~250px pills at the
  // midpoints of two connectors sharing a source, and they land on each other. Reported as "auto layout on Flows
  // still overlays the labels even when they can be cleanly positioned manually".
  //
  // Safe to call here, and only here, because this whole function runs inside `recordPositionsBatch` (see
  // js/toolbar.js runAutoLayout): that batch sets `_suppressPositionTracking`, so the per-change `change:labels`
  // listener bails, and the batch captures the label diffs itself as part of the SAME undo step. Calling the
  // resolver from a bare `render:done` instead would push its own command and clear the redo stack.
  // `preferTargetCentre`: the labels were just reset to the path midpoint two loops up, so the resolver must
  // not treat that midpoint as a placement worth preserving - it should start from the point on each path that
  // sits over the card the connector points at, and only search outward from there.
  resolveFlowLabelCollisions(cctx, { preferTargetCentre: true });

  // Frame by the ELEMENTS bbox via fitToCells — NOT paper.getContentBBox, which returns a degenerate zero box
  // when a link view (a loop back-edge) resolves late, slamming the zoom. Fit now AND on the next frame: the
  // immediate fit can read a not-yet-laid-out paper rect (→ a clamped-min zoom), the rAF fit corrects it once
  // the paper has its real size. The element positions are final, so the bbox is stable across both.
  const fit = () => { const bb = graph.getCellsBBox(elements); if (bb && cctx.fitToCells) cctx.fitToCells(bb); };
  fit();
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(fit);
  return true;
}

/**
 * Post-layout label placement for NON-flow diagrams - the Auto Layout second pass (1.22.0). The same resolver
 * applyFlowLayout uses, opened up via `scope: 'any'` (no df.Flow gate). Call AFTER snapLinksToPorts inside
 * recordPositionsBatch, for the same undo-batching reason documented above resolveFlowLabelCollisions' call in
 * applyFlowLayout: the batch captures the label diffs as part of the one layout undo step.
 *
 * Two modes, chosen per diagram type by what the label MEANS (measured, see the toolbar.js call sites):
 *  - datamodel (no opts): `preferTargetCentre` - a join label describes the card it arrives at, so it is
 *    hoisted over the target. snapLinksToPorts has just reset every label to its path midpoint - a seed, not
 *    a placement worth preserving.
 *  - architecture/org/process (`{ collisionOnly: true }`): a pipe/outcome label describes the CONNECTOR, so
 *    the midpoint stays authoritative and only genuine collisions move a label, minimally, along its own path.
 */
export function resolveConnectorLabels(opts = {}) {
  resolveFlowLabelCollisions(cctx, { preferTargetCentre: true, scope: 'any', ...opts });
}

// ── Sequence Auto Layout ─────────────────────────────────────────────
// Unifies port count across every lane (SequenceParticipant + SequenceActor
// with lifeline shown) and aligns them vertically so same-index ports share
// the same canvas Y — connectors between e.g. "port 3" on different lanes
// become perfectly parallel.
//
// Port formulas (see js/shapes.js):
//   Participant: Py(i) = 48 + r_i * (h - 96)         [topOffset=48, botOffset=48]
//   Actor:       Py(i) = 92 + r_i * (h - 92)         [topOffset=92, botOffset=0]
// With r_i = (i+1)/(n+1). To align across lanes we need common
//   Ls = pos.y + topOffset       (lifeline start canvas Y)
//   Sp = h - topOffset - botOffset  (lifeline span)
//   n  = lifelinePortCount
const SEQ_LANE_GEO = Object.assign(Object.create(null), {
  'sf.SequenceParticipant': { top: 48, bottom: 48 },
  'sf.SequenceActor':       { top: 92, bottom: 0  },
});

function _getSequenceLanes() {
  const { graph } = cctx;
  return graph.getElements().filter(el => {
    const t = el.get('type');
    if (t === 'sf.SequenceParticipant') return true;
    if (t === 'sf.SequenceActor' && el.get('showLifeline') === true) return true;
    return false;
  });
}

function _laneLabel(el) {
  const txt = el.attr('label/text') || el.attr('labelBottom/text') || '';
  return String(txt).trim() || '(unnamed lane)';
}

export function analyzeSequenceLayout() {
  const { graph } = cctx;
  const lanes = _getSequenceLanes();
  if (lanes.length < 2) {
    return { status: 'empty', lanes: [], mismatches: [] };
  }
  const info = lanes.map(el => {
    const t = el.get('type');
    const geo = SEQ_LANE_GEO[t];
    const pos = el.position();
    const size = el.size();
    const count = el.get('lifelinePortCount') || 5;
    const ratios = el.get('lifelinePortRatios');
    const hasCustomRatios = Array.isArray(ratios) && ratios.length === count;
    return {
      id: el.id,
      cell: el,
      type: t,
      label: _laneLabel(el),
      count,
      hasCustomRatios,
      top: geo.top,
      bottom: geo.bottom,
      ls: pos.y + geo.top,
      sp: size.height - geo.top - geo.bottom,
    };
  });

  const counts = info.map(l => l.count);
  const targetCount = Math.max(...counts);
  const sorted = [...info.map(l => l.ls)].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const targetLs = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const targetSp = Math.max(...info.map(l => l.sp));

  const mismatches = info
    .filter(l => l.count !== targetCount || l.hasCustomRatios)
    .map(l => ({ id: l.id, label: l.label, count: l.count, hasCustomRatios: l.hasCustomRatios }));

  const hasLinks = graph.getLinks().length > 0;
  const status = (mismatches.length > 0 && hasLinks) ? 'would-change' : 'ok';

  return {
    status,
    lanes: info,
    targetCount,
    targetLs: Math.round(targetLs),
    targetSp: Math.round(targetSp),
    mismatches,
  };
}

export function applySequenceAutoLayout(plan) {
  const { graph } = cctx;
  if (!plan || !plan.lanes || plan.lanes.length < 2) return;
  const { lanes, targetCount, targetLs, targetSp } = plan;

  // Per-lane Y delta (how far each lane's top-left moves down).
  const laneDy = new Map();
  for (const l of lanes) {
    laneDy.set(l.id, (targetLs - l.top) - l.cell.position().y);
  }

  // Spec-style diagrams (as documented in DIAGRAM_JSON_SPEC.md and produced
  // by LLMs) anchor messages to lanes via `topLeft` + fixed `dy`. The anchor
  // resolves to `pos.y + dy` in canvas coords, so shifting a lane would shift
  // every message attached to it. Compensate by subtracting the lane's move
  // from each topLeft anchor so message canvas Y stays put.
  const laneIds = new Set(lanes.map(l => l.id));
  for (const link of graph.getLinks()) {
    for (const endKey of ['source', 'target']) {
      const end = link.get(endKey);
      if (!end || !end.id || !laneIds.has(end.id)) continue;
      const anchor = end.anchor;
      if (!anchor || anchor.name !== 'topLeft') continue;
      const dy = laneDy.get(end.id) || 0;
      if (dy === 0) continue;
      const curDy = anchor.args?.dy || 0;
      link.prop([endKey, 'anchor', 'args', 'dy'], curDy - dy);
    }
  }

  // Move + resize lanes. Use `position()` (non-cascading) so embedded
  // activations keep their canvas Y — their role is to mark when a lane is
  // "active" at a specific message timing, which must stay put to match the
  // compensated message anchors above.
  for (const l of lanes) {
    const dy = laneDy.get(l.id) || 0;
    const curPos = l.cell.position();
    const newH = targetSp + l.top + l.bottom;
    if (dy !== 0) l.cell.position(curPos.x, curPos.y + dy);
    const curSize = l.cell.size();
    if (Math.abs(curSize.height - newH) > 0.5) {
      l.cell.resize(curSize.width, newH);
    }
    // The rebuild rewrites `ports` and drops custom spacing, which history does not record: run it as one snapshot
    // command, so the layout's undo restores the ports and ratios too, not only the count (review H2-1).
    undoableLifelineOp(l.cell, () => {
      if (l.type === 'sf.SequenceParticipant') joint.shapes.sf.rebuildSeqParticipantPorts(l.cell, targetCount);
      else joint.shapes.sf.rebuildSeqActorPorts(l.cell, targetCount);
    });
  }

  // ── X-spacing (v1.15.1) ─────────────────────────────────────────────
  // Auto Layout is an explicit "tidy" action, so even out the horizontal lifeline
  // spacing too. Keep the OUTERMOST two lanes fixed — preserves the diagram's overall
  // span and (importantly) any full-width alt/loop fragment frame, whose edges align
  // with the outer lanes — and redistribute the INTERIOR lanes at equal centre
  // intervals. Messages need NO dx compensation (unlike the dy case): a message's
  // `topLeft` anchor dx is relative to the lane's left edge, so the endpoint rides the
  // lifeline as the lane moves. position() is non-cascading, so embedded activations
  // stay put here and are re-centred (below) onto the lane's new lifeline. The one
  // exception is a self-message's vertices (a Mermaid import draws its loop with two):
  // they are absolute, so they move with their lane, or the loop's corners stayed at the
  // old X and drew two diagonals (review 2026-10-15, S7-2).
  const centerX = (cell) => cell.position().x + cell.size().width / 2;
  const ordered = [...lanes].sort((a, b) => centerX(a.cell) - centerX(b.cell));

  // Record each fragment's spanned lanes + its original padding BEFORE the move, so we
  // can re-wrap it afterwards. (Endpoints stay fixed, so a full-width fragment is a
  // no-op; only a fragment around interior-only lanes actually shifts.)
  const fragSpans = graph.getElements()
    .filter(el => el.get('type') === 'sf.SequenceFragment')
    .map(f => {
      const fb = f.getBBox();
      const inside = ordered.filter(l => { const c = centerX(l.cell); return c >= fb.x && c <= fb.x + fb.width; });
      const cs = inside.map(l => centerX(l.cell));
      return {
        frag: f,
        lanes: inside,
        leftPad: cs.length ? fb.x - Math.min(...cs) : 0,           // ≤ 0 (frame extends left of first lifeline)
        rightPad: cs.length ? (fb.x + fb.width) - Math.max(...cs) : 0, // ≥ 0
      };
    });

  if (ordered.length >= 3) {
    const firstC = centerX(ordered[0].cell);
    const lastC = centerX(ordered[ordered.length - 1].cell);
    const step = (lastC - firstC) / (ordered.length - 1);
    ordered.forEach((l, i) => {
      const dx = (firstC + i * step) - centerX(l.cell);
      if (Math.abs(dx) <= 0.5) return;
      const p = l.cell.position();
      l.cell.position(p.x + dx, p.y);
      for (const link of graph.getConnectedLinks(l.cell)) {
        if (link.source().id === l.id && link.target().id === l.id && link.vertices().length) link.translate(dx, 0);
      }
    });
  }

  // Re-wrap fragments around their (now-moved) spanned lanes, preserving original
  // padding + y/height. No-op when the spanned lanes didn't move.
  for (const { frag, lanes: spanned, leftPad, rightPad } of fragSpans) {
    if (!spanned.length) continue;
    const cs = spanned.map(l => centerX(l.cell));
    const left = Math.min(...cs) + leftPad;
    const newW = Math.max(60, (Math.max(...cs) + rightPad) - left);
    const fp = frag.position(), fs = frag.size();
    if (Math.abs(fp.x - left) > 0.5 || Math.abs(fs.width - newW) > 0.5) {
      frag.position(left, fp.y);
      frag.resize(newW, fs.height);
    }
  }

  // ── Activation re-centre (v1.15.1) ──────────────────────────────────
  // Pin every embedded SequenceActivation to its lane's lifeline X — fixes authoring
  // drift (e.g. a bar dropped a few px off-centre) and pulls activations along when
  // their lane shifted in X above. X-only, so the message-timing Y the dy compensation
  // preserved stays untouched.
  for (const l of lanes) {
    const lifeX = centerX(l.cell);
    for (const c of graph.getElements()) {
      if (c.get('parent') !== l.id || c.get('type') !== 'sf.SequenceActivation') continue;
      const cs = c.size(), cp = c.position();
      const targetX = lifeX - cs.width / 2;
      if (Math.abs(cp.x - targetX) > 0.5) c.position(targetX, cp.y);
    }
  }
}

// ── Match Container Height (v1.23.0) ─────────────────────────────────
// Process diagrams drawn as Container lanes: unify every lane's top + height and align the rows across them,
// taking the lane with the most cards as the reference for both. The planning is pure
// (layout-core.js planLaneNormalisation, unit-tested in dev/tests/lane-normalisation.test.js); this is the
// thin graph-mutating adapter.
//
// Batching: startBatch/endBatch, NOT recordPositionsBatch — this changes a PROP (`manualSize`) as well as
// positions and sizes, and recordPositionsBatch only snapshots geometry. Same choice, for the same reason, as
// applySequenceAutoLayout (toolbar.js wraps that in startBatch too).
//
// @param {string[]|null} [laneIds]  restrict to these lanes (a multi-selection). Omit for every lane in the
//        diagram — the single-container menu entry, where "uniform" can only sensibly mean the whole set.
// @returns {{status:'applied'|'empty', lanes:number, referenceId?:string, height?:number}}
export function matchContainerHeights(laneIds = null) {
  const { graph } = cctx;
  if (!graph) return { status: 'empty', lanes: 0 };

  // Top-level Containers only. A Container nested in a Zone (or in another Container) is content, not a lane —
  // normalising it would fight its own parent's geometry.
  const only = laneIds ? new Set(laneIds) : null;
  const lanes = graph.getElements().filter((el) => el.get('type') === 'sf.Container' && !el.get('parent')
    && (!only || only.has(el.id)));
  const laneInput = lanes.map((el) => {
    const p = el.position();
    return {
      id: el.id, x: p.x, y: p.y, height: el.size().height,
      cards: el.getEmbeddedCells().filter((c) => c.isElement?.())
        .map((c) => ({ id: c.id, y: c.position().y, height: c.size().height })),
    };
  });
  const links = graph.getLinks()
    .map((l) => ({ source: l.get('source')?.id, target: l.get('target')?.id }))
    .filter((l) => l.source && l.target);

  const plan = planLaneNormalisation(laneInput, links);
  if (!plan) return { status: 'empty', lanes: laneInput.filter((l) => l.cards.length).length };

  startBatch();
  try {
    for (const lp of plan.lanes) {
      const lane = graph.getCell(lp.id);
      if (!lane) continue;
      // Pin FIRST. fitParentToChildren early-returns on `manualSize`, so every move/resize below is safe from
      // the content-hug re-entering and shrink-wrapping the lane we are deliberately over-sizing. Without this
      // the uniform height survives exactly until the user drags any card.
      lane.set('manualSize', true);
      // position()/resize() on a parent do NOT cascade to embeds (only an interactive drag does), so each card
      // is moved explicitly to the absolute y the plan computed. translate(), not position(): a card that is
      // itself a frame (a Subprocess in a lane) must carry its own children, which position() left behind
      // (review H2-2, the audit P0-5 class). translate tags translateBy, which the embedding auto-fit skips.
      lane.position(lane.position().x, lp.y);
      lane.resize(lane.size().width, lp.height);
      for (const c of lp.cards) {
        const card = graph.getCell(c.id);
        if (card) card.translate(0, c.y - card.position().y);
      }
    }
  } finally { endBatch(); }

  return { status: 'applied', lanes: plan.lanes.length, referenceId: plan.referenceId, height: plan.height };
}
