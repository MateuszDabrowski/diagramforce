// metric-lineage.js - a Data 360 semantic model's METRICS as lineage (1.30.0; owner, 2026-12-06: "go with six first",
// the calculated fields and metrics the model ERD leaves out). Pure and import-free: the app (objects-import.js) and the
// Claude plugin (scripts/metrics-to-diagramforce.mjs) share this file byte for byte.
//
// What a metric is in the model GET (`/ssot/semantic/models/<apiName>`, measured on the demo org 2026-12-06): every
// metric names a calculated field as its measurement (all 25 in C360, all 171 in Marketing Intelligence), a calculated
// field reads object fields (`[Email_Engagement].[Engagement_Date_Time]`) and other calculated fields (`[Email_Sends_clc]`),
// and a constant one (`1`, 20 of C360's 56) says what it counts in its `filters` (`Email_Engagement.Engagement_Channel_Action
// Equals BOUNCE`). So a metric is a chain: object fields -> calculated fields -> metric, at most four calculated fields
// deep (median two). Drawn as a Data Mapping: an Objects layer (a card per object with the fields the chain reads), a
// layer per step of calculated fields (one card each, a field left of everything built on it), and a Metrics layer;
// each line a Formula carrying the calculated field's expression or the filter, a metric's own line Standard.

const SOURCE_COLOR = '#1D73C9', CALC_COLOR = '#A06F03', METRIC_COLOR = '#008B46';
const CARD_W = 300, ZONE_PAD = 48, ZONE_W = CARD_W + 2 * ZONE_PAD, PITCH = ZONE_W + 160;
const HEADER_H = 32, ROW_H = 22, CARD_PAD = 18, CARD_GAP = 36;
const rgba05 = (hex) => { const n = parseInt(hex.slice(1), 16); return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},0.05)`; };
const ENTITY = Object.assign(Object.create(null), { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" });
/** The API returns expressions HTML-escaped (`&#39;day&#39;`, `&quot;EMAIL&quot;`). */
export const unescapeExpression = (s) => String(s || '').replace(/&(#\d+|#x[0-9a-f]+|amp|lt|gt|quot|apos);/gi, (m, e) => {
  if (e[0] !== '#') return ENTITY[e.toLowerCase()] ?? m;
  const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return Number.isFinite(n) ? String.fromCodePoint(n) : m;
});
const OPERATOR = Object.assign(Object.create(null), { Equals: '=', DoesNotEquals: '!=', GreaterThan: '>', GreaterThanOrEquals: '>=',
  LessThan: '<', LessThanOrEquals: '<=', IsNull: 'is null', IsNotNull: 'is not null', In: 'in', NotIn: 'not in', Contains: 'contains',
  StartsWith: 'starts with', EndsWith: 'ends with' });

export const isSemanticModelDoc = (doc) => !!doc && typeof doc === 'object' && Array.isArray(doc.semanticDataObjects)
  && Array.isArray(doc.semanticRelationships);

/** The model's calculated fields by API name, dimensions and measurements together. */
const calculatedFields = (m) => new Map([...(m.semanticCalculatedDimensions || []), ...(m.semanticCalculatedMeasurements || [])]
  .filter((c) => c && c.apiName).map((c) => [c.apiName, c]));

/** A filter as the line says it: "where Engagement_Channel_Action = 'BOUNCE'". */
function filterText(f, field) {
  const op = OPERATOR[f.operator] || String(f.operator || '').toLowerCase();
  const vals = f.value != null && f.value !== '' ? `'${f.value}'` : Array.isArray(f.values) && f.values.length ? `(${f.values.map((v) => `'${v}'`).join(', ')})` : '';
  return `where ${field} ${op}${vals ? ` ${vals}` : ''}`;
}

/** What one calculated field reads: object fields ({ obj, field, rule }) and calculated fields ({ calc, rule }). */
function readsOf(c, calcs) {
  const expr = unescapeExpression(c.expression).trim();
  const fields = [], subs = [];
  for (const x of expr.matchAll(/\[([^\]]+)\]\.\[([^\]]+)\]/g)) fields.push({ obj: x[1], field: x[2], rule: expr });
  const rest = expr.replace(/\[[^\]]+\]\.\[[^\]]+\]/g, '');
  for (const x of rest.matchAll(/\[([^\]]+)\]/g)) if (calcs.has(x[1]) && x[1] !== c.apiName) subs.push({ calc: x[1], rule: expr });
  for (const f of c.filters || []) {
    const name = String(f?.fieldName || '');
    const dot = name.indexOf('.');
    if (dot > 0) fields.push({ obj: name.slice(0, dot), field: name.slice(dot + 1), rule: filterText(f, name.slice(dot + 1)) });
    else if (calcs.has(name) && name !== c.apiName) subs.push({ calc: name, rule: filterText(f, name) });
  }
  const seen = new Set();
  const once = (k) => (seen.has(k) ? false : (seen.add(k), true));
  return { expr, fields: fields.filter((f) => once(`f|${f.obj}|${f.field}|${f.rule}`)), subs: subs.filter((s) => once(`c|${s.calc}|${s.rule}`)) };
}

