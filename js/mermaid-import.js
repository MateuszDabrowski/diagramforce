// Mermaid Import — convert mermaid.js source into a diagramforce diagram.
//
// Supported diagram types (v1 — beta):
//   graph                        → Process  (BPMN shapes)
//   flowchart / flowchart-elk   → Process  (BPMN shapes)
//   stateDiagram / stateDiagram-v2 → Process (BPMN shapes)
//   erDiagram                    → Data Model (DataObject)
//   sequenceDiagram              → Sequence (participants, lifelines, messages)
//
// The parser is a hand-written, line-oriented, best-effort tokenizer — it
// does NOT use the real mermaid grammar and will not handle every edge case.
// It aims to cover the most common mermaid snippets produced by LLMs and docs.

import { createElementFromComponent } from './components.js?v=1.30.2';
import { ER_MARKER_D } from './er-markers.js?v=1.30.2';
import { showError, showImportNotes, showToast } from './feedback.js?v=1.30.2';
import { MAX_CELL_COUNT, SEQ_ROLE_ACCENT } from './persistence/diagram-schema.js?v=1.30.2';
// Gantt geometry is DERIVED from dates - the importer emits data and these place every pixel, the same
// functions the load migration uses. Nothing here computes a bar's x or width.
import { applyGanttGeometry, applyGanttMilestoneGeometry, backfillGanttOrders, layoutTimelineTasks, orderToY }
  from './gantt-layout.js?v=1.30.2';
import { axisEndDate, localISODate } from './gantt-scale.js?v=1.30.2';
import { noteError } from './diagnostics.js?v=1.30.2';
import { portExitBlocked, obstacleBoxes } from './canvas/router.js?v=1.30.2';

let modules = {};

export function init(_modules) {
  modules = _modules;
}

// ─── Public API ────────────────────────────────────────────────────────────

/**
 * Light validation — checks whether the text *looks* like mermaid.
 * Returns { ok: true, type } or { ok: false, error }.
 */
export function validateMermaid(text) {
  if (!text || !text.trim()) return { ok: false, error: 'Empty input.' };
  const { body } = parseFrontmatter(stripMermaidWrapper(text));
  const type = detectDiagramType(body);
  if (!type) return { ok: false, error: 'Could not detect a supported Mermaid diagram type.' };
  return { ok: true, type };
}

/** The diagram inside what people paste. A README, a wiki or an LLM answer wraps Mermaid in a ```mermaid fence, and
 *  a `%%{ init }%%` directive may span lines before the type keyword; detection gave up at the first line that was
 *  neither, so Load stayed disabled (review 2026-10-15, E8). Takes the first ```mermaid block anywhere (prose
 *  around it is dropped), else a bare fence that opens the text, then strips directives and whole-line `%%` comments
 *  (a comment after a statement goes in parseMermaid, which knows the type). Runs
 *  before parseFrontmatter, so a fence around `---` frontmatter works too. */
function stripMermaidWrapper(text) {
  const t = String(text);
  const open = /^[ \t]*(`{3,}|~{3,})[ \t]*mermaid\b[^\n]*\n/im.exec(t) || /^\s*(`{3,}|~{3,})[ \t]*\r?\n/.exec(t);
  let body = t;
  if (open) {
    const rest = t.slice(open.index + open[0].length);
    const close = new RegExp(`^[ \\t]*\\${open[1][0]}{${open[1].length},}[ \\t]*\\r?$`, 'm').exec(rest);
    body = close ? rest.slice(0, close.index) : rest;
  }
  return stripComments(body);
}

/**
 * Strip `---\n<yaml>\n---` frontmatter block. Returns the fm title (if any)
 * plus the remaining body.
 */
function parseFrontmatter(text) {
  const m = /^\s*---\s*\n([\s\S]*?)\n---\s*\n?/.exec(text);
  if (!m) return { title: null, body: text };
  const titleMatch = /^\s*title\s*:\s*(.+?)\s*$/m.exec(m[1]);
  let title = titleMatch ? titleMatch[1].trim() : null;
  if (title && ((title.startsWith('"') && title.endsWith('"')) || (title.startsWith("'") && title.endsWith("'")))) {
    title = title.slice(1, -1);
  }
  return { title, body: text.slice(m[0].length) };
}

/**
 * Parse + import mermaid text into a new tab.
 * Returns true on success, false on failure (with error toast shown).
 * `opts.target`: the flowchart's Import as type. `opts.name`: a dropped or picked file's name, the tab name when the
 * source sets no title.
 */
export function importMermaidText(text, opts = {}) {
  if (!text || !text.trim()) { showError('Mermaid import failed: empty input.'); return false; }
  const { title: fmTitle, body } = parseFrontmatter(stripMermaidWrapper(text));
  const type = detectDiagramType(body);
  if (!type) { showError('Mermaid import failed: unsupported diagram type.'); return false; }

  let parsed;
  try {
    parsed = parseMermaid(body, type, opts.target);
  } catch (err) {
    console.error('Mermaid parse error:', err);
    showError('Mermaid import failed: ' + err.message);
    return false;
  }
  // A Gantt is a SCHEDULE, not a node-and-edge graph: it carries `tasks`, never `elements`, and its geometry
  // comes from dates rather than from a layout. It skips the node guard below, which would otherwise reject every
  // gantt as empty, but NOT the cell cap or the frontmatter title: it used to return before both (E13).
  const isGantt = parsed?.diagramType === 'gantt';
  if (!isGantt && (!parsed || !parsed.elements || parsed.elements.length === 0)) {
    showError('Mermaid import failed: no nodes found.');
    return false;
  }
  // The same ceiling every other import enforces. Mermaid had none, so it could build a diagram that the share link,
  // the Drive reopen and a bundle restore then all refused to load (audit 2026-09-23). A gantt adds its timeline.
  const cellEstimate = isGantt ? parsed.tasks.length + parsed.links.length + 1
    : parsed.elements.length + (parsed.links || []).length + (parsed.groups || []).length;
  if (cellEstimate > MAX_CELL_COUNT) {
    showError(`Mermaid import failed: ${cellEstimate} shapes and connectors is more than a diagram can hold (${MAX_CELL_COUNT}). Split the source into smaller diagrams.`);
    return false;
  }
  if (isGantt) return buildGantt(parsed, modules, fmTitle, opts.name);

  // Frontmatter title takes precedence; fall back to inline title, then the file's name (`opts.name`), then default.
  const baseName = fmTitle || parsed.title || opts.name || defaultTabName(parsed.diagramType);
  const tabName = dedupeTabName(baseName);
  modules.tabs.newTab(tabName, parsed.diagramType);

  const isSequence = !!parsed.isSequence;

  // mermaid-id -> cell, hoisted out of the build block so the layout + Zone steps below can resolve each
  // subgraph's members (the parser records membership by MERMAID id, not by JointJS cell id).
  const byIdForGroups = new Map();

  // Build elements into the live graph of the freshly activated tab.
  modules.canvas.setLoadingJSON(true);
  try {
    const graph = modules.graph;
    graph.clear();

    // Create elements first (they reference each other by mermaid-id)
    const byId = byIdForGroups;
    let x = 0, y = 0;
    for (const el of parsed.elements) {
      // Sequence-parsed elements already carry absolute positions — honour them.
      const pos = el.position ? { x: el.position.x, y: el.position.y } : { x, y };
      const cell = createElementFromComponent(el.component, pos);
      if (!cell) continue;
      if (el.size) cell.resize(el.size.width, el.size.height);
      // Sequence actors default to showLifeline=false (standalone UML actor).
      // In an imported sequence diagram the actor is an active participant in
      // the message flow — force its lifeline on so the dashed line is
      // visible down the full imported height.
      if (cell.get('type') === 'sf.SequenceActor' && !cell.get('showLifeline')) {
        joint.shapes.sf.setActorLifelineVisible?.(cell, true);
        // setActor… resets size to DEFAULT; restore the imported height.
        if (el.size) cell.resize(el.size.width, el.size.height);
      }
      graph.addCell(cell);
      byId.set(el.id, cell);
      if (!el.position) {
        x += 220; // arbitrary stagger — autoLayout will fix
        if (x > 1200) { x = 0; y += 160; }
      }
    }

    // Links
    for (const lk of (parsed.links || [])) {
      const src = byId.get(lk.source);
      const tgt = byId.get(lk.target);
      if (!src || !tgt) continue;
      const link = isSequence
        ? buildSequenceLink(lk, src, tgt)
        : buildLink(lk, src, tgt, parsed.direction);
      if (link) graph.addCell(link);
      // A self-message's loop corners are absolute vertices. Embedded in its participant, a drag or nudge (both
      // translate()) carries them with the lifeline. Left out, the first drag left them behind as two diagonals
      // (S7-2 review); the app only embeds a link like this at the END of a drag (JointJS reparent).
      if (link && isSequence && src === tgt) src.embed(link);
    }

    // Migration hooks — keeps marker attrs consistent
    if (modules.canvas.migrateLinks) modules.canvas.migrateLinks();
    if (modules.canvas.migrateNodes) modules.canvas.migrateNodes();
  } finally {
    modules.canvas.setLoadingJSON(false);
  }

  // Sequence diagrams are positioned precisely during parsing, so skip the
  // hierarchical layout + port-snapping that would otherwise disturb the
  // carefully-aligned lifelines / messages.
  if (isSequence) {
    modules.history.clear();
    modules.tabs.finishImportedTab();
    requestAnimationFrame(() => {
      try { modules.canvas.fitContent(); } catch {}
    });
    importToast(`${parsed.elements.length} ${parsed.elements.length === 1 ? 'shape' : 'shapes'}`, parsed.warnings);
    return true;
  }

  // Auto-layout. `groupOf` bands the cross axis by subgraph so each group's Zone is a clean stripe; without it
  // a group whose members sit at different ranks would need a box spanning the whole diagram, and six such boxes
  // overlap (measured on the reported sample: 6 overlapping pairs out of 15).
  // An erDiagram lays out like the Data Model Auto Layout (1.25.9): top-down, one rank per depth, 128 px between
  // columns. hierarchicalLayout steps a fixed 260 px per column, exactly a data-model card's width, so neighbouring
  // objects touched edge to edge, and its left-to-right ranks met links snapped to top and bottom ports.
  const isDataModel = parsed.diagramType === 'datamodel';
  const direction = isDataModel ? 'vertical' : (parsed.direction || 'horizontal');
  const groupOf = new Map();
  for (const g of (parsed.groups || [])) {
    for (const mid of g.memberIds) { const c = byIdForGroups.get(mid); if (c) groupOf.set(c.id, g.key); }
  }
  try {
    if (isDataModel && !groupOf.size) {
      modules.canvas.autoLayout(direction, { align: 'barycenter', maxRankExtent: 0, crossGap: modules.canvas.DATAMODEL_COLUMN_GAP || 128 });
    } else {
      hierarchicalLayout(modules.graph, parsed, direction, groupOf.size ? groupOf : null);
    }
  } catch (err) {
    console.warn('hierarchicalLayout failed, falling back to canvas.autoLayout:', err);
    try { modules.canvas.autoLayout(direction); } catch (e) { noteError('import:auto-layout', e); }
  }
  // Zones LAST: one in the graph while hierarchicalLayout runs would be ranked as a node.
  if (parsed.groups?.length) {
    try {
      createSubgraphZones(modules.graph, parsed.groups, byIdForGroups, createElementFromComponent);
    } catch (err) { console.warn('subgraph zones failed:', err); }
  }
  // After layout, snap link endpoints to the nearest side ports so the
  // router draws clean orthogonal connections into the element borders
  // rather than passing through their centers.
  snapLinksToPorts(modules.graph, direction);
  // A data model then routes and places its labels as the Auto Layout button does: final routes first (the shared bus
  // and separation), then the relationship labels on them.
  if (isDataModel) {
    try { modules.canvas.rerouteAllLinks?.(); } catch (e) { noteError('import:reroute', e); }
    try { modules.canvas.resolveConnectorLabels?.(); } catch (e) { noteError('import:labels', e); }
  }
  // The layout, Zones, port snap and label pass above run after the load guard, so history recorded them on a tab
  // that is brand new: the first Undo moved every node back to the 220 px stagger grid and out of its Zone (review
  // 2026-10-15, E7). The import is one load, so it leaves nothing to undo. clear() also drops the 80 ms position
  // merge still pending; setSuppressed alone would let that commit after the flag came back.
  modules.history.clear();
  modules.tabs.finishImportedTab();
  requestAnimationFrame(() => {
    try { modules.canvas.fitContent(); } catch {}
  });
  importToast(`${parsed.elements.length} ${parsed.elements.length === 1 ? 'shape' : 'shapes'}`, parsed.warnings);
  return true;
}

/** The import's closing toast. A parser's warnings are what it could not draw faithfully, so they turn it into a
 *  warning through `showImportNotes`, the helper the Flow import (`loadFlowSource`) uses too: up to five notes, one
 *  per line, and the full list in the console. Every Mermaid type reports through here. It showed the first note and "(+N more)" until review S7-4
 *  (2026-10-15), and the rest were shown and logged nowhere. */
function importToast(what, warnings) {
  const n = warnings?.length || 0;
  if (!n) { showToast(`Imported ${what} from Mermaid`, 'success'); return; }
  showImportNotes(`Imported ${what} from Mermaid`, warnings, 'Mermaid');
}

/**
 * For every link in the graph, pick the best source/target port based on the
 * relative positions of the two endpoint elements after auto-layout.
 * Uses the `port-top`/`port-right`/`port-bottom`/`port-left` ports that every
 * sf.* shape exposes.
 */
