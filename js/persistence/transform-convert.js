// transform-convert.js - a Data 360 batch data transform -> a Diagramforce `flow` diagram (1.28.2). Shared VERBATIM
// with claude-plugin/diagramforce/skills/diagramforce/scripts/transform-convert.js (dev/tests/skill-sync.test.js
// enforces byte-identity), so the app's Load route and the plugin's CLI draw the same diagram from the same GET.
//
// IMPORT-FREE, like every converter shared with the plugin: the app rewrites each of its imports with a `?v=` cache key.
//
// The source is ONE GET, `/services/data/v64.0/ssot/data-transforms/<name>`. Its `definitions[0]` is the transform in
// the STL format CRM Analytics recipes also use, and it carries two layers (measured on the Madrid SDO, 2026-11-30):
//   nodes  - the executable steps: `action` (load, filter, formula, appendV2, join, aggregate, update, outputD360...),
//            `sources` (the node ids feeding it) and `parameters`;
//   ui     - the CANVAS: one entry per card the user sees, with its label, type (LOAD_DATASET, FILTER, TRANSFORM,
//            APPEND, JOIN, AGGREGATE, UPDATE, OUTPUT), top/left position, and for a TRANSFORM card a `graph` naming
//            the formula nodes it groups; plus `connectors` between the cards.
// The diagram draws the canvas layer, so it shows the cards and the layout the author made. A definition with no
// `ui` (one created through the API) falls back to the nodes and their sources, laid out by depth.
//
// Streaming transforms are SQL, and system ones come back as `STL_HIDDEN` with no nodes: both are refused with a
// message, not drawn as an empty canvas.

const W = 210, H = 56;               // the Flow card (js/shapes/flow.js FLOW_W x FLOW_H)
const GAP_X = 90, GAP_Y = 44;        // room between columns for a connector and its jog, and between rows
const Z_EL = 2000, Z_LINK = 1000;

/** Canvas card type -> card class suffix (df.Flow<suffix>). */
const UI_KIND = Object.assign(Object.create(null), {
  LOAD_DATASET: 'DtInput', FILTER: 'DtFilter', TRANSFORM: 'DtTransform', APPEND: 'DtAppend', JOIN: 'DtJoin',
  AGGREGATE: 'DtAggregate', UPDATE: 'DtUpdate', OUTPUT: 'DtOutput',
});
/** Node action -> card class suffix, for a definition with no canvas layer. Any other transformation (bucket,
 *  flatten, split, computeRelative, typeCast...) is a Transform step on the canvas, so it draws as one. */
const ACTION_KIND = Object.assign(Object.create(null), {
  load: 'DtInput', filter: 'DtFilter', sqlFilter: 'DtFilter', formula: 'DtTransform', append: 'DtAppend',
  appendV2: 'DtAppend', join: 'DtJoin', aggregate: 'DtAggregate', update: 'DtUpdate', outputD360: 'DtOutput',
  save: 'DtOutput', writeDataCloudObject: 'DtOutput', updateDataCloudObject: 'DtOutput',
});
const KIND_LABEL = Object.assign(Object.create(null), { DtInput: 'Input', DtFilter: 'Filter', DtTransform: 'Transform',
  DtAppend: 'Append', DtJoin: 'Join', DtAggregate: 'Aggregate', DtUpdate: 'Update', DtOutput: 'Output' });

/** The response (`definitions[0]`), a single `definition`, or a bare definition -> { envelope, def }, or null. */
function split(doc) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return null;
  const isDef = (d) => !!d && typeof d === 'object' && d.nodes && typeof d.nodes === 'object' && !Array.isArray(d.nodes);
  if (Array.isArray(doc.definitions) && doc.definitions.length) return { envelope: doc, def: doc.definitions[0] || {} };
  if (doc.definition && typeof doc.definition === 'object') return { envelope: doc, def: doc.definition };
  if (isDef(doc)) return { envelope: {}, def: doc };
  return null;
}

/**
 * Is this text a data transform GET (or its definition)? Strict, because it runs in the Load dialog's detection chain
 * ahead of the generic Diagramforce describer: it needs the transform's own shape (a BATCH/STREAMING `type` beside
 * `definitions`, or nodes that carry an `action`), and anything with `graph` / `diagramType` falls through.
 */