/** A metric's measurement: { calc } (a calculated field) or { obj, field } (a table field), or null. */
function measureOf(x) {
  const r = x?.measurementReference || {};
  if (r.calculatedFieldApiName) return { calc: r.calculatedFieldApiName };
  const t = r.tableFieldReference;
  return t?.tableApiName && t?.fieldApiName ? { obj: t.tableApiName, field: t.fieldApiName } : null;
}

/** The metrics the picker offers: [{ apiName, label, steps }] in the model's order, `steps` how many calculated fields
 *  deep its chain goes (0 for a metric on a table field). Metrics without a readable measurement are left out. */
export function semanticMetricList(m) {
  const calcs = calculatedFields(m);
  const height = new Map();
  const h = (n, path = new Set()) => {
    if (height.has(n)) return height.get(n);
    if (path.has(n)) return 1;   // a cycle: the API should not allow one, and it must not hang the picker
    path.add(n);
    const v = 1 + Math.max(0, ...readsOf(calcs.get(n), calcs).subs.map((s) => h(s.calc, path)));
    path.delete(n);
    height.set(n, v);
    return v;
  };
  return (m.semanticMetrics || []).filter((x) => x?.apiName).flatMap((x) => {
    const r = measureOf(x);
    if (!r || (r.calc && !calcs.has(r.calc))) return [];
    return [{ apiName: x.apiName, label: x.label || x.apiName, steps: r.calc ? h(r.calc) : 0 }];
  });
}

/**
 * The picked metrics' lineage as a Data Mapping. `metrics` lists metric API names (default: every metric).
 * Returns { diagram, stats: { metrics, calcs, steps, objects, fields, lines, unread } } or { error }; `unread` counts the
 * calculated fields that read nothing the model names (a constant with no filter).
 */