export function snapLinksToPorts(graph, direction) {
  const links = graph.getLinks();
  const boxes = obstacleBoxes(graph);   // nothing moves in this loop, so one bbox read serves every link (E14)
  for (const link of links) {
    const src = link.getSourceElement?.();
    const tgt = link.getTargetElement?.();
    if (!src || !tgt) continue;
    if (src === tgt) continue;   // leave self-loops + their routing untouched
    // Stage B: auto-layout RE-ARRANGED the nodes, so any manual vertices from the OLD positions are now stale -
    // they route the link down-and-around through empty space (the reported architecture tangle). Clear them so
    // the link re-routes fresh on the new layout. Captured by recordPositionsBatch, so it undoes with the layout.
    if ((link.get('vertices') || []).length) link.set('vertices', []);
    // Stage C M8: for the same reason the label's stored position.distance/offset (hand-placed on the OLD
    // route) is now meaningless - it commonly lands ON a node after re-layout. Re-centre every label on the
    // fresh connector (distance 0.5, offset 0). Also captured by recordPositionsBatch → one undo step.
    const labels = link.labels?.() || [];
    if (labels.length) {
      link.labels(labels.map((l) => ({ ...l, position: { distance: 0.5, offset: 0 } })));
    }
    const { srcPort, tgtPort, srcIsFieldPort, tgtIsFieldPort } = pickFacingPorts(link, src, tgt, direction, boxes);
    if (!srcIsFieldPort && src.getPort?.(srcPort)) link.source({ id: src.id, port: srcPort });
    if (!tgtIsFieldPort && tgt.getPort?.(tgtPort)) link.target({ id: tgt.id, port: tgtPort });
  }
}

/**
 * The port-facing heuristic, factored out so both post-layout snapping
 * (snapLinksToPorts) and the standalone Re-face Connectors action share ONE
 * source of truth. Given a link and its two endpoint elements, returns which
 * side port each end should attach to so the connector exits toward the other
 * box: left<->right when the boxes sit side by side, top<->bottom when stacked.
 * `direction` biases the choice to the layout's flow axis ('vertical' /
 * 'horizontal'); pass null/undefined for pure geometry (longer-axis wins).
 * Also reports whether either end sits on a DataObject field port, which the
 * caller must leave alone (ER cardinality lives on those).
 */
export function pickFacingPorts(link, src, tgt, direction, boxes = null) {
  const sb = src.getBBox();
  const tb = tgt.getBBox();
  const dx = (tb.x + tb.width / 2) - (sb.x + sb.width / 2);
  const dy = (tb.y + tb.height / 2) - (sb.y + sb.height / 2);
  const srcIsDO = src.get('type') === 'sf.DataObject';
  const tgtIsDO = tgt.get('type') === 'sf.DataObject';
  // DataObjects carry explicit field-level ports (`field-left-*` /
  // `field-right-*`) attached to PK/FK rows. Those connections are
  // semantically meaningful — losing them would collapse an ER diagram
  // back to object-level arrows. Preserve any field port the user has
  // already wired up; only snap ends still at the generic object-level ports.
  const srcPortId = link.get('source')?.port || '';
  const tgtPortId = link.get('target')?.port || '';
  const srcIsFieldPort = typeof srcPortId === 'string' && srcPortId.startsWith('field-');
  const tgtIsFieldPort = typeof tgtPortId === 'string' && tgtPortId.startsWith('field-');
  let srcPort, tgtPort;
  // DataObject only has top/bottom static ports at the object level —
  // never pick left/right.
  if (srcIsDO || tgtIsDO) {
    if (dy >= 0) { srcPort = 'port-bottom'; tgtPort = 'port-top'; }
    else         { srcPort = 'port-top';    tgtPort = 'port-bottom'; }
  } else {
    // Geometry-primary: attach to the side actually FACING the other box - the
    // larger delta wins (side by side → left/right; stacked → top/bottom). The
    // layout `direction` only breaks an exact tie toward the flow axis; it no
    // longer FORCES that axis. The old `direction === 'vertical' → |dy| > 1`
    // rule re-ported every clearly-sideways cross-zone edge to top/bottom, so a
    // horizontal-flow architecture came out of a vertical auto-layout with all
    // ports on the wrong side - the hooked "auto-layout tangle". Longer-axis
    // facing fixes that while staying identical for a clean single-axis flow
    // (a vertical stack still has |dy| ≫ |dx| → top/bottom).
    // One exit side (owner call 2026-10-31): two shapes in no frame that lie wholly apart ALONG the flow axis take
    // the flow-axis ports, so a hub's links to the next level all leave its bottom on one bus instead of its left,
    // bottom and right sides by geometry. Shapes inside a zone keep geometry: a card mid-stack forced to its bottom
    // exits through the cards below it (route corpus: 27 hooks and 1,564 px over cards when the rule took them too).
    const ax = Math.abs(dx), ay = Math.abs(dy);
    const free = !src.get('parent') && !tgt.get('parent');
    const apartY = tb.y >= sb.y + sb.height || sb.y >= tb.y + tb.height;
    const apartX = tb.x >= sb.x + sb.width || sb.x >= tb.x + tb.width;
    let useVertical;
    if (free && direction === 'vertical' && apartY) useVertical = true;
    else if (free && direction === 'horizontal' && apartX) useVertical = false;
    else if (ay > ax) useVertical = true;
    else if (ax > ay) useVertical = false;
    else useVertical = direction !== 'horizontal';   // exact tie → prefer the flow axis
    if (useVertical) {
      if (dy >= 0) { srcPort = 'port-bottom'; tgtPort = 'port-top'; }
      else         { srcPort = 'port-top';    tgtPort = 'port-bottom'; }
    } else {
      if (dx >= 0) { srcPort = 'port-right'; tgtPort = 'port-left'; }
      else         { srcPort = 'port-left';  tgtPort = 'port-right'; }
    }
    // Leave a side whose exit a THIRD card blocks (2026-10-12). Facing was read from the two boxes alone, so after
    // Auto Layout stacked Agentforce 18 px under Marketing Cloud Next, Data Cloud -> Agentforce took Agentforce's top
    // port, and the router, its first turn inside that card, drew the link straight through it - on the canvas it
    // read as "Marketing Cloud Next -> Agentforce". A blocked end moves to its open side facing the other end; an end
    // with no open side keeps the facing port.
    const graph = src.graph;
    if (graph) {
      srcPort = openSide(graph, src, srcPort, tgt, dx, dy, boxes);
      tgtPort = openSide(graph, tgt, tgtPort, src, -dx, -dy, boxes);
    }
  }
  return { srcPort, tgtPort, srcIsFieldPort, tgtIsFieldPort };
}

/** `port` when its exit is open, else this cell's open perpendicular side nearer the other end (dx, dy point from
 *  this cell to it), else `port` unchanged. */
function openSide(graph, cell, port, other, dx, dy, boxes = null) {
  const side = port.replace('port-', '');
  if (!portExitBlocked(graph, cell, side, [other], boxes)) return port;
  const order = (side === 'top' || side === 'bottom')
    ? (dx >= 0 ? ['right', 'left'] : ['left', 'right'])
    : (dy >= 0 ? ['bottom', 'top'] : ['top', 'bottom']);
  const open = order.find((s) => cell.getPort?.(`port-${s}`) && !portExitBlocked(graph, cell, s, [other], boxes));
  return open ? `port-${open}` : port;
}

/**
 * Standalone "Re-face Connectors" tidy: re-attach every link to the side port
 * pointing at its other end (pure geometry — no layout direction). Unlike
 * snapLinksToPorts, this is NOT a post-auto-layout step, so it is deliberately
 * conservative:
 *   - links carrying MANUAL VERTICES are skipped entirely — a user-routed
 *     connector is sacred, and re-facing its ends would fight its waypoints;
 *   - vertices are never cleared and labels are never re-centred;
 *   - self-loops, danglers, and DataObject field ports are left untouched.
 * Returns the count of links whose ports actually changed. The caller wraps
 * the call in a history batch (one undo step) and reroutes afterwards.
 */
export function refaceConnectors(graph) {
  let changed = 0;
  const boxes = obstacleBoxes(graph);
  for (const link of graph.getLinks()) {
    const src = link.getSourceElement?.();
    const tgt = link.getTargetElement?.();
    if (!src || !tgt || src === tgt) continue;          // danglers + self-loops
    if ((link.get('vertices') || []).length) continue;  // user route is sacred
    const { srcPort, tgtPort, srcIsFieldPort, tgtIsFieldPort } = pickFacingPorts(link, src, tgt, null, boxes);
    const curS = link.get('source')?.port;
    const curT = link.get('target')?.port;
    let touched = false;
    if (!srcIsFieldPort && srcPort !== curS && src.getPort?.(srcPort)) { link.source({ id: src.id, port: srcPort }); touched = true; }
    if (!tgtIsFieldPort && tgtPort !== curT && tgt.getPort?.(tgtPort)) { link.target({ id: tgt.id, port: tgtPort }); touched = true; }
    if (touched) changed++;
  }
  return changed;
}

/**
 * Deduplicate a tab name against existing tabs by appending " 2", " 3", etc.
 */
function dedupeTabName(baseName) {
  const existing = new Set((modules.tabs.getAllTabs() || []).map(t => t.name));
  if (!existing.has(baseName)) return baseName;
  for (let n = 2; n < 1000; n++) {
    const candidate = `${baseName} ${n}`;
    if (!existing.has(candidate)) return candidate;
  }
  return baseName;
}

/**
 * Custom hierarchical layout that handles cycles cleanly.
 *
 * 1. DFS-classify edges into tree/forward/back edges (gray/black coloring).
 * 2. Longest-path layering on the DAG induced by non-back edges.
 * 3. Barycentric ordering within each layer to reduce crossings.
 * 4. Place nodes on a grid; back-edges are still routed by sfManhattan.
 */
/** `groupOf` (cell id -> subgraph key) bands the CROSS axis so every member of a subgraph shares a lane and the
 *  Zone drawn around it is a clean stripe. Nodes keep their LAYER - that is the flow reading and is not ours to
 *  move - so a group whose members sit at different ranks becomes a WIDE band, which is exactly what mermaid
 *  renders. Groups may overlap freely along the flow axis; what must never overlap is the cross axis. */
function hierarchicalLayout(graph, _parsed, direction, groupOf = null) {
  const elements = graph.getElements();
  if (elements.length === 0) return;
  const H_GAP = 80;   // space between layers
  const V_GAP = 60;   // space between siblings
  const cellW = 180, cellH = 90;

  const ids = elements.map(e => e.id);
  const idSet = new Set(ids);
  const adjOut = new Map(ids.map(id => [id, []]));
  const adjIn  = new Map(ids.map(id => [id, []]));
  for (const link of graph.getLinks()) {
    const s = link.get('source')?.id;
    const t = link.get('target')?.id;
    if (!s || !t || !idSet.has(s) || !idSet.has(t) || s === t) continue;
    adjOut.get(s).push(t);
    adjIn.get(t).push(s);
  }

  // DFS classification — detect back-edges so they are ignored during layering
  const color = new Map(); // id → 0 white, 1 gray, 2 black
  ids.forEach(id => color.set(id, 0));
  const backEdges = new Set(); // "src|tgt"
  const dfs = (u) => {
    const stack = [{ id: u, i: 0 }];
    color.set(u, 1);
    while (stack.length) {
      const top = stack[stack.length - 1];
      const outs = adjOut.get(top.id);
      if (top.i < outs.length) {
        const v = outs[top.i++];
        const c = color.get(v);
        if (c === 0) { color.set(v, 1); stack.push({ id: v, i: 0 }); }
        else if (c === 1) { backEdges.add(`${top.id}|${v}`); }
      } else {
        color.set(top.id, 2);
        stack.pop();
      }
    }
  };
  for (const id of ids) if (color.get(id) === 0) dfs(id);

  // Build DAG (non-back edges) for layering
  const dagOut = new Map(ids.map(id => [id, []]));
  const dagIn  = new Map(ids.map(id => [id, []]));
  for (const s of ids) {
    for (const t of adjOut.get(s)) {
      if (backEdges.has(`${s}|${t}`)) continue;
      dagOut.get(s).push(t);
      dagIn.get(t).push(s);
    }
  }

  // Longest-path layering (Kahn-style topo with level = max(parent)+1)
  const level = new Map();
  const indeg = new Map(ids.map(id => [id, dagIn.get(id).length]));
  const queue = [];
  for (const id of ids) if (indeg.get(id) === 0) { level.set(id, 0); queue.push(id); }
  while (queue.length) {
    const u = queue.shift();
    const lu = level.get(u);
    for (const v of dagOut.get(u)) {
      const lv = Math.max(level.get(v) ?? 0, lu + 1);
      level.set(v, lv);
      indeg.set(v, indeg.get(v) - 1);
      if (indeg.get(v) === 0) queue.push(v);
    }
  }
  // Any remaining nodes (shouldn't happen post-DAG) → level 0
  for (const id of ids) if (!level.has(id)) level.set(id, 0);

  // Group by layer
  const layers = [];
  for (const id of ids) {
    const l = level.get(id);
    if (!layers[l]) layers[l] = [];
    layers[l].push(id);
  }

  // Barycentric ordering: a few sweeps top-down then bottom-up
  const orderIndex = new Map();
  layers.forEach(layer => layer.forEach((id, i) => orderIndex.set(id, i)));
  const bary = (id, adjMap) => {
    const ns = adjMap.get(id).filter(n => idSet.has(n));
    if (ns.length === 0) return orderIndex.get(id);
    let sum = 0;
    for (const n of ns) sum += orderIndex.get(n) ?? 0;
    return sum / ns.length;
  };
  for (let sweep = 0; sweep < 4; sweep++) {
    // Top-down using parents (dagIn)
    for (let i = 1; i < layers.length; i++) {
      layers[i].sort((a, b) => bary(a, dagIn) - bary(b, dagIn));
      layers[i].forEach((id, idx) => orderIndex.set(id, idx));
    }
    // Bottom-up using children (dagOut)
    for (let i = layers.length - 2; i >= 0; i--) {
      layers[i].sort((a, b) => bary(a, dagOut) - bary(b, dagOut));
      layers[i].forEach((id, idx) => orderIndex.set(id, idx));
    }
  }

  // Position
  const vertical = direction === 'vertical';
  const maxWidth = Math.max(...layers.map(l => l.length));
  const byModelId = new Map(elements.map(e => [e.id, e]));

  // ── Banded placement when subgraphs are present ────────────────────────────
  // Each group owns a contiguous slice of the cross axis. Band ORDER follows the earliest layer any of its
  // members reaches, so the bands read in flow order rather than in declaration order.
  const bandOf = new Map();     // cell id -> band key ('' = ungrouped)
  for (const id of ids) bandOf.set(id, (groupOf && groupOf.get(id)) || '');
  const usingBands = groupOf && new Set(bandOf.values()).size > 1;

  if (usingBands) {
    const firstLayer = new Map();
    for (const id of ids) {
      const b = bandOf.get(id), l = level.get(id);
      if (!firstLayer.has(b) || l < firstLayer.get(b)) firstLayer.set(b, l);
    }
    const bands = [...firstLayer.keys()].sort((a, b) => (firstLayer.get(a) - firstLayer.get(b))
      || String(a).localeCompare(String(b)));
    // A band is as thick as the MOST members it ever has in a single layer.
    const thickness = new Map(bands.map((b) => [b, 1]));
    layers.forEach((layer) => {
      const perBand = new Map();
      layer.forEach((id) => perBand.set(bandOf.get(id), (perBand.get(bandOf.get(id)) || 0) + 1));
      for (const [b, n] of perBand) if (n > (thickness.get(b) || 1)) thickness.set(b, n);
    });
    const step = cellH + V_GAP;
    const bandTop = new Map();
    let acc = 0;
    // BAND_GAP leaves room between two Zones so their borders never touch or read as one box.
    const BAND_GAP = 70;
    for (const b of bands) { bandTop.set(b, acc); acc += thickness.get(b) * step + BAND_GAP; }

    layers.forEach((layer, layerIdx) => {
      const seen = new Map();
      layer.forEach((id) => {
        const cell = byModelId.get(id);
        if (!cell) return;
        const b = bandOf.get(id);
        const lane = seen.get(b) || 0;
        seen.set(b, lane + 1);
        const along = layerIdx * (cellW + H_GAP);
        const across = bandTop.get(b) + lane * step;
        if (vertical) cell.position(across, along); else cell.position(along, across);
      });
    });
    return;
  }

  // A node's extent across the flow (the lane it needs) and along it (the layer it needs). The lanes and layers
  // grow to fit wider nodes (1.30.1): a hexagon Decision is sized to its question, and two 170 px hexagons in
  // 160 px lanes overlapped by 10 px. Nodes within the nominal cell keep exactly the positions they had.
  const extent = (cell) => {
    const bb = cell.getBBox();
    return { across: vertical ? (bb.width || cellW) : (bb.height || cellH), along: vertical ? (bb.height || cellH) : (bb.width || cellW) };
  };
  const alongAt = [];
  let alongAcc = 0;
  layers.forEach((layer, layerIdx) => {
    alongAt[layerIdx] = alongAcc;
    const deepest = Math.max(vertical ? cellH : cellW, ...layer.map((id) => byModelId.get(id)).filter(Boolean).map((c) => extent(c).along));
    alongAcc += deepest + H_GAP;
  });

  layers.forEach((layer, layerIdx) => {
    const count = layer.length;
    // Center each layer around 0
    const laneSpan = maxWidth * (cellW + V_GAP);
    let laneStep = count > 0 ? laneSpan / (count + 1) : laneSpan / 2;
    const widest = Math.max(0, ...layer.map((id) => byModelId.get(id)).filter(Boolean).map((c) => extent(c).across));
    if (count > 1 && laneStep < widest + 40) laneStep = widest + 40;
    layer.forEach((id, i) => {
      const cell = byModelId.get(id);
      if (!cell) return;
      const bb = cell.getBBox();
      const w = bb.width || cellW;
      const h = bb.height || cellH;
      const offset = laneStep * (i - (count - 1) / 2);
      let x, y;
      if (vertical) {
        x = offset - w / 2;
        y = alongAt[layerIdx];
      } else {
        x = alongAt[layerIdx];
        y = offset - h / 2;
      }
      cell.position(x, y);
    });
  });
}