export function looksLikeDataTransformJson(text) {
  const t = String(text || '').trim();
  if (t[0] !== '{') return false;
  let doc;
  try { doc = JSON.parse(t); } catch { return false; }
  if (!doc || doc.graph || doc.diagramType) return false;
  const s = split(doc);
  if (!s) return false;
  if (/^(BATCH|STREAMING)$/.test(String(doc.type || '')) && (doc.definitions || doc.definition)) return true;
  const nodes = s.def.nodes && typeof s.def.nodes === 'object' ? Object.values(s.def.nodes) : [];
  return nodes.length > 0 && nodes.every((n) => n && typeof n.action === 'string');
}

/** What the paste holds, for the detected line and the toast. Throws a message fit for a toast when it cannot draw. */
export function describeDataTransform(doc) {
  const s = split(doc);
  if (!s) throw new Error('Not a data transform. GET /services/data/v64.0/ssot/data-transforms/<name> returns one.');
  const { envelope, def } = s;
  const label = envelope.label || def.label || envelope.name || def.name || 'Data transform';
  if (String(envelope.type || '').toUpperCase() === 'STREAMING') {
    throw new Error(`${label} is a streaming transform, written in SQL. Diagramforce draws batch transforms.`);
  }
  const nodes = def.nodes && typeof def.nodes === 'object' ? def.nodes : {};
  if (!Object.keys(nodes).length) {
    throw new Error(`${label} has no steps to draw${def.type === 'STL_HIDDEN' ? ': it is a hidden system transform' : ''}.`);
  }
  const uiNodes = def.ui?.nodes && typeof def.ui.nodes === 'object' ? def.ui.nodes : null;
  return { label, name: envelope.name || def.name || '', status: envelope.status || '', cards: uiNodes ? Object.keys(uiNodes).length : Object.keys(nodes).length, steps: Object.keys(nodes).length, canvas: !!uiNodes };
}

// ── Detail rows ──────────────────────────────────────────────────────────────────────────────────────────────────
const str = (v) => (v == null ? '' : String(v));
const list = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
const OP = Object.assign(Object.create(null), {
  EQUAL: '=', NOT_EQUAL: '!=', GREATER_THAN: '>', GREATER_THAN_OR_EQUAL: '>=', GREATER_OR_EQUAL: '>=', LESS_THAN: '<',
  LESS_THAN_OR_EQUAL: '<=', LESS_OR_EQUAL: '<=', IN: 'in', NOT_IN: 'not in', IN_RANGE: 'between', IS_NULL: 'is empty',
  IS_NOT_NULL: 'is not empty', CONTAINS: 'contains', NOT_CONTAINS: 'does not contain', STARTS_WITH: 'starts with',
  ENDS_WITH: 'ends with', MATCHES: 'matches',
});
const UNIT = Object.assign(Object.create(null), { N_DAYS: 'days', N_WEEKS: 'weeks', N_MONTHS: 'months', N_QUARTERS: 'quarters', N_YEARS: 'years' });
function operand(o) {
  if (o && typeof o === 'object') {
    const unit = UNIT[o.type];
    if (unit) return `${o.argument} ${unit}`;
    return [o.argument, o.type].filter((x) => x != null && x !== '').join(' ');
  }
  return typeof o === 'string' ? `'${o}'` : str(o);
}
function condition(e) {
  const op = OP[e?.operator] || str(e?.operator).toLowerCase().replace(/_/g, ' ');
  const ops = list(e?.operands).map(operand);
  if (e?.operator === 'IN_RANGE' && ops.length === 2) return `${e.field} between ${ops[0]} and ${ops[1]}`;
  return [e?.field, op, ops.length > 1 ? `(${ops.join(', ')})` : ops[0]].filter((x) => x != null && x !== '').join(' ');
}
const OBJECT_TYPE = Object.assign(Object.create(null), { dataLakeObject: 'Data lake object', dataModelObject: 'Data model object' });
const objectType = (t) => OBJECT_TYPE[t] || str(t);
const fieldList = (fields) => {
  const f = list(fields).map(str);
  return f.length ? `${f.length}: ${f.slice(0, 8).join(', ')}${f.length > 8 ? ', ...' : ''}` : '';
};