export function buildMetricLineage(m, { metrics: want = null, appVersion = '', title = null } = {}) {
  if (!isSemanticModelDoc(m)) return { error: 'That is not a semantic model response.' };
  const calcs = calculatedFields(m);
  const listed = new Set(semanticMetricList(m).map((x) => x.apiName));
  const picked = (m.semanticMetrics || []).filter((x) => listed.has(x.apiName) && (!want || want.includes(x.apiName)));
  if (!picked.length) return { error: 'No metric to draw: pick at least one.' };
  const labelOf = new Map();
  for (const o of m.semanticDataObjects || []) {
    labelOf.set(o.apiName, o.label || o.apiName);
    for (const f of [...(o.semanticDimensions || []), ...(o.semanticMeasurements || [])]) labelOf.set(`${o.apiName}.${f.apiName}`, f.label || f.apiName);
  }
  for (const v of m.semanticLogicalViews || []) if (!labelOf.has(v.apiName)) labelOf.set(v.apiName, `${v.label || v.apiName} (view)`);

  // The chain: every calculated field the picked metrics reach, with its step (1 reads only object fields; a field
  // built on others is one step right of the rightmost it reads), in the order the metrics reach them.
  const reads = new Map(), order = [];
  const visit = (n, path = new Set()) => {
    if (reads.has(n) || path.has(n) || !calcs.has(n)) return;
    path.add(n);
    const r = readsOf(calcs.get(n), calcs);
    reads.set(n, r);
    for (const s of r.subs) visit(s.calc, path);
    order.push(n);
    path.delete(n);
  };
  for (const x of picked) { const r = measureOf(x); if (r.calc) visit(r.calc); }
  const step = new Map();
  for (const n of order) step.set(n, 1 + Math.max(0, ...reads.get(n).subs.filter((s) => step.has(s.calc)).map((s) => step.get(s.calc))));
  const steps = Math.max(0, ...step.values());

  // The object fields the chain reads, per object, in the order first read.
  const sources = new Map();
  const addSource = (obj, field) => { if (!sources.has(obj)) sources.set(obj, []); if (!sources.get(obj).includes(field)) sources.get(obj).push(field); };
  for (const n of order) for (const f of reads.get(n).fields) addSource(f.obj, f.field);
  for (const x of picked) { const r = measureOf(x); if (r.obj) addSource(r.obj, r.field); }

  const cells = [];
  const fid = new Map();
  let fids = 0;
  const card = (id, name, rows, x, y, color, parent) => {
    const fields = rows.map((r) => { const f = `m${++fids}`; fid.set(`${id}\u0000${r.key}`, f); return { label: r.label, apiName: r.api, type: r.type, keyType: null, length: null, required: false, deprecated: false, fid: f }; });
    const height = HEADER_H + Math.max(1, fields.length) * ROW_H + CARD_PAD;
    cells.push({ id, type: 'sf.DataObject', position: { x, y }, size: { width: CARD_W, height }, z: 2000, objectName: name, headerColor: color,
      attrs: { headerLabel: { text: name }, header: { fill: color }, headerCover: { fill: color } }, fields, showLabels: false, showFieldLengths: false, keyFieldsOnly: false, parent });
    return height;
  };
  const zone = (id, label, x, height, color, embeds) => cells.unshift({ id, type: 'sf.Zone', position: { x, y: 0 }, size: { width: ZONE_W, height }, z: 0,
    embeds, attrs: { body: { fill: rgba05(color), stroke: color }, label: { text: label, fill: color } } });

  // Objects: a card per object, stacked.
  const objectCard = new Map();
  let y = ZONE_PAD;
  [...sources].forEach(([obj, fields], i) => {
    const id = `obj-${i + 1}`;
    objectCard.set(obj, id);
    y += card(id, labelOf.get(obj) || obj, fields.map((f) => ({ key: f, label: labelOf.get(`${obj}.${f}`) || f, api: f, type: '' })), ZONE_PAD, y, SOURCE_COLOR, 'zone-objects') + CARD_GAP;
  });
  if (sources.size) zone('zone-objects', 'Objects', 0, y - CARD_GAP + ZONE_PAD, SOURCE_COLOR, [...objectCard.values()]);
  const col0 = sources.size ? 1 : 0;

  // Calculated fields: one card per step.
  const calcType = (c) => (c.aggregationType ? `Measure (${c.aggregationType})` : 'Dimension');
  for (let s = 1; s <= steps; s++) {
    const names = order.filter((n) => step.get(n) === s);
    const x = (col0 + s - 1) * PITCH;
    const h = card(`calc-${s}`, 'Calculated fields', names.map((n) => ({ key: n, label: calcs.get(n).label || n, api: n, type: calcType(calcs.get(n)) })),
      x + ZONE_PAD, ZONE_PAD, CALC_COLOR, `zone-calc-${s}`);
    zone(`zone-calc-${s}`, steps > 1 ? `Calculated fields, step ${s}` : 'Calculated fields', x, h + 2 * ZONE_PAD, CALC_COLOR, [`calc-${s}`]);
  }
  // Metrics: one card.
  const mx = (col0 + steps) * PITCH;
  const mh = card('metrics', 'Metrics', picked.map((x) => ({ key: x.apiName, label: x.label || x.apiName, api: x.apiName, type: x.aggregationType && x.aggregationType !== 'UserAgg' ? `Metric (${x.aggregationType})` : 'Metric' })),
    mx + ZONE_PAD, ZONE_PAD, METRIC_COLOR, 'zone-metrics');
  zone('zone-metrics', 'Metrics', mx, mh + 2 * ZONE_PAD, METRIC_COLOR, ['metrics']);

  // Lines: into each calculated field from what it reads (its expression, or the filter), into each metric from its
  // measurement.
  let lines = 0;
  const line = (sCard, sKey, tCard, tKey, rule) => {
    const s = fid.get(`${sCard}\u0000${sKey}`), t = fid.get(`${tCard}\u0000${tKey}`);
    if (!s || !t) return;
    cells.push({ id: `map-${++lines}`, type: 'standard.Link', z: 3000, source: { id: sCard, port: `field-right-${s}` }, target: { id: tCard, port: `field-left-${t}` },
      linkKind: 'mapping', mappingType: rule ? 'Formula' : 'Standard', ...(rule ? { expressionRule: rule } : {}) });
  };
  let unread = 0;
  for (const n of order) {
    const r = reads.get(n), into = `calc-${step.get(n)}`;
    if (!r.fields.length && !r.subs.length) unread++;
    for (const f of r.fields) line(objectCard.get(f.obj), f.field, into, n, f.rule);
    for (const s of r.subs) line(`calc-${step.get(s.calc)}`, s.calc, into, n, s.rule);
  }
  for (const x of picked) {
    const r = measureOf(x);
    if (r.calc) line(`calc-${step.get(r.calc)}`, r.calc, 'metrics', x.apiName, null);
    else line(objectCard.get(r.obj), r.field, 'metrics', x.apiName, null);
  }
  const name = title || `${m.label || m.apiName || 'Semantic model'} metrics`;
  return {
    diagram: { version: 1, appVersion, title: name, diagramType: 'datamapping', graph: { cells } },
    stats: { metrics: picked.length, calcs: order.length, steps, objects: sources.size, fields: [...sources.values()].reduce((n, f) => n + f.length, 0), lines, unread },
  };
}