/** Draw an sf.Zone around each subgraph AFTER layout and embed its members. Layout-first is deliberate: a Zone
 *  in the graph while hierarchicalLayout runs would be ranked as a node. Zones sit at z 0 (behind everything),
 *  so an enclosing stripe never hides the cards it contains. */
function createSubgraphZones(graph, groups, byId, createElementFromComponent) {
  const PAD_X = 26, PAD_TOP = 38, PAD_BOTTOM = 22;
  for (const g of groups) {
    const members = g.memberIds.map((mid) => byId.get(mid)).filter(Boolean);
    if (!members.length) continue;
    const bs = members.map((m) => m.getBBox());
    const x1 = Math.min(...bs.map((b) => b.x)) - PAD_X;
    const y1 = Math.min(...bs.map((b) => b.y)) - PAD_TOP;
    const x2 = Math.max(...bs.map((b) => b.x + b.width)) + PAD_X;
    const y2 = Math.max(...bs.map((b) => b.y + b.height)) + PAD_BOTTOM;
    const zone = createElementFromComponent({ type: 'sf.Zone', label: g.title }, { x: x1, y: y1 });
    if (!zone) continue;
    zone.resize(x2 - x1, y2 - y1);
    graph.addCell(zone);
    // Embed AFTER adding both, so the parent's `embeds` array and each child's `parent` stay consistent.
    for (const m of members) zone.embed(m);
  }
}


/** Build a Gantt from the parsed schedule. Emits DATA - a timeline plus dated, ordered, grouped bars - and lets
 *  `applyGanttGeometry` compute every pixel, exactly as an LLM-authored Gantt JSON is handled on load. That is
 *  what makes this tractable: when gantt support was dropped in beta a bar carried a manual x/width, so an
 *  importer had to do axis maths it had no business doing. */
function buildGantt(parsed, modules, fmTitle = null, fileName = null) {
  const graph = modules.graph;
  // Frontmatter first, then the inline `title`, then the file's name (D8), as for every other type.
  const title = fmTitle || parsed.title || fileName;
  const name = dedupeTabName(title || 'Imported Plan');
  modules.tabs.newTab(name, 'gantt');
  // Row index for a MILESTONE. Milestones are NOT part of ganttRowLayout, so their row is the caller's job, and
  // a source index is the wrong number to use: ganttRowLayout interleaves a header row per group, so a bar's
  // visual row is its index PLUS the groups above it. Using the raw index put the milestone on top of a bar.
  // They go after every bar instead - unambiguous, never collides, and reads as "events at the end of the plan".
  // Declared out here because the geometry pass that reads it runs after the try/finally below.
  const msRow = new Map();
  const barRows = (parsed.timeline.groups?.length || 0)
    + parsed.tasks.filter((t) => !(t.milestone || t.startDate === t.endDate)).length;
  modules.canvas.setLoadingJSON(true);
  let tl;
  try {
    graph.clear();
    tl = createElementFromComponent({
      type: 'sf.GanttTimeline', label: title || 'Timeline',
      viewMode: parsed.timeline.viewMode, numPeriods: parsed.timeline.numPeriods,
    }, { x: 0, y: 0 });
    if (!tl) throw new Error('could not create the timeline');
    // The End Date is the last day the axis draws, so it moves with the Start: the factory dated it from today, and
    // the inspector showed that date for a plan in another year (review S6-6).
    const startDate = parsed.timeline.startDate;
    tl.set({ startDate, endDate: axisEndDate({ startDate, viewMode: tl.get('viewMode'), weekStartDay: tl.get('weekStartDay'), numPeriods: tl.get('numPeriods') }) || '' });
    tl.set('groups', parsed.timeline.groups);
    graph.addCell(tl);

    const byId = new Map();
    parsed.tasks.forEach((t, i) => {
      // A zero-length task is a MILESTONE in mermaid whether or not it is tagged one - that is what `0d` means.
      const isMilestone = t.milestone || t.startDate === t.endDate;
      const cell = isMilestone
        ? new joint.shapes.sf.GanttMilestone({ milestoneDate: t.startDate, attrs: { label: { text: t.label } } })
        : new joint.shapes.sf.GanttTask({
          order: i, groupId: t.groupId, taskLabel: t.label,
          startDate: t.startDate, endDate: t.endDate,
          // `done` is complete, `active` is in flight - the only two mermaid states with a progress meaning.
          progress: t.tags.includes('done') ? 100 : t.tags.includes('active') ? 50 : 0,
          attrs: { label: { text: t.label } },
        });
      graph.addCell(cell);
      tl.embed(cell);
      if (isMilestone) msRow.set(cell.id, barRows + msRow.size);
      byId.set(t.id, cell);
    });

    // `after` is finish-to-start by definition, which is exactly what the Gantt dependency model stores.
    for (const lk of parsed.links) {
      const src = byId.get(lk.source), tgt = byId.get(lk.target);
      if (!src || !tgt || src.get('type') !== 'sf.GanttTask' || tgt.get('type') !== 'sf.GanttTask') continue;
      const link = new joint.shapes.standard.Link({
        source: { id: src.id, port: 'port-right' }, target: { id: tgt.id, port: 'port-left' },
      });
      link.prop('linkKind', 'ganttDep');
      link.prop('depType', lk.depType || 'FS');
      graph.addCell(link);
    }
  } finally {
    modules.canvas.setLoadingJSON(false);
  }

  // Geometry LAST, once every bar and group is in place - the same order the load migration uses.
  //
  // Measured, because the obvious reading of this block is wrong: the BARS do not need it. A GanttTask view
  // re-derives its own geometry on `change:startDate`/`endDate`, so setting dates at construction is enough -
  // removing either applyGanttGeometry or layoutTimelineTasks here changes nothing. What IS load-bearing is the
  // MILESTONE branch (a milestone is not part of ganttRowLayout, so nothing else gives it a row) and
  // backfillGanttOrders. The task calls stay because they are idempotent and keep this correct if that view
  // behaviour ever changes - but they are a belt, not the braces.
  try {
    if (backfillGanttOrders(tl)) layoutTimelineTasks(tl);
    for (const el of graph.getElements()) {
      if (el.get('type') === 'sf.GanttTask' && el.get('startDate')) applyGanttGeometry(el, tl);
      if (el.get('type') === 'sf.GanttMilestone') {
        // applyGanttMilestoneGeometry sets X from the date and KEEPS the existing Y - a milestone is not part of
        // ganttRowLayout, so its row is the caller's job. Without this every milestone sat at y=0, i.e. inside
        // the timeline HEADER, which reads as a stray diamond in the axis rather than an event on the plan.
        const row = msRow.get(el.id);
        if (row != null) el.position(el.position().x, orderToY(tl, row) - 4, { gantt: true });
        applyGanttMilestoneGeometry(el, tl);
      }
    }
    layoutTimelineTasks(tl);
  } catch (err) { console.warn('gantt geometry failed:', err); }
  modules.history.clear();   // the milestone rows above are part of the load, not an edit to undo (E7)
  modules.tabs.finishImportedTab();   // snapshot, stamp, session and Drive save, as importDiagramAsTab does

  requestAnimationFrame(() => { try { modules.canvas.fitContent(); } catch {} });
  const n = parsed.tasks.length;
  importToast(`${n} task${n === 1 ? '' : 's'}`, parsed.warnings);
  return true;
}

function defaultTabName(type) {
  const names = {
    process: 'Imported Process',
    architecture: 'Imported Architecture',
    datamodel: 'Imported Data Model',
    sequence: 'Imported Sequence',
  };
  return names[type] || 'Imported Diagram';
}

// ─── Detection ─────────────────────────────────────────────────────────────

export function detectDiagramType(text) {
  const lines = text.split('\n');
  for (let raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('%%')) continue;
    // Skip directive blocks like %%{init: ...}%%
    if (/^flowchart(-elk)?\b/i.test(line)) return 'flowchart';
    if (/^graph\b/i.test(line))            return 'graph';
    if (/^stateDiagram(-v2)?\b/i.test(line)) return 'state';
    if (/^erDiagram\b/i.test(line))        return 'er';
    if (/^sequenceDiagram\b/i.test(line))  return 'sequence';
    // gantt was dropped in beta because a Gantt was POSITIONAL then - importing one meant computing bar geometry
    // against an axis. The 1.2x Gantt rework flipped that ("the schedule is authored as data; the app computes
    // every pixel"), so the importer now emits dates and lets applyGanttGeometry place them. Re-added 1.21.7.
    if (/^gantt\b/i.test(line))            return 'gantt';
    // First non-empty line with none of the above → unsupported
    return null;
  }
  return null;
}


// ─── Gantt ─────────────────────────────────────────────────────────────────
// Mermaid's gantt grammar, mapped onto the data-first Gantt model. NOTHING here computes a pixel: the builder
// emits a timeline + dated bars and `applyGanttGeometry` places them, which is the whole reason this is
// tractable now and was not when gantt support was dropped in beta.
//
//   gantt
//     title Project
//     dateFormat YYYY-MM-DD
//     section Discovery
//     Research      :a1, 2026-06-01, 10d
//     Interviews    :after a1, 5d
//     Sign-off      :milestone, m1, 2026-06-20, 0d
//
// Task grammar after the colon: `[tags,] [id,] [start,] <end|duration>` where a tag is done/active/crit/
// milestone, start is a date or `after <id>[ <id>...]`, and an omitted start means "when the previous task ends"
// (mermaid's rule). Resolution is therefore ITERATIVE - `after` can point forward - with a pass cap so a cycle
// or a dangling reference degrades to the chart start plus a warning instead of hanging.
const GANTT_TAGS = new Set(['done', 'active', 'crit', 'milestone', 'vert']);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
/** A real calendar day, not just the YYYY-MM-DD shape. */
function isCalendarDate(iso) {
  if (!ISO_DATE.test(iso)) return false;
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}
const DURATION = /^(\d+(?:\.\d+)?)\s*(ms|[dwhms])$/i;

const gDate = (iso) => new Date(`${iso}T00:00:00`);
const gAdd = (iso, days) => { const d = gDate(iso); d.setDate(d.getDate() + days); return localISODate(d); };
const gDiff = (a, b) => Math.round((gDate(b) - gDate(a)) / 86400000);

/** A duration token in DAYS. Diagramforce's axis is day-granular, so sub-day units collapse to one day. */
function durationDays(tok) {
  const m = String(tok).trim().match(DURATION);
  if (!m) return null;
  const n = parseFloat(m[1]), unit = m[2].toLowerCase();
  // NOT clamped to a minimum here: `0d` is how mermaid writes a MILESTONE, and clamping it to one day turned
  // every milestone into a one-day bar. The caller applies the floor, because only it knows whether a
  // zero-length task is legitimate.
  if (unit === 'd') return Math.round(n);
  if (unit === 'w') return Math.round(n * 7);
  return 0;   // h / m / s / ms — sub-day on a day-granular axis
}