/** One internal node -> its detail rows. Unknown parameters are left out rather than guessed at. */
function rowsFor(node) {
  const p = node?.parameters || {};
  const rows = [];
  const add = (label, value) => { if (value != null && value !== '') rows.push({ label, value: str(value) }); };
  switch (node?.action) {
    case 'load':
      add('Object', p.dataset?.name); add('Object type', objectType(p.dataset?.type)); add('Fields', fieldList(p.fields));
      break;
    case 'filter':
      for (const e of list(p.filterExpressions)) add('Condition', condition(e));
      break;
    case 'sqlFilter':
      add('SQL filter', p.sqlFilterExpression || p.expression);
      break;
    case 'formula':
      for (const f of list(p.fields)) add(f.label || f.name || 'Formula', f.formulaExpression);
      break;
    case 'appendV2': case 'append':
      add('Inputs', list(node.sources).length); add('Fields matched', list(p.fieldMappings).length || '');
      break;
    case 'join': {
      add('Join type', str(p.joinType).toLowerCase().replace(/_/g, ' '));
      const l = list(p.leftKeys), r = list(p.rightKeys);
      add('Keys', l.map((k, i) => `${k} = ${r[i] ?? '?'}`).join(', '));
      add('Right prefix', p.rightQualifier);
      break;
    }
    case 'aggregate':
      add('Group by', list(p.groupings).join(', '));
      for (const a of list(p.aggregations)) add(a.label || a.name || 'Aggregation', `${a.action}(${a.source ?? ''})`);
      break;
    case 'update': {
      const l = list(p.leftKeys), r = list(p.rightKeys);
      add('Keys', l.map((k, i) => `${k} = ${r[i] ?? '?'}`).join(', '));
      const cols = p.updateColumns && typeof p.updateColumns === 'object' ? Object.entries(p.updateColumns) : [];
      add('Updates', cols.map(([k, v]) => `${k} from ${v}`).join(', '));
      break;
    }
    case 'outputD360': case 'save': case 'writeDataCloudObject': case 'updateDataCloudObject':
      add('Object', p.name || p.dataset?.name); add('Object type', objectType(p.type || p.dataset?.type));
      add('Write mode', p.writeMode ? str(p.writeMode).toLowerCase() : '');
      add('Fields mapped', list(p.fieldsMappings).length || '');
      break;
    default:
      add('Step', node?.action);
  }
  return rows;
}

// ── Diagram ──────────────────────────────────────────────────────────────────────────────────────────────────────
/** Dense rank of each value: the canvas puts cards on a grid of `left` and `top`, so their rank is the column/row. */
function ranks(values) {
  const sorted = [...new Set(values)].sort((a, b) => a - b);
  const snapped = [];
  for (const v of sorted) if (!snapped.length || v - snapped[snapped.length - 1] > 24) snapped.push(v);
  return (v) => { let i = 0; while (i + 1 < snapped.length && v - snapped[i + 1] >= -24) i++; return i; };
}

/**
 * The transform as a `flow` diagram: one card per canvas card (df.FlowDt*), a connector per canvas connector, the
 * transform's own facts in a table to the left. Throws (via describeDataTransform) when there is nothing to draw.
 */