export function parseGantt(text) {
  const lines = text.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('%%'));
  let title = '';
  const warnings = [];
  const groups = [];            // { id, label, order }
  const tasks = [];             // { id, label, tags, startSpec, afterIds, durDays, endDate, groupId, order }
  const badDates = [];          // "Task (2026-13-45)" - date-shaped tokens that are not calendar days
  let openGroup = null;
  const unsupported = new Set();
  const inAccDescr = accDescrBlock();

  for (const line of lines) {
    if (/^gantt\b/i.test(line)) continue;
    // Accessibility text holds a colon, so it read as a task named accTitle with no start.
    if (inAccDescr(line) || /^(accTitle|accDescr)\s*:/i.test(line)) continue;
    let m;
    if ((m = line.match(/^title\s+(.+)$/i))) { title = m[1].trim(); continue; }
    if ((m = line.match(/^section\s+(.+)$/i))) {
      const label = m[1].trim();
      openGroup = { id: `g${groups.length + 1}`, label, order: groups.length };
      groups.push(openGroup);
      continue;
    }
    if (/^(dateFormat|axisFormat|excludes|includes|tickInterval|todayMarker|weekday|inclusiveEndDates)\b/i.test(line)) {
      const kw = line.split(/\s+/)[0];
      // dateFormat is the one we genuinely act on, and only to confirm it is ISO - anything else is a parse risk
      // we do not take, because a mis-read date silently produces a plausible WRONG schedule.
      if (/^dateFormat$/i.test(kw)) {
        const fmt = line.replace(/^dateFormat\s+/i, '').trim();
        if (fmt && !/^YYYY-MM-DD$/i.test(fmt)) unsupported.add(`dateFormat ${fmt} (only YYYY-MM-DD is read)`);
      } else unsupported.add(kw);
      continue;
    }
    const ci = line.indexOf(':');
    if (ci < 0) continue;
    const label = line.slice(0, ci).trim();
    const parts = line.slice(ci + 1).split(',').map((x) => x.trim()).filter(Boolean);
    if (!label || !parts.length) continue;

    const tags = [];
    while (parts.length && GANTT_TAGS.has(parts[0].toLowerCase())) tags.push(parts.shift().toLowerCase());
    // An id is present only when the next token is neither a date, an `after` clause, nor a duration.
    let id = null;
    if (parts.length > 1 && !ISO_DATE.test(parts[0]) && !/^after\s/i.test(parts[0]) && !DURATION.test(parts[0])) {
      id = parts.shift();
    }
    let startSpec = 'prev', afterIds = [], startDate = null;
    // A date-SHAPED token that is not a calendar date (2026-13-45, 2026-02-30) is dropped: it used to flow on as
    // "NaN-NaN-NaN" end dates and a NaN span, or roll silently into the next month (audit 2026-09-23). The task then
    // follows its predecessor like one with no start, and is reported with them.
    if (parts.length && ISO_DATE.test(parts[0])) {
      const d = parts.shift();
      if (isCalendarDate(d)) { startSpec = 'date'; startDate = d; } else badDates.push(`${label} (${d})`);
    }
    else if (parts.length && /^after\s/i.test(parts[0])) {
      startSpec = 'after';
      afterIds = parts.shift().replace(/^after\s+/i, '').split(/\s+/).filter(Boolean);
    }
    let durDays = null, endDate = null;
    if (parts.length) {
      if (ISO_DATE.test(parts[0])) { const d = parts.shift(); if (isCalendarDate(d)) endDate = d; else badDates.push(`${label} (${d})`); }
      else { const d = durationDays(parts[0]); if (d !== null) { durDays = d; parts.shift(); } }
    }
    tasks.push({ id: id || `t${tasks.length + 1}`, label, tags, startSpec, afterIds, startDate, endDate,
      durDays, groupId: openGroup ? openGroup.id : null, order: tasks.length,
      milestone: tags.includes('milestone') });
  }

  // ── Resolve dates. Iterative: `after` may point at a task declared later. ──
  const byId = new Map(tasks.map((t) => [t.id, t]));
  // Tolerates undefined: `after ghost` resolves byId.get() to nothing, and dereferencing that CRASHED the
  // whole import rather than degrading to the anchored-with-a-warning path below.
  const endOf = (t) => (t && t.startDate && t.endDate) ? t.endDate : null;
  let passes = 0;
  for (; passes < tasks.length + 2; passes++) {
    let moved = false;
    for (let i = 0; i < tasks.length; i++) {
      const t = tasks[i];
      if (t.startDate && t.endDate) continue;
      if (!t.startDate) {
        if (t.startSpec === 'after') {
          const ends = t.afterIds.map((a) => endOf(byId.get(a))).filter(Boolean);
          if (ends.length === t.afterIds.length && ends.length) t.startDate = ends.sort().at(-1);
        } else if (t.startSpec === 'prev') {
          const prev = tasks[i - 1];
          if (!prev) t.startDate = null;             // first task with no date — anchored below
          else if (endOf(prev)) t.startDate = endOf(prev);
        }
      }
      if (t.startDate && !t.endDate) {
        const d = t.durDays == null ? (t.milestone ? 0 : 1) : t.durDays;
        t.endDate = gAdd(t.startDate, Math.max(d, t.milestone ? 0 : 1));
        moved = true;
      } else if (t.startDate) moved = true;
    }
    if (!moved) break;
  }

  const dated = tasks.filter((t) => t.startDate);
  const anchor = dated.length ? dated.map((t) => t.startDate).sort()[0] : localISODate(new Date());
  const stranded = tasks.filter((t) => !t.startDate);
  if (stranded.length) {
    warnings.push(`${stranded.length} task(s) had no resolvable start (an unknown or circular \`after\`): `
      + `${stranded.map((t) => t.label).join(', ')} - anchored at ${anchor}.`);
    for (const t of stranded) {
      t.startDate = anchor;
      t.endDate = gAdd(anchor, t.milestone ? 0 : Math.max(t.durDays ?? 1, 1));
    }
  }
  if (unsupported.size) {
    warnings.push(`Not imported (no equivalent on a Diagramforce Gantt): ${[...unsupported].join(', ')}.`);
  }
  if (badDates.length) {
    warnings.unshift(`Ignored ${badDates.length} date${badDates.length === 1 ? '' : 's'} that ${badDates.length === 1 ? 'is' : 'are'} not on the calendar: ${badDates.join(', ')}.`);
  }

  // An end date BEFORE its start (`2026-02-01, 2026-01-01`) is a one-day task, not a negative bar.
  for (const t of tasks) {
    if (t.startDate && t.endDate && t.endDate < t.startDate) t.endDate = gAdd(t.startDate, t.milestone ? 0 : 1);
  }

  // ── Timeline window + view mode. Derived, never authored. ──
  const starts = tasks.map((t) => t.startDate).sort();
  const ends = tasks.map((t) => t.endDate).sort();
  const from = starts[0] || anchor;
  const to = ends.at(-1) || gAdd(from, 7);
  const span = Math.max(1, gDiff(from, to));
  const viewMode = span <= 31 ? 'day' : span <= 182 ? 'week' : 'month';
  const perPeriod = viewMode === 'day' ? 1 : viewMode === 'week' ? 7 : 30;
  // Capped at the Periods control's own maximum (104): a `100000d` task built a 3,335-column timeline (audit
  // 2026-09-23). Tasks past the edge still carry their real dates.
  const wanted = Math.max(4, Math.ceil(span / perPeriod) + 1);
  const numPeriods = Math.min(104, wanted);
  if (wanted > numPeriods) warnings.push(`The schedule spans ${Math.round(span / 365)} years; the timeline shows the first ${numPeriods} months.`);

  // Dependencies: `after` IS a finish-to-start link, which is exactly linkKind 'ganttDep' + depType 'FS'.
  const links = [];
  for (const t of tasks) {
    for (const a of t.afterIds) if (byId.has(a)) links.push({ source: a, target: t.id, depType: 'FS' });
  }

  return {
    diagramType: 'gantt', title, direction: 'horizontal',
    timeline: { startDate: from, viewMode, numPeriods, groups: groups.map((g) => ({ ...g, color: '#5B5FC7' })) },
    tasks, links, warnings,
    elements: [], // built by the gantt path, not the generic element loop
  };
}

// ─── Top-level dispatch ────────────────────────────────────────────────────

export function parseMermaid(text, kind, target) {
  // Strip %% comments and directive blocks
  const cleaned = stripComments(text, kind);
  switch (kind) {
    // A flowchart legitimately maps to THREE app types - the shapes differ, the graph does not - so the caller
    // picks. Defaulting to 'process' keeps every existing paste byte-identical.
    case 'flowchart': return parseFlowchart(cleaned, target || 'process');
    case 'graph':     return parseFlowchart(cleaned, target || 'process');
    case 'state':     return parseStateDiagram(cleaned);
    case 'er':        return parseErDiagram(cleaned);
    case 'sequence':  return parseSequenceDiagram(cleaned);
    case 'gantt':     return parseGantt(cleaned);
  }
  return null;
}

/** Directive blocks and whole-line comments go for every caller. A comment after a statement needs the diagram type
 *  (`kind`), because each type has its own text spans, so stripMermaidWrapper (no type yet) leaves it to parseMermaid. */
function stripComments(text, kind = null) {
  const out = text
    .replace(/%%\{[\s\S]*?\}%%/g, '')   // directive blocks
    .replace(/^\s*%%.*$/gm, '');         // single-line comments
  return kind ? out.split('\n').map((l) => stripTrailingComment(l, kind)).join('\n') : out;
}

/** Cut a `%%` comment that follows a statement, as Mermaid's lexers do. Left in, `end %% backend` was no longer the
 *  whole-line `end` (E2), so the subgraph or loop stayed open, and a gantt read `10d %% two weeks` as no duration
 *  (review 2026-10-15, S7-1). Only a `%%` after whitespace, outside double quotes and not opening a `%%{` directive
 *  counts, so `B[50%%]` keeps its text. A first version cut inside every other text span too, and lost text Mermaid
 *  keeps (S7-1 review). So `%%` is text in a flowchart's brackets, `|label|` and `-- label -->`; after the first `:`
 *  of a sequence or state statement (Mermaid's TXT token runs to the end of the line); and in a gantt task's name,
 *  where only the task data after its `:` can end in a comment. */
function stripTrailingComment(line, kind) {
  if (!line.includes('%%')) return line;
  const flow = kind === 'flowchart' || kind === 'graph';
  const textAfterColon = kind === 'sequence' || kind === 'state';
  const ci = kind === 'gantt' ? line.indexOf(':') : -1;
  let quoted = false, depth = 0, piped = false, edge = -1, scanned = -1, edgeEnd = 0;
  for (let i = 0; i < line.length - 1; i++) {
    const ch = line[i];
    if (ch === '"') { quoted = !quoted; continue; }
    if (quoted) continue;
    if (textAfterColon && ch === ':') {
      if (!line.startsWith(':::', i)) return line;
      i += 2; continue;                              // a `:::class` suffix, not the text's colon
    }
    if (flow) {
      if (piped) { if (ch === '|') piped = false; continue; }
      if ('[({'.includes(ch)) depth++;
      else if (')]}'.includes(ch)) depth = Math.max(0, depth - 1);
      else if (depth) continue;
      else if (ch === '|') { piped = true; continue; }
      // Where the last link operator starts: scanEdge then says whether a `-- label -->` runs past a `%%`.
      else if (/^(--|==|-\.)/.test(line.slice(i, i + 2)) && !'-=.'.includes(line[i - 1] || ' ')) edge = i;
    }
    if (ch !== '%' || line[i + 1] !== '%' || !/\s/.test(line[i - 1] || '') || line[i + 2] === '{' || i < ci) continue;
    // One scan per operator, not per `%%`: a long label full of them stays linear.
    if (edge !== scanned) { scanned = edge; edgeEnd = edge >= 0 ? (scanEdge(line, edge)?.next ?? 0) : 0; }
    if (edgeEnd > i) continue;
    return line.slice(0, i).trimEnd();
  }
  return line;
}

// ─── Flowchart / graph parser ──────────────────────────────────────────────

// Node shape patterns — order matters (longest/most-specific first)
// Each entry: { open, close, shapeKey }
const FLOW_SHAPES = [
  { open: '([',  close: '])',  shape: 'stadium' },
  { open: '[[',  close: ']]',  shape: 'subroutine' },
  { open: '[(',  close: ')]',  shape: 'cylinder' },
  { open: '((',  close: '))',  shape: 'circle' },
  { open: '{{',  close: '}}',  shape: 'hexagon' },
  { open: '[/',  close: '/]',  shape: 'parallelogram' },
  { open: '[\\', close: '\\]', shape: 'parallelogram' },
  { open: '>',   close: ']',   shape: 'asymmetric' },
  { open: '[',   close: ']',   shape: 'rect' },
  { open: '(',   close: ')',   shape: 'round' },
  { open: '{',   close: '}',   shape: 'rhombus' },
];
/** Mermaid 11 `@{ shape: ... }` names -> the bracket shape keys above. An unknown name reads as a rectangle. */
const AT_SHAPES = Object.assign(Object.create(null), {
  rect: 'rect', rectangle: 'rect', proc: 'rect', process: 'rect', rounded: 'round', event: 'round',
  stadium: 'stadium', pill: 'stadium', terminal: 'stadium', 'fr-rect': 'subroutine', subprocess: 'subroutine',
  subroutine: 'subroutine', cyl: 'cylinder', cylinder: 'cylinder', database: 'cylinder', db: 'cylinder',
  circle: 'circle', circ: 'circle', diam: 'rhombus', diamond: 'rhombus', decision: 'rhombus', question: 'rhombus',
  hex: 'hexagon', hexagon: 'hexagon', prepare: 'hexagon', 'lean-r': 'parallelogram', 'lean-l': 'parallelogram',
  'in-out': 'parallelogram', 'out-in': 'parallelogram', odd: 'asymmetric',
});

/** Split flowchart source into statements: one per line AND one per `;` outside quotes and shape brackets - Mermaid
 *  allows `graph TD; A-->B; B-->C` on one line, which imported as nothing (audit 2026-09-23). */
function flowStatements(text) {
  const out = [];
  for (const raw of text.split('\n')) {
    let depth = 0, quote = null, start = 0;
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (quote) { if (ch === quote) quote = null; continue; }
      if (ch === '"') quote = ch;
      else if ('[({'.includes(ch)) depth++;
      else if (')]}'.includes(ch)) depth = Math.max(0, depth - 1);
      else if (ch === ';' && depth === 0) { out.push(raw.slice(start, i)); start = i + 1; }
    }
    out.push(raw.slice(start));
  }
  return out.map((l) => l.trim()).filter(Boolean);
}

export function parseFlowchart(text, targetType) {
  const lines = flowStatements(text);

  const elementsById = new Map();
  const links = [];
  let title = null;
  let direction = 'horizontal';

  // Direction hint from `flowchart TD` / `graph LR` header
  if (lines[0]) {
    const dm = /^(?:flowchart|graph)(?:-elk)?\s+(TD|TB|BT|LR|RL)/i.exec(lines[0]);
    if (dm) {
      const d = dm[1].toUpperCase();
      direction = (d === 'TD' || d === 'TB' || d === 'BT') ? 'vertical' : 'horizontal';
    }
  }

  const ensureNode = (id, label, shape) => {
    mentioned.push(id);
    if (elementsById.has(id)) {
      // Upgrade label/shape if previously unlabeled
      const existing = elementsById.get(id);
      if (label && !existing._labeled) {
        existing.label = label;
        existing.shape = shape;
        existing._labeled = true;
        existing.component = flowComponent(label, shape, targetType);
      }
      return existing;
    }
    const node = {
      id,
      label: label || id,
      shape,
      _labeled: !!label,
      component: flowComponent(label || id, shape, targetType),
    };
    elementsById.set(id, node);
    return node;
  };
  const mentioned = [];              // ids ensureNode saw on the current line, new or not

  // `subgraph <Name>` / `subgraph id[Title]` ... `end` groups its members. Previously both keywords were simply
  // skipped, so the member nodes still parsed (they sit on their own lines) and the GROUPING was silently lost -
  // reported from real use 2026-07-27 on a flowchart whose six groups all vanished.
  //
  // Membership is recorded on FIRST MENTION inside a subgraph, and the INNERMOST open one wins. Mermaid allows
  // nesting; Diagramforce cannot (`canEmbed('sf.Zone','sf.Zone')` is false), so nesting flattens to the innermost
  // group and the outer one is reported as dropped rather than silently ignored.
  const groups = [];                 // { key, title, memberIds: [] } in declaration order
  const groupByKey = new Map();
  const groupOfNode = new Map();     // nodeId -> group key (innermost)
  const openStack = [];
  const droppedOuter = new Set();
  const unread = [];                 // statements the scanner stopped inside - reported, never dropped silently
  const inAccDescr = accDescrBlock();

  // First line is the header (flowchart TD / graph LR) — skip
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (i === 0 && /^(flowchart|graph)/i.test(line)) continue;
    if (inAccDescr(line)) continue;
    if (/^title\s+/i.test(line)) { title = line.replace(/^title\s+/i, '').trim(); continue; }

    const sg = line.match(/^subgraph\s+(.+)$/i);
    if (sg) {
      // `subgraph Name`, `subgraph id[Title]`, `subgraph id["Title"]` — the bracketed form names the id first.
      const raw = sg[1].trim();
      const m = raw.match(/^([^\s[\]{}()]+)\s*[[({]\s*"?(.*?)"?\s*[\])}]\s*$/);
      const key = (m ? m[1] : raw).trim();
      const label = (m ? m[2] : raw).trim() || key;
      if (openStack.length) droppedOuter.add(openStack[openStack.length - 1]);
      if (!groupByKey.has(key)) {
        const g = { key, title: label, memberIds: [] };
        groupByKey.set(key, g);
        groups.push(g);
      }
      openStack.push(key);
      continue;
    }
    // Lowercase and alone, as Mermaid reads it: its docs tell users to write `End` or `END` for a NODE, and the
    // case-insensitive `^end\b` closed a subgraph on `End --> Notify` and dropped the line (review 2026-10-15, E2).
    if (/^end\s*$/.test(line)) { openStack.pop(); continue; }
    // The other keywords are lowercase too: matched case-insensitively, `Style --> Class` was skipped as a `style`
    // statement and both nodes vanished without a warning.
    if (/^(direction|classDef|class|click|style|linkStyle|accTitle|accDescr)\b/.test(line)) continue;

    // Parse links on this line (may contain multiple sequential: A --> B --> C)
    mentioned.length = 0;
    if (!parseFlowLineEdges(line, ensureNode, links)) unread.push(line);
    // Claim every ungrouped node this line MENTIONS for the innermost open subgraph, as Mermaid does: a node first
    // written outside every subgraph joins the first one that lists it (its docs' own example put a2 and c1 outside
    // their Zones when only new ids were claimed; review 2026-10-15, S7-3). A node already in a group stays there.
    // `mentioned` holds this line's ids only; copying every id per line made the parse O(lines x nodes) (E14).
    if (openStack.length) {
      const key = openStack[openStack.length - 1];
      for (const id of mentioned) {
        if (groupOfNode.has(id)) continue;
        groupOfNode.set(id, key);
        groupByKey.get(key).memberIds.push(id);
      }
    }
  }

  const warnings = [];
  if (droppedOuter.size) {
    // Say what is DRAWN: an outer group keeps only the nodes declared directly in it, and with none it has no Zone.
    const outer = [...droppedOuter].map((k) => groupByKey.get(k));
    const gone = outer.filter((g) => !g.memberIds.length).map((g) => g.title);
    const kept = outer.filter((g) => g.memberIds.length).map((g) => g.title);
    warnings.push('Nested subgraphs flattened to the innermost group (a Zone cannot contain another Zone): '
      + [gone.length ? `${gone.join(', ')} not drawn` : '',
        kept.length ? `${kept.join(', ')} drawn around ${kept.length === 1 ? 'its' : 'their'} own nodes only` : '']
        .filter(Boolean).join('; ') + '.');
  }
  if (unread.length) warnings.push(unreadWarning(unread));
  // `Client --> Backend`, where Backend is a subgraph: Mermaid ends the edge on the group's border. An sf.Zone has no
  // ports, so the edge ends on a card named after the subgraph, and the user is told why it is there (E10).
  const linkedGroups = groups.filter((g) => elementsById.has(g.key) && !elementsById.get(g.key)._labeled).map((g) => g.key);
  if (linkedGroups.length) {
    warnings.push(`A link to a subgraph cannot end on its Zone, so it ends on a separate card: ${linkedGroups.join(', ')}.`);
  }

  return {
    diagramType: targetType,
    title,
    direction,
    elements: [...elementsById.values()],
    links,
    groups: groups.filter((g) => g.memberIds.length),
    warnings,
  };
}

/**
 * Parse one flowchart line into nodes+edges.
 * Handles sequential chains like "A --> B --> C" and single standalone nodes.
 */
function parseFlowLineEdges(line, ensureNode, links) {
  // Find all edges on this line. Grammar:
  //   <nodeRef> <edge> <nodeRef> [<edge> <nodeRef>]...
  // where nodeRef is `ID[label]` or `ID` etc., and edge is `-->`, `---`, `-.->`, `==>`, etc.
  // We tokenize by scanning left-to-right. Returns false when part of the line could not be read, so the caller
  // can say so: a scan that stops early drops the rest of the line, and it used to do that silently.
  let pos = 0;
  const len = line.length;

  // Parse the first node group (`A` or `A & B`)
  const first = scanNodeGroup(line, pos);
  if (!first) return false; // not a node line
  pos = first.next;
  let prevNodes = first.refs.map((r) => ensureNode(r.id, r.label, r.shape));

  while (pos < len) {
    // Skip whitespace
    while (pos < len && /\s/.test(line[pos])) pos++;
    if (pos >= len) break;

    // Try to parse an edge
    const edge = scanEdge(line, pos);
    if (!edge) return false;
    pos = edge.next;

    // Skip whitespace, then parse the next node group. `A --> B & C` links A to BOTH (C used to be dropped).
    while (pos < len && /\s/.test(line[pos])) pos++;
    const nxt = scanNodeGroup(line, pos);
    if (!nxt) return false;
    pos = nxt.next;

    const nxtNodes = nxt.refs.map((r) => ensureNode(r.id, r.label, r.shape));
    // `~~~` only spaces nodes in Mermaid's own layout and draws nothing, so its nodes import and no connector does.
    if (edge.style !== 'invisible') {
      for (const from of prevNodes) {
        for (const to of nxtNodes) {
          links.push({
            source: from.id,
            target: to.id,
            label: edge.label || '',
            style: edge.style, // 'solid' | 'dotted' | 'thick'
            arrow: edge.arrow, // true/false
            srcArrow: edge.srcArrow,   // `<-->`, `o--o`: the source end points too
          });
        }
      }
    }
    prevNodes = nxtNodes;
  }
  return true;
}

/** Scan a node reference starting at pos. Returns { id, label, shape, next } or null.
 *  Mermaid lets an arrow sit right against an id (`A-->B`, `C-.->D`, `B---C`) and ids contain single hyphens
 *  (`node-1`). The old `[A-Za-z0-9_\-.:]+` swallowed the arrow, so `A-->B` imported as ONE node "A--" and no edge
 *  (audit 2026-09-23). An id now ends where an edge operator (`--`, `-.`, `==`, `~~~`) or a `:::class` suffix begins;
 *  it may use any letter (`Zażółć`), and a quoted label may contain the bracket that closes the shape. */
function scanNodeRef(line, pos) {
  let i = pos;
  while (i < line.length && /[\p{L}\p{N}_.:\-]/u.test(line[i])) {
    const rest = line.slice(i);
    if (/^(--|-\.|==|~~~|:::)/.test(rest)) break;
    i++;
  }
  if (i === pos) return null;
  const id = line.slice(pos, i);
  let next = skipClassSuffix(line, i);
  // Mermaid 11's `A@{ shape: diamond, label: "Check" }`. It used to stop the scan, dropping the rest of the line.
  if (line.startsWith('@{', next)) {
    let j = next + 2, quote = null;
    for (; j < line.length; j++) {
      const ch = line[j];
      if (quote) { if (ch === quote) quote = null; } else if (ch === '"' || ch === "'") quote = ch; else if (ch === '}') break;
    }
    if (j < line.length) {
      const body = line.slice(next + 2, j);
      const lm = /\blabel\s*:\s*(?:"([^"]*)"|'([^']*)'|([^,]+))/.exec(body);
      const sm = /\bshape\s*:\s*([\w-]+)/.exec(body);
      const label = lm ? unquoteLabel((lm[1] ?? lm[2] ?? lm[3]).trim()) : null;
      return { id, label, shape: AT_SHAPES[sm?.[1]?.toLowerCase()] || 'rect', next: skipClassSuffix(line, j + 1) };
    }
  }

  // Check for a shape block immediately after the id
  for (const sh of FLOW_SHAPES) {
    if (line.startsWith(sh.open, next)) {
      const bodyStart = next + sh.open.length;
      // A quoted label ends at its closing quote - the close token is searched AFTER it, so `A["Array[0] v"]` keeps
      // its whole label instead of stopping at the first `]`.
      let searchFrom = bodyStart;
      const q = /^\s*(["'])/.exec(line.slice(bodyStart));
      if (q) {
        const endQuote = line.indexOf(q[1], bodyStart + q[0].length);
        if (endQuote !== -1) searchFrom = endQuote + 1;
      }
      const closeIdx = line.indexOf(sh.close, searchFrom);
      if (closeIdx === -1) continue;
      let label = line.slice(bodyStart, closeIdx).trim();
      label = unquoteLabel(label);
      return { id, label, shape: sh.shape, next: skipClassSuffix(line, closeIdx + sh.close.length) };
    }
  }
  return { id, label: null, shape: 'rect', next };
}

/** Skip a `:::className` style suffix (`A:::red`, `A[x]:::red`) - styling the importer does not carry, and which used
 *  to become part of the node id. */
function skipClassSuffix(line, pos) {
  const m = /^:::[\w-]+/.exec(line.slice(pos));
  return m ? pos + m[0].length : pos;
}

/** Scan `A & B & C` - one or more node refs joined by `&`. Returns { refs, next } or null. */
function scanNodeGroup(line, pos) {
  const first = scanNodeRef(line, pos);
  if (!first) return null;
  const refs = [first];
  let next = first.next;
  for (;;) {
    const m = /^\s*&\s*/.exec(line.slice(next));
    if (!m) break;
    const more = scanNodeRef(line, next + m[0].length);
    if (!more) break;
    refs.push(more);
    next = more.next;
  }
  return { refs, next };
}

/** Strip surrounding quotes and decode mermaid HTML entities. */
function unquoteLabel(s) {
  if (!s) return s;
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1);
  }
  return s.replace(/<br\s*\/?>/gi, '\n').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
}

/** One warning for the statements a parser could not read, naming the first three so the user can find them. */
function unreadWarning(lines) {
  const n = lines.length;
  const shown = lines.slice(0, 3).map((l) => `"${l.length > 60 ? `${l.slice(0, 57)}...` : l}"`).join(', ');
  return `Skipped ${n} line${n === 1 ? '' : 's'} that could not be read: ${shown}${n > 3 ? ` and ${n - 3} more` : ''}.`;
}

/** Mermaid's multi-line `accDescr { ... }` is free text up to the first `}`, in every diagram type. Returns a per-parse
 *  test that is true for the opener and each line of the block, so the caller skips them. Skipping the opener alone
 *  made the text a node and the `}` an unread line. */