export function transformToDiagram(doc, opts = {}) {
  const desc = describeDataTransform(doc);
  const { envelope, def } = split(doc);
  const nodes = def.nodes;
  const uiNodes = def.ui?.nodes && typeof def.ui.nodes === 'object' && Object.keys(def.ui.nodes).length ? def.ui.nodes : null;
  const cards = [];   // { id, kind, label, steps: [internal node], col, row }
  const edges = [];   // [sourceId, targetId]
  let unknownTypes = 0;

  if (uiNodes) {
    for (const [id, u] of Object.entries(uiNodes)) {
      const inner = u?.graph && typeof u.graph === 'object' ? Object.keys(u.graph) : [id];
      const steps = inner.map((k) => nodes[k]).filter(Boolean);
      let kind = UI_KIND[u?.type];
      if (!kind) { kind = ACTION_KIND[steps[0]?.action] || 'DtTransform'; unknownTypes++; }
      cards.push({ id, kind, label: u?.label, steps, left: Number(u?.left) || 0, top: Number(u?.top) || 0 });
    }
    for (const c of list(def.ui.connectors)) if (uiNodes[c?.source] && uiNodes[c?.target]) edges.push([c.source, c.target]);
    const col = ranks(cards.map((c) => c.left)), row = ranks(cards.map((c) => c.top));
    for (const c of cards) { c.col = col(c.left); c.row = row(c.top); }
  } else {
    // No canvas: a card per node, columns by depth from the inputs, rows in the order the definition lists them.
    const depth = new Map();
    const at = (id, seen = new Set()) => {
      if (depth.has(id)) return depth.get(id);
      if (seen.has(id)) return 0;   // a cycle cannot happen in a valid transform; do not recurse forever on a bad one
      seen.add(id);
      const d = Math.max(-1, ...list(nodes[id]?.sources).filter((s) => nodes[s]).map((s) => at(s, seen))) + 1;
      depth.set(id, d);
      return d;
    };
    const perCol = new Map();
    for (const [id, n] of Object.entries(nodes)) {
      const c = at(id);
      const r = perCol.get(c) || 0; perCol.set(c, r + 1);
      cards.push({ id, kind: ACTION_KIND[n.action] || 'DtTransform', label: '', steps: [n], col: c, row: r });
      for (const s of list(n.sources)) if (nodes[s]) edges.push([s, id]);
    }
  }

  const X0 = 40, Y0 = 40;
  const pos = (c) => ({ x: X0 + c.col * (W + GAP_X), y: Y0 + c.row * (H + GAP_Y) });
  const cells = [];
  const byId = new Map();
  for (const c of cards) {
    const details = c.steps.flatMap(rowsFor);
    const object = c.kind === 'DtInput' ? c.steps[0]?.parameters?.dataset?.name
      : c.kind === 'DtOutput' ? (c.steps[0]?.parameters?.name || c.steps[0]?.parameters?.dataset?.name) : null;
    const cell = { id: c.id, type: `df.Flow${c.kind}`, position: pos(c), size: { width: W, height: H }, z: Z_EL,
      name: str(c.label).trim() || KIND_LABEL[c.kind], apiName: c.id };
    if (object) cell.object = str(object);
    if (details.length) cell.details = details;
    cells.push(cell);
    byId.set(c.id, cell);
  }
  // Left to right, as on the transform canvas: out of a card's right side, into the next one's left. The router draws
  // the jog when the two sit in different rows. A connector back to an earlier column (no canvas makes one, but a bad
  // definition could) leaves the bottom and enters the top instead of crossing the card it came from.
  let li = 0;
  for (const [a, b] of edges) {
    const pa = byId.get(a).position, pb = byId.get(b).position;
    const forward = pb.x > pa.x;
    cells.push({ id: `lnk_${++li}`, type: 'standard.Link', z: Z_LINK,
      source: { id: a, port: forward ? 'port-right' : 'port-bottom' }, target: { id: b, port: forward ? 'port-left' : 'port-top' } });
  }

  // The transform's own facts, in a key/value table left of the first column (the Flow converter's __flowmeta pattern).
  const meta = [
    ['Label', desc.label], ['API Name', desc.name], ['Type', 'Batch data transform'], ['Status', str(envelope.status).toLowerCase()],
    ['Last run', [envelope.lastRunDate ? str(envelope.lastRunDate).slice(0, 10) : '', envelope.lastRunStatus && envelope.lastRunStatus !== 'NONE' ? str(envelope.lastRunStatus).toLowerCase() : ''].filter(Boolean).join(', ')],
    ['Description', envelope.description ? str(envelope.description).replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&') : ''],
  ].filter(([, v]) => v);
  if (meta.length) {
    const TABLE_W = 360;
    cells.push({ id: '__transformmeta', type: 'df.Table', position: { x: X0 - TABLE_W - GAP_X, y: Y0 }, size: { width: TABLE_W, height: 26 + meta.length * 28 },
      z: 2300, tableLabel: desc.label, rows: meta, highlightFirstRow: false, highlightFirstCol: true, plainCells: true });
  }

  const diagram = { version: 1, appVersion: opts.appVersion || '1', title: opts.title || desc.label, diagramType: 'flow', graph: { cells } };
  const count = (k) => cards.filter((c) => c.kind === k).length;
  return {
    diagram,
    stats: { cards: cards.length, links: li, inputs: count('DtInput'), outputs: count('DtOutput'), canvas: !!uiNodes, unknownTypes },
  };
}