function accDescrBlock() {
  let open = false;
  return (line) => {
    if (!open && !/^accDescr\s*\{/i.test(line)) return false;
    open = !line.slice(open ? 0 : line.indexOf('{')).includes('}');
    return true;
  };
}

/** Scan an edge starting at pos. Returns { style, arrow, srcArrow, label, next } or null. */
function scanEdge(line, pos) {
  // Patterns we support:
  //   -->   ---   ---->   -.->   -.-   -..->   ==>   ===       (plain)
  //   <-->  o--o  x--x  --o  --x  <-.->  <==>                   (end markers, Mermaid's flowchart docs)
  //   ~~~                                                       (invisible: a layout hint, not a connector)
  //   -->|text|                                                 (label after the arrow)
  //   -- text -->   -- text ---   -. text .->   == text ==>     (labelled, optionally opened by `<`)
  const remaining = line.slice(pos);

  // Plain operators FIRST. An `o`/`x` end marker counts only before whitespace or the end of the line, so
  // `--off-->` stays the labelled edge "off" while `A --o B --> C` is two edges. Checked the other way round, the
  // labelled search ran past `--o` and made ONE edge A->C labelled "o B" (review 2026-10-15, E1).
  const m = /^([<ox])?(?:(--+)(?:([->])|([ox])(?=\s|$))|(==+)(?:([=>])|([ox])(?=\s|$))|(-\.+-)(?:(>)|([ox])(?=\s|$))?|(~~~+))/.exec(remaining);
  if (m) {
    const [tok, start, , solidEnd, solidMark, , thickEnd, thickMark, , dotArrow, dotMark, invisible] = m;
    const style = invisible ? 'invisible' : m[5] ? 'thick' : m[8] ? 'dotted' : 'solid';
    // A circle or cross end has no Diagramforce marker of its own; an arrow keeps the direction it gives.
    const arrow = !!(solidMark || thickMark || dotMark || dotArrow || solidEnd === '>' || thickEnd === '>');
    let next = pos + tok.length;
    let label = '';
    const lm = /^\s*\|([^|]*)\|/.exec(line.slice(next));
    if (lm) { label = unquoteLabel(lm[1].trim()); next += lm[0].length; }   // |"yes"| -> yes
    return { style, arrow, srcArrow: !!start, label, next };
  }

  // Labelled edges, found with indexOf instead of lazy regexes: `^--\s*([^-][^|]*?)\s*-->` backtracked
  // quadratically on a long line that did not match (a 20K-character line took 375 ms+; audit 2026-09-23). Same
  // rules: the label starts with neither the opener's character nor whitespace-only, holds no `|`, and ends at the
  // FIRST closer. A leading `<` (`A <-- text --> B`) points the source end too.
  const lt = remaining[0] === '<' ? 1 : 0;
  const body = remaining.slice(lt);
  const labelled = (open, close, badFirst, badChars) => {
    if (!body.startsWith(open)) return null;
    // `-->`, `---`, `==>`, `-.->` are PLAIN arrows, not the opener of a labelled one. The old regexes accepted
    // `--> B -->` as the labelled edge "> B", so the most basic chain, `A --> B --> C`, imported as ONE edge A->C
    // labelled "> B" (found while fixing the audit's Mermaid items, 2026-09-23).
    const after = body[open.length];
    if (after === '>' || after === open[open.length - 1] || (open === '-.' && after === '-')) return null;
    const end = body.indexOf(close, open.length);
    if (end < 0) return null;
    const label = body.slice(open.length, end).trim();
    // One quoted span cannot be two edges, so `-- "2--3 days" -->` keeps its label.
    if (!label || label[0] === badFirst || (!/^"[^"]*"$/.test(label) && badChars.test(label))) return null;
    return { label: unquoteLabel(label), next: pos + lt + end + close.length };
  };
  const srcArrow = !!lt;
  // Pattern: `-- label -->` or `-- label ---`. Mermaid's edge text cannot hold the operator itself, so a label
  // containing `--` is two edges read as one.
  let hit = labelled('--', '-->', '-', /\||--/);
  if (hit) return { style: 'solid', arrow: true, srcArrow, label: hit.label, next: hit.next };
  hit = labelled('--', '---', '-', /\||--/);
  if (hit) return { style: 'solid', arrow: false, srcArrow, label: hit.label, next: hit.next };

  // Pattern: `== label ==>`
  hit = labelled('==', '==>', '=', /\||==/);
  if (hit) return { style: 'thick', arrow: true, srcArrow, label: hit.label, next: hit.next };

  // Pattern: `-. label .->`
  hit = labelled('-.', '.->', '.', /\./);
  if (hit) return { style: 'dotted', arrow: true, srcArrow, label: hit.label, next: hit.next };
  return null;
}

/** Build a component object for a flowchart node based on shape + target diagram type. */
function flowComponent(label, shape, targetType) {
  if (targetType === 'architecture') {
    // Everything maps to SimpleNode in architecture
    return { type: 'sf.SimpleNode', label };
  }
  if (targetType === 'org') {
    // An org chart written in mermaid is a flowchart of manager -> report edges; mermaid has no org syntax, so
    // there is nothing to detect and the TARGET is a caller's choice. Node shape is meaningless here (nobody
    // writes a rhombus person), so every node becomes a person and the label is the NAME - `personName` is what
    // the card renders and what the org tooling reads, so putting it only in `label` would leave the card blank.
    // `Jane Doe - CTO` splits on the first dash because that is how people actually write these; without the
    // split the whole string lands in the name and the job-title row stays empty.
    const m = String(label).match(/^(.*?)\s+[-\u2013]\s+(.+)$/);
    return m
      ? { type: 'sf.OrgPerson', label: m[1].trim(), personName: m[1].trim(), jobTitle: m[2].trim() }
      : { type: 'sf.OrgPerson', label, personName: label };
  }
  // targetType === 'process' → BPMN shapes
  switch (shape) {
    case 'stadium':
    case 'circle':
      return { type: 'sf.BpmnEvent', label, eventType: 'start' };
    case 'rhombus':
      return { type: 'sf.BpmnGateway', label, gatewayType: 'exclusive' };
    // A hexagon keeps its look (1.30.1): a Decision with its question inside, sized to it. It was a 48 px gateway
    // with the question below, so `{{Is update every 15 minutes really too slow?}}` lost the shape its author chose.
    case 'hexagon':
      return { type: 'sf.FlowDecision', label, decisionShape: 'hexagon' };
    case 'subroutine':
      return { type: 'sf.BpmnSubprocess', label };
    case 'cylinder':
      return { type: 'sf.FlowDatabase', label };
    case 'parallelogram':
      return { type: 'sf.FlowIO', label };
    case 'asymmetric':
      return { type: 'sf.FlowOffPage', label };
    case 'rect':
    case 'round':
    default:
      return { type: 'sf.BpmnTask', label };
  }
}

// ─── State diagram parser ──────────────────────────────────────────────────

export function parseStateDiagram(text) {
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  const elementsById = new Map();
  const links = [];
  let title = null;

  // `[*]` is the start or end of the scope it is written in. Inside a composite `state Paid { ... }` that scope is
  // Paid, so it gets its own start and end events, labelled with the composite's name. Mapping every `[*]` to the
  // diagram's single Start gave that Start a second outgoing edge into the composite (review 2026-10-15, E12).
  const composites = [];   // open composite state ids, innermost last
  let inNote = false;
  const pseudo = (eventType) => {
    const scope = composites.at(-1);
    const id = scope ? `__${eventType}__${scope}` : `__${eventType}__`;
    if (!elementsById.has(id)) {
      const label = scope ? (elementsById.get(scope)?.label || scope) : '';
      elementsById.set(id, { id, label, component: { type: 'sf.BpmnEvent', label, eventType } });
    }
    return id;
  };
  const ensureState = (id) => {
    if (id === '[*]') return null;
    if (elementsById.has(id)) return elementsById.get(id);
    const node = { id, label: id, component: { type: 'sf.BpmnTask', label: id } };
    elementsById.set(id, node);
    return node;
  };
  // `state "Waiting for payment" as Waiting` and `Waiting : The order waits` are what Mermaid draws in the box.
  // A second description line goes under the first.
  const describe = (id, text) => {
    const node = ensureState(id);
    const label = node.described ? `${node.label}\n${text}` : text;
    Object.assign(node, { label, described: true, component: { ...node.component, label } });
  };

  const inAccDescr = accDescrBlock();
  for (let i = 0; i < lines.length; i++) {
    // `Moving:::movement` (alone or at either end of a transition) applies a style class the importer does not carry.
    // Left in, the colon read as a description, so the state was renamed "::movement".
    const line = lines[i].replace(/([^\s:]):::[\w-]+/g, '$1');
    if (i === 0 && /^stateDiagram/i.test(line)) continue;
    if (/^title\s+/i.test(line)) { title = line.replace(/^title\s+/i, '').trim(); continue; }
    // A multi-line note's text is not a state description, even when it holds a colon.
    if (inNote) { if (/^end\s+note$/i.test(line)) inNote = false; continue; }
    if (/^note\b/i.test(line) && !line.includes(':')) { inNote = true; continue; }
    // `accTitle: Order lifecycle` is accessibility text, not a description of a state called accTitle.
    if (inAccDescr(line) || /^(accTitle|accDescr)\s*:/i.test(line)) continue;
    let d = /^state\s+"([^"]*)"\s+as\s+([^\s{]+)\s*(\{)?$/.exec(line);
    if (d) { describe(d[2], d[1]); if (d[3]) composites.push(d[2]); continue; }
    d = /^state\s+([^\s{"]+)\s*\{$/.exec(line);
    if (d) { composites.push(d[1]); continue; }
    if (line === '}') { composites.pop(); continue; }
    // Whole words: without the boundary `Statement : Printed monthly` or `Notes : x` was skipped as a keyword (S7-5).
    if (/^(?:(?:state|note|direction|classDef|class|style|click|scale|hide)\b|\[\*\]\s*:)/i.test(line)
      && !/-->/.test(line)) continue;
    d = /^([^\s:>[\]-]+(?:-[^\s:>-]+)*)\s*:\s*(.+)$/.exec(line);
    if (d && !/-->/.test(line)) { describe(d[1], unquoteLabel(d[2].trim())); continue; }

    // Transition: A --> B : label
    // State ids stop at `:` (and `-->`): `Idle-->Running:start` is Idle -> Running labelled "start" - `\S+` made the
    // target a state called "Running:start" (audit 2026-09-23). `[*]` is the start / end pseudo-state.
    const m = /^(\[\*\]|[^\s:>-]+(?:-[^\s:>-]+)*)\s*-->\s*(\[\*\]|[^\s:>-]+(?:-[^\s:>-]+)*)\s*(?::\s*(.*))?$/u.exec(line);
    if (!m) continue;
    const [, lhs, rhs, label] = m;
    const srcId = lhs === '[*]' ? pseudo('start') : ensureState(lhs)?.id;
    const tgtId = rhs === '[*]' ? pseudo('end')   : ensureState(rhs)?.id;
    if (!srcId || !tgtId) continue;
    links.push({ source: srcId, target: tgtId, label: (label || '').trim(), style: 'solid', arrow: true });
  }

  return { diagramType: 'process', title, direction: 'vertical', elements: [...elementsById.values()], links };
}

// ─── ER diagram parser ─────────────────────────────────────────────────────

// One entity-name pattern for the block opener and both relationship ends: a bare name in any script, or a quoted one
// (Mermaid's way to write spaces), either optionally aliased `p[Person]` / `p["Person name"]`. The ASCII-only names
// dropped `"Customer Account"`, `Zamówienie` and `p[Person] {` with their fields and links (review 2026-10-15, E4).
const ER_NAME = String.raw`("[^"]+"|[\p{L}_][\p{L}\p{N}_-]*)(?:\[\s*(?:"([^"]*)"|([^\]"]*?))\s*\])?`;
const ER_BLOCK = new RegExp(`^${ER_NAME}\\s*\\{$`, 'u');
const ER_REL = new RegExp(`^${ER_NAME}\\s+([|}o][|o}]?)(--|\\.\\.)([|{o][|o{]?)\\s+${ER_NAME}(?:\\s*:\\s*(.*))?$`, 'u');

export function parseErDiagram(text) {
  const lines = text.split('\n');
  const entities = new Map(); // id → { name, label, fields: [] }
  const rels = [];
  const unread = [];
  let title = null;

  // Keyed by the unquoted id, so a relationship written with the id finds the entity its block aliased.
  const ensureEntity = (rawName, alias) => {
    const name = rawName.startsWith('"') ? rawName.slice(1, -1) : rawName;
    if (!entities.has(name)) entities.set(name, { name, label: null, fields: [] });
    const ent = entities.get(name);
    if (alias && alias.trim() && !ent.label) ent.label = alias.trim();
    return ent;
  };

  // Block-state: when we see `ENTITY {`, subsequent lines are fields until `}`
  let currentBlock = null;
  const inAccDescr = accDescrBlock();
  for (let raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('%%')) continue;
    if (/^erDiagram\b/i.test(line)) continue;
    if (inAccDescr(line)) continue;
    if (/^title\s+/i.test(line)) { title = line.replace(/^title\s+/i, '').trim(); continue; }

    if (currentBlock) {
      if (line === '}') { currentBlock = null; continue; }
      // Field syntax:  type name [PK|FK|UK][, PK|FK|UK]... "comment". Mermaid documents the comma list (`PK, FK`);
      // the single-key pattern dropped such a field entirely (audit 2026-09-23). PK wins over FK for the key marker.
      const fm = /^(\S+)\s+(\S+)(?:\s+((?:PK|FK|UK)(?:\s*,\s*(?:PK|FK|UK))*))?(?:\s+"([^"]*)")?$/.exec(line);
      if (fm) {
        const [, fType, fName, keyList] = fm;
        const keys = (keyList || '').split(/\s*,\s*/);
        currentBlock.fields.push({
          label: fName,
          apiName: fName,
          type: fType,
          keyType: keys.includes('PK') ? 'pk' : keys.includes('FK') ? 'fk' : null,
        });
      } else unread.push(line);
      continue;
    }
    if (/^(direction|classDef|class|style|accTitle|accDescr)\b/i.test(line)) continue;

    // Block opener: `CUSTOMER {`, `"Customer Account" {`, `p[Person] {`
    const bm = ER_BLOCK.exec(line);
    if (bm) {
      currentBlock = ensureEntity(bm[1], bm[2] ?? bm[3]);
      continue;
    }

    // Relationship: `CUSTOMER ||--o{ ORDER : places`
    const rm = ER_REL.exec(line);
    if (rm) {
      const [, leftName, lq, la, leftCard, , rightCard, rightName, rq, ra, label] = rm;
      const left = ensureEntity(leftName, lq ?? la);
      const right = ensureEntity(rightName, rq ?? ra);
      rels.push({
        source: left.name,
        target: right.name,
        label: unquoteLabel((label || '').trim()),   // `: "places order"` -> places order
        sourceMarker: erMarkerFromLeft(leftCard),
        targetMarker: erMarkerFromRight(rightCard),
      });
    } else unread.push(line);
  }

  // Build elements
  const elements = [];
  for (const [name, ent] of entities) {
    elements.push({
      id: name,
      label: ent.label || name,
      component: {
        type: 'sf.DataObject',
        label: ent.label || name,
        objectName: ent.label || name,   // the header; Mermaid draws an aliased entity under its alias
        fields: ent.fields.length > 0 ? ent.fields : [
          { label: 'Id', apiName: 'Id', type: 'ID', keyType: 'pk' },
        ],
      },
    });
  }

  // Convert relationships into links with ER markers
  const links = rels.map(r => ({
    source: r.source,
    target: r.target,
    label: r.label,
    erSource: r.sourceMarker,
    erTarget: r.targetMarker,
  }));

  return { diagramType: 'datamodel', title, direction: 'horizontal', elements, links,
    warnings: unread.length ? [unreadWarning(unread)] : [] };
}

/** Left side card (before the dashes) → marker name for the SOURCE end of the link. */
function erMarkerFromLeft(card) {
  // Mermaid: `||` one, `|o` zeroOne, `}|` oneMany, `}o` zeroMany
  switch (card) {
    case '||': return 'one';
    case '|o': return 'zeroOne';
    case '}|': return 'oneMany';
    case '}o': return 'zeroMany';
    default:   return 'none';
  }
}
function erMarkerFromRight(card) {
  // Right side mirror: `||`, `o|`, `|{`, `o{`
  switch (card) {
    case '||': return 'one';
    case 'o|': return 'zeroOne';
    case '|{': return 'oneMany';
    case 'o{': return 'zeroMany';
    default:   return 'none';
  }
}

// ─── Link construction ────────────────────────────────────────────────────

/**
 * Build a JointJS link from a parsed link spec.
 * Handles flowchart edges (arrow/dotted/thick/labelled) and ER markers. `direction` ('vertical' or 'horizontal') picks
 * the two sides a self-loop uses.
 */
function buildLink(lk, src, tgt, direction) {
  const strokeColor = '#888888';
  const strokeWidth = lk.style === 'thick' ? 3 : 2;
  const dashArray = lk.style === 'dotted' ? '4 4' : null;

  // Target marker
  let targetMarker;
  if (lk.erTarget) {
    targetMarker = erMarkerPath(lk.erTarget, strokeColor);
  } else if (lk.arrow === false) {
    targetMarker = { type: 'path', d: ER_MARKER_D.none, fill: 'none', stroke: strokeColor, 'stroke-width': 2 };
  } else {
    targetMarker = { type: 'path', d: ER_MARKER_D.arrow };
  }

  // Source marker
  let sourceMarker;
  if (lk.erSource) {
    sourceMarker = erMarkerPath(lk.erSource, strokeColor);
  } else if (lk.srcArrow) {
    sourceMarker = { type: 'path', d: ER_MARKER_D.arrow };   // `<-->`: the same marker the panel sets on a source end
  } else {
    sourceMarker = { type: 'path', d: ER_MARKER_D.none, fill: 'none', stroke: strokeColor, 'stroke-width': 2 };
  }

  const lineAttrs = {
    stroke: strokeColor,
    strokeWidth,
    sourceMarker,
    targetMarker,
  };

  // A self-relationship (`EMPLOYEE ||--o{ EMPLOYEE`) leaves and returns through port-top, the bracket the ERD and
  // data-graph converters draw. With no port the router fell back to a straight line from the card's centre to
  // itself: zero length, nothing visible (review 2026-10-15, E5). snapLinksToPorts skips self-loops, so it stays.
  // DataObject only, the one shape validateConnection lets loop on a single port. Every other self-link (a flowchart
  // retry, a state's self-transition) leaves one side and returns through the next, a corner loop the router draws
  // around the card: right to bottom in a left-to-right flow, bottom to right in a top-down one (S7-2).
  let selfPorts = null;
  if (src === tgt) {
    const pair = src.get('type') === 'sf.DataObject' ? ['port-top', 'port-top']
      : direction === 'vertical' ? ['port-bottom', 'port-right'] : ['port-right', 'port-bottom'];
    if (pair.every((p) => src.getPort?.(p))) selfPorts = pair;
  }
  const link = new joint.shapes.standard.Link({
    source: selfPorts ? { id: src.id, port: selfPorts[0] } : { id: src.id },
    target: selfPorts ? { id: tgt.id, port: selfPorts[1] } : { id: tgt.id },
    attrs: { line: lineAttrs },
    router: { name: 'sfManhattan' },
    connector: { name: 'rounded', args: { radius: 8 } },
    z: 0,
  });
  // Dashed lines use `cell.prop('lineStyle')` so the overlay manager can
  // paint dashes without bleeding into marker content on Safari.
  if (dashArray) link.prop('lineStyle', dashArray);

  if (lk.label) {
    link.labels([{
      position: { distance: 0.5 },
      attrs: {
        text: { text: lk.label, fontSize: 11, fill: 'var(--text-primary)' },
      },
    }]);
  }
  return link;
}

// ─── Sequence diagram parser ───────────────────────────────────────────────
//
// Mermaid sequenceDiagram syntax — covers the common subset:
//
//   sequenceDiagram
//       title My Flow
//       autonumber
//       participant Alice as Alice Smith
//       actor User
//       Alice->>Bob: Hello
//       Bob-->>Alice: Hi back
//       Alice->>+Bob: Activate
//       Bob-->>-Alice: Deactivate
//       Alice-)Bob: Async
//       Bob--)Alice: Async reply
//       Note left of Alice: note
//       Note right of Bob: note
//       Note over Alice,Bob: spans both
//       activate Bob
//       deactivate Bob
//       loop Every minute
//         Alice->>Bob: check
//       end
//       alt success
//         Alice->>Bob: ok
//       else failure
//         Alice->>Bob: fail
//       end
//
// Message operators (Mermaid → our arrow style):
//   ->>    solid line, solid arrow        (synchronous request)
//   -->>   dashed line, solid arrow       (synchronous response)
//   ->     solid line, open arrow         (legacy sync)
//   -->    dashed line, open arrow        (legacy response)
//   -)     solid line, open arrow, async  (fire-and-forget)
//   --)    dashed line, open arrow, async (async response)
//   -x / --x  solid/dashed, lost message (rendered as solid arrow for now)
//
// Layout constants are tuned to match the manually-drawn participants:
//   LIFELINE_X_START   left margin of the leftmost participant
//   LIFELINE_X_GAP     horizontal gap between participant centers
//   MESSAGE_Y_START    Y of the first message (below the header)
//   MESSAGE_Y_GAP      vertical gap between successive messages
//   FRAGMENT_PADDING   top/bottom padding inside a fragment box
//
const SEQ_CONST = {
  LIFELINE_X_START: 60,
  LIFELINE_X_GAP: 220,
  MESSAGE_Y_START: 120,
  MESSAGE_Y_GAP: 48,
  FRAGMENT_PAD_TOP: 28,
  FRAGMENT_PAD_BOTTOM: 18,
  FRAGMENT_PAD_X: 28,
  PARTICIPANT_W: 140,
  ACTOR_W: 100,
  PARTICIPANT_HEADER_Y: 40,
  ACTIVATION_W: 12,
  NOTE_W: 160,
  NOTE_H: 56,
  NOTE_GAP: 12,
};

// Role colours come from SEQ_ROLE_ACCENT (diagram-schema.js), the one table the stencil, loader and validator read
// too. Actor stays neutral grey like the generic participant: only roles with a semantic colour (Salesforce green,
// API blue, External amber) stand out.

/** Guess a participant role from its id / displayed label. */
function inferSequenceRole(id, label) {
  const hay = `${id || ''} ${label || ''}`.toLowerCase();
  if (/\b(salesforce|sfdc|crm|sales cloud|service cloud|marketing cloud|mulesoft)\b/.test(hay)) return 'salesforce';
  if (/\b(api|system|service|microservice|integration|endpoint|server|gateway|broker|queue|bus)\b/.test(hay)) return 'api';
  if (/\b(external|partner|third[- ]?party|vendor|sap|ofbiz|ecommerce|ftp|legacy)\b/.test(hay)) return 'external';
  return 'generic';
}

/**
 * Parse a mermaid `sequenceDiagram` block into an internal representation
 * with absolute positions pre-computed for every element.
 *
 * Returns the standard parser payload plus `isSequence: true` so that the
 * importer can skip auto-layout / port-snapping.
 */
export function parseSequenceDiagram(text) {
  const lines = text.split('\n');

  // ── Pass 1: tokenise into a flat event stream ───────────────────────────
  const participants = new Map(); // id → { id, label, role, isActor, order }
  const events = []; // { kind: 'msg'|'note'|'activate'|'deactivate'|'fragStart'|'fragElse'|'fragEnd', ... }
  const blocks = []; // open `end`-closed blocks, innermost last: 'fragment' (drawn) or 'block' (rect / box, not drawn)
  let title = null;
  let autonumber = false;
  let autoNum = 0;
  let order = 0;

  const ensureParticipant = (id, opts = {}) => {
    if (!id) return null;
    if (participants.has(id)) {
      const p = participants.get(id);
      if (opts.label) p.label = opts.label;
      if (opts.isActor) p.isActor = true;
      return p;
    }
    const label = opts.label || id;
    const isActor = !!opts.isActor;
    const role = isActor ? 'actor' : inferSequenceRole(id, label);
    const p = { id, label, role, isActor, order: order++ };
    participants.set(id, p);
    return p;
  };

  const inAccDescr = accDescrBlock();
  for (let raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('%%')) continue;
    if (/^sequenceDiagram\b/i.test(line)) continue;
    // Its text could start with a keyword: "Alt text..." would open a fragment.
    if (inAccDescr(line)) continue;

    // title MyTitle
    let m = /^title\s+(.*)$/i.exec(line);
    if (m) { title = m[1].trim(); continue; }

    // autonumber
    if (/^autonumber\b/i.test(line)) { autonumber = true; continue; }

    // participant Foo as Foo Bar   |  participant Foo
    m = /^participant\s+(\S+)(?:\s+as\s+(.+))?$/i.exec(line);
    if (m) { ensureParticipant(m[1], { label: unquoteLabel((m[2] || m[1]).trim()) }); continue; }

    // actor Foo as Foo Bar | actor Foo
    m = /^actor\s+(\S+)(?:\s+as\s+(.+))?$/i.exec(line);
    if (m) { ensureParticipant(m[1], { label: unquoteLabel((m[2] || m[1]).trim()), isActor: true }); continue; }

    // activate Foo   |   deactivate Foo
    m = /^activate\s+(\S+)$/i.exec(line);
    if (m) { ensureParticipant(m[1]); events.push({ kind: 'activate', id: m[1] }); continue; }
    m = /^deactivate\s+(\S+)$/i.exec(line);
    if (m) { ensureParticipant(m[1]); events.push({ kind: 'deactivate', id: m[1] }); continue; }

    // Note left of X: text   |  Note right of X: text  |  Note over X,Y: text
    m = /^note\s+(left of|right of|over)\s+([^:]+):\s*(.*)$/i.exec(line);
    if (m) {
      const side = m[1].toLowerCase();
      const targets = m[2].split(',').map(s => s.trim()).filter(Boolean);
      targets.forEach(t => ensureParticipant(t));
      events.push({ kind: 'note', side, targets, text: unquoteLabel(m[3].trim()) });
      continue;
    }

    // Fragment openers: loop / alt / opt / par / critical / break  <condition>. Any case, as Mermaid's sequence lexer
    // is case-insensitive (`Loop every minute` ... `end` is a loop), but a whole word: `\b` let a participant id like
    // `Par-Service` open a par fragment.
    m = /^(loop|alt|opt|par|critical|break)(?:\s+(.*))?$/i.exec(line);
    if (m) {
      blocks.push('fragment');
      events.push({ kind: 'fragStart', type: m[1].toLowerCase(), condition: (m[2] || '').trim() });
      continue;
    }
    // `rect rgb(...)` highlights and `box` participant groups have no Diagramforce shape, but each closes with its
    // own `end`. Skipped without a marker, that `end` closed the enclosing loop early, so its later messages fell
    // outside the box drawn for it (review 2026-10-15, E9). Only a fragment's own `end` emits fragEnd.
    if (/^(rect|box)(?:\s+.*)?$/i.test(line)) { blocks.push('block'); continue; }
    // else / and / option  <condition>  — alternative branch inside a fragment
    m = /^(else|and|option)(?:\s+(.*))?$/i.exec(line);
    if (m) {
      events.push({ kind: 'fragElse', branch: m[1].toLowerCase(), condition: (m[2] || '').trim() });
      continue;
    }
    // end — closes the most recent block. Alone on its line, so a participant called End still sends messages; any
    // case, like the openers, or a capitalised `Loop` ... `End` would leave the loop open.
    if (/^end\s*$/i.test(line)) {
      if (blocks.pop() !== 'block') events.push({ kind: 'fragEnd' });
      continue;
    }

    // Message: `Src OP [+|-]Tgt : label`
    // OP ∈ {->>, -->>, ->, -->, -), --), -x, --x, <<->>, <<-->>}. The two-headed pair is listed so `A<<->>B` is not
    // read as a participant called "A<<".
    const msgRe = /^(\S+?)\s*(<<->>|<<-->>|->>|-->>|->|-->|-\)|--\)|-x|--x)\s*([+-]?)(\S+?)\s*:\s*(.*)$/;
    m = msgRe.exec(line);
    if (m) {
      const [, srcId, op, actFlag, tgtId, label] = m;
      ensureParticipant(srcId);
      ensureParticipant(tgtId);
      if (actFlag === '+') events.push({ kind: 'activate', id: tgtId });
      let text = unquoteLabel(label.trim());
      if (autonumber) { autoNum += 1; text = `${autoNum}. ${text}`; }
      const style = (op === '-->>' || op === '-->' || op === '--)' || op === '--x' || op === '<<-->>') ? 'dashed' : 'solid';
      const arrow = (op === '->>' || op === '-->>' || op.startsWith('<<')) ? 'solid'
                   : (op === '-)' || op === '--)') ? 'openAsync'
                   : (op === '-x' || op === '--x') ? 'lost'
                   : 'open';
      events.push({ kind: 'msg', src: srcId, tgt: tgtId, style, arrow, twoWay: op.startsWith('<<'), label: text });
      if (actFlag === '-') events.push({ kind: 'deactivate', id: tgtId });
      continue;
    }

    // Unknown line — silently skip (helps survive odd mermaid extensions)
  }

  // ── Pass 2: assign participant X positions and determine message Ys ─────
  const partList = [...participants.values()].sort((a, b) => a.order - b.order);
  const partX = new Map();
  partList.forEach((p, i) => {
    const centerX = SEQ_CONST.LIFELINE_X_START + (SEQ_CONST.PARTICIPANT_W / 2) + i * SEQ_CONST.LIFELINE_X_GAP;
    partX.set(p.id, centerX);
  });

  // Walk the event stream computing Y per message and tracking activation stacks.
  // Message Y starts just below the header band.
  let curY = SEQ_CONST.MESSAGE_Y_START;
  const messages = []; // { src, tgt, y, style, arrow, label }
  const notes = [];    // { x, y, w, h, text }
  const activations = []; // { partId, startY, endY }
  const fragments = []; // { type, condition, topY, bottomY, minId, maxId, branches: [{ y, label }] }
  const fragmentStack = [];
  const activeStack = new Map(); // partId → array of { startY }

  const partIdsInvolved = (evtIds) => {
    const xs = evtIds.map(id => partX.get(id)).filter(x => x != null);
    if (!xs.length) return null;
    return { min: Math.min(...xs), max: Math.max(...xs) };
  };
  const touchFragments = (evtIds) => {
    if (!fragmentStack.length) return;
    for (const f of fragmentStack) {
      for (const id of evtIds) {
        if (partX.has(id)) {
          if (f.minId == null || partX.get(id) < partX.get(f.minId)) f.minId = id;
          if (f.maxId == null || partX.get(id) > partX.get(f.maxId)) f.maxId = id;
        }
      }
    }
  };

  for (const evt of events) {
    if (evt.kind === 'msg') {
      const y = curY;
      messages.push({ ...evt, y });
      touchFragments([evt.src, evt.tgt]);
      curY += SEQ_CONST.MESSAGE_Y_GAP;
    } else if (evt.kind === 'note') {
      const y = curY;
      const span = partIdsInvolved(evt.targets);
      let nx, nw;
      if (evt.side === 'over') {
        if (evt.targets.length === 1 && span) {
          nx = span.min - SEQ_CONST.NOTE_W / 2;
          nw = SEQ_CONST.NOTE_W;
        } else if (span) {
          nx = span.min - SEQ_CONST.PARTICIPANT_W / 2 - 10;
          nw = (span.max - span.min) + SEQ_CONST.PARTICIPANT_W + 20;
        } else continue;
      } else if (evt.side === 'left of' && span) {
        nx = span.min - SEQ_CONST.PARTICIPANT_W / 2 - SEQ_CONST.NOTE_W - SEQ_CONST.NOTE_GAP;
        nw = SEQ_CONST.NOTE_W;
      } else if (evt.side === 'right of' && span) {
        nx = span.max + SEQ_CONST.PARTICIPANT_W / 2 + SEQ_CONST.NOTE_GAP;
        nw = SEQ_CONST.NOTE_W;
      } else continue;
      notes.push({ x: nx, y: y - SEQ_CONST.NOTE_H / 2 + SEQ_CONST.MESSAGE_Y_GAP / 2, w: nw, h: SEQ_CONST.NOTE_H, text: evt.text });
      touchFragments(evt.targets);
      curY += SEQ_CONST.MESSAGE_Y_GAP;
    } else if (evt.kind === 'activate') {
      if (!activeStack.has(evt.id)) activeStack.set(evt.id, []);
      activeStack.get(evt.id).push({ startY: curY - 6 });
    } else if (evt.kind === 'deactivate') {
      const stack = activeStack.get(evt.id);
      if (stack && stack.length) {
        const a = stack.pop();
        activations.push({ partId: evt.id, startY: a.startY, endY: curY - SEQ_CONST.MESSAGE_Y_GAP + 10 });
      }
    } else if (evt.kind === 'fragStart') {
      fragmentStack.push({
        type: evt.type,
        condition: evt.condition,
        topY: curY - 18,
        branches: [],
        minId: null,
        maxId: null,
      });
    } else if (evt.kind === 'fragElse') {
      const f = fragmentStack[fragmentStack.length - 1];
      if (f) f.branches.push({ y: curY - 10, label: evt.condition || evt.branch });
    } else if (evt.kind === 'fragEnd') {
      const f = fragmentStack.pop();
      if (f) {
        f.bottomY = curY + SEQ_CONST.FRAGMENT_PAD_BOTTOM;
        fragments.push(f);
        curY += 10; // small gap after fragment closes
      }
    }
  }
  // Flush any leftover open activations so they render even if mermaid omitted `deactivate`
  for (const [id, stack] of activeStack) {
    while (stack.length) {
      const a = stack.pop();
      activations.push({ partId: id, startY: a.startY, endY: curY - 6 });
    }
  }

  // Total vertical extent: tallest participant needs to cover every event plus
  // the 48px bottom-header mirror that sits below the lifeline (new default —
  // mirrors the top header at the foot for long interactions).
  const totalHeight = Math.max(curY + 40, SEQ_CONST.MESSAGE_Y_START + 80) + 48;

  // ── Pass 3: materialise elements + links ────────────────────────────────
  const elements = [];
  const links = [];

  // Participants / actors
  for (const p of partList) {
    const centerX = partX.get(p.id);
    const accent = SEQ_ROLE_ACCENT[p.role] || SEQ_ROLE_ACCENT.generic;
    if (p.isActor) {
      const w = SEQ_CONST.ACTOR_W;
      const x = centerX - w / 2;
      elements.push({
        id: p.id,
        position: { x, y: SEQ_CONST.PARTICIPANT_HEADER_Y },
        size: { width: w, height: totalHeight },
        component: {
          type: 'sf.SequenceActor',
          label: p.label,
          role: 'actor',
          accentColor: accent,
        },
      });
    } else {
      const w = SEQ_CONST.PARTICIPANT_W;
      const x = centerX - w / 2;
      elements.push({
        id: p.id,
        position: { x, y: SEQ_CONST.PARTICIPANT_HEADER_Y },
        size: { width: w, height: totalHeight },
        component: {
          type: 'sf.SequenceParticipant',
          label: p.label,
          role: p.role,
          accentColor: accent,
        },
      });
    }
  }

  // Fragments — rendered first (behind messages) via z-order assignment in the shape
  fragments.forEach((f, idx) => {
    const minX = f.minId != null ? partX.get(f.minId) : SEQ_CONST.LIFELINE_X_START + SEQ_CONST.PARTICIPANT_W / 2;
    const maxX = f.maxId != null ? partX.get(f.maxId) : minX + SEQ_CONST.LIFELINE_X_GAP;
    const x = minX - SEQ_CONST.FRAGMENT_PAD_X;
    const y = f.topY;
    const w = (maxX - minX) + SEQ_CONST.FRAGMENT_PAD_X * 2;
    const h = f.bottomY - f.topY;
    elements.push({
      id: `__frag_${idx}`,
      position: { x, y },
      size: { width: w, height: h },
      component: {
        type: 'sf.SequenceFragment',
        label: f.type,
        fragmentType: f.type,
        condition: f.condition,
      },
    });
  });

  // Activation boxes
  activations.forEach((a, idx) => {
    const centerX = partX.get(a.partId);
    if (centerX == null) return;
    const x = centerX - SEQ_CONST.ACTIVATION_W / 2;
    const y = a.startY;
    const h = Math.max(a.endY - a.startY, 20);
    elements.push({
      id: `__act_${idx}`,
      position: { x, y },
      size: { width: SEQ_CONST.ACTIVATION_W, height: h },
      component: { type: 'sf.SequenceActivation', label: '' },
    });
  });

  // Notes — reuse sf.Note for simple inline notes
  notes.forEach((n, idx) => {
    elements.push({
      id: `__note_${idx}`,
      position: { x: n.x, y: n.y },
      size: { width: n.w, height: n.h },
      component: { type: 'sf.Note', label: n.text },
    });
  });

  // Messages → links (positions encoded so buildSequenceLink can anchor on Y)
  for (const m of messages) {
    links.push({
      source: m.src,
      target: m.tgt,
      label: m.label,
      y: m.y,
      style: m.style,    // 'solid' | 'dashed'
      arrow: m.arrow,    // 'solid' | 'open' | 'openAsync' | 'lost'
      twoWay: !!m.twoWay,   // `<<->>`: an arrowhead at the source end too
    });
  }

  return {
    diagramType: 'sequence',
    isSequence: true,
    title,
    elements,
    links,
  };
}

/**
 * Build a JointJS link for a sequence message. Uses `topLeft` anchors with
 * an explicit `dy` so the arrow attaches at the correct Y on both lifelines,
 * regardless of their dynamic heights.
 */
function buildSequenceLink(lk, src, tgt) {
  const strokeColor = '#5E6B7A';
  const strokeWidth = 2;
  const dashed = lk.style === 'dashed';

  // Source marker: just trim the line, except on a two-headed `<<->>` message.
  const sourceMarker = lk.twoWay ? { type: 'path', d: ER_MARKER_D.arrow }
    : { type: 'path', d: 'M 0 0 L -6 0', fill: 'none', stroke: strokeColor, 'stroke-width': 2 };

  // Target marker — open V-head for async / open, filled triangle for sync.
  let targetMarker;
  if (lk.arrow === 'openAsync' || lk.arrow === 'open') {
    targetMarker = { type: 'path', d: ER_MARKER_D.lineArrow, fill: 'none', stroke: strokeColor, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' };
  } else if (lk.arrow === 'lost') {
    // Simple X at the tip to indicate lost message
    targetMarker = { type: 'path', d: 'M -10 -6 L 0 6 M -10 6 L 0 -6', fill: 'none', stroke: strokeColor, 'stroke-width': 2 };
  } else {
    targetMarker = { type: 'path', d: ER_MARKER_D.arrow };
  }

  const srcW = (src.get('size') || {}).width || 140;
  const tgtW = (tgt.get('size') || {}).width || 140;

  const lineAttrs = {
    stroke: strokeColor,
    strokeWidth,
    sourceMarker,
    targetMarker,
  };

  // A self-message (`Alice->>Alice: Think`) had both anchors on one point: a zero-length line with its label on the
  // lifeline (review 2026-10-15, S7-2). It now leaves the lifeline, runs down SELF_LOOP_H and comes back, 40 px right
  // of the axis like a hand-drawn self-message (gotchas-routing.md). Vertices are absolute, so they are placed from
  // the participant's imported position; the next message is MESSAGE_Y_GAP below, which leaves room.
  const self = src === tgt;
  const SELF_LOOP_W = 40, SELF_LOOP_H = 20;
  const axisX = src.position().x + srcW / 2, absY = src.position().y + lk.y;
  const link = new joint.shapes.standard.Link({
    source: {
      id: src.id,
      anchor: { name: 'topLeft', args: { dx: srcW / 2, dy: lk.y } },
    },
    target: {
      id: tgt.id,
      anchor: { name: 'topLeft', args: { dx: tgtW / 2, dy: self ? lk.y + SELF_LOOP_H : lk.y } },
    },
    ...(self ? { vertices: [{ x: axisX + SELF_LOOP_W, y: absY }, { x: axisX + SELF_LOOP_W, y: absY + SELF_LOOP_H }] } : {}),
    connectionPoint: { name: 'anchor' },
    router: { name: 'normal' },
    connector: { name: 'normal' },
    attrs: { line: lineAttrs },
    z: 3000,
  });
  // Dashed lines use `cell.prop('lineStyle')` so the overlay manager can
  // paint dashes without bleeding into marker content on Safari. Use the panel's own "Dashed" value ('8 4' from
  // LINK_LINE_STYLE_OPTS) so the Line Style control matches (a '6 4' reads as a non-match → falls back to Solid).
  if (dashed) link.prop('lineStyle', '8 4');

  if (lk.label) {
    // A self-message's label sits right of its loop, as UML draws it; centred on the loop it covered the line. Labels
    // are centred (migrateLinks), so the shift is half an estimated width of its longest line at 11 px bold.
    const longest = self ? Math.max(...lk.label.split('\n').map((s) => s.length)) : 0;
    link.labels([{
      position: self ? { distance: 0.5, offset: { x: Math.round(longest * 3.3) + 10, y: 0 } } : { distance: 0.5, offset: -10 },
      attrs: {
        text: { text: lk.label, fontSize: 11, fill: 'var(--text-primary)' },
      },
    }]);
  }
  return link;
}

/** ER marker path spec matching js/properties.js definitions. */
function erMarkerPath(name, stroke) {
  const BG = 'var(--bg-canvas, #1A1A1A)';
  switch (name) {
    case 'one':
      return { type: 'path', d: ER_MARKER_D.one, fill: 'none', stroke, 'stroke-width': 2 };
    case 'zeroOne':
      return { type: 'path', d: ER_MARKER_D.zeroOne, fill: BG, stroke, 'stroke-width': 2 };
    case 'many':
      return { type: 'path', d: ER_MARKER_D.many, fill: 'none', stroke, 'stroke-width': 2 };
    case 'oneMany':
      return { type: 'path', d: ER_MARKER_D.oneMany, fill: 'none', stroke, 'stroke-width': 2 };
    case 'zeroMany':
      return { type: 'path', d: ER_MARKER_D.zeroMany, fill: BG, stroke, 'stroke-width': 2 };
    case 'none':
    default:
      return { type: 'path', d: ER_MARKER_D.none, fill: 'none', stroke, 'stroke-width': 2 };
  }
}
