// Diagram-schema leaf — ZERO-dependency, no DOM, no JointJS. The single source of truth for what the loader accepts,
// plus a PURE validator the dev CLI runs (dev/scripts/validate-diagram.mjs) so an LLM-authored diagram can be checked
// BEFORE it ships, surfacing the failures the app heals/drops silently on load. json-pipeline.js imports the
// ALLOWED_CELL_TYPES + MAX_CELL_COUNT from here so the app and the validator can never drift. The validator REPORTS;
// it never reconstructs (the loader already rebuilds ports / re-routes / re-lays-out on load).

// Cap mirrored from the loader (sanitizeGraphJSON throws above this).
export const MAX_CELL_COUNT = 2000;

// ── Props that render only through attrs (owner call, 2026-09-25) ────────────────────────────────────────────────
// Several shapes carry a top-level prop that DESCRIBES the look (`headerColor`, `lineStyle`, `eventType`, ...) while
// the view draws only the matching `attrs`. The stencil and the properties panel write both, so anything made in the
// app agrees with itself; JSON written by a converter, an LLM or the spec's own examples often set only the prop, and
// rendered the class default. One table, three readers: the loader applies an authored prop to attrs it finds still
// at their class default (js/canvas/migration.js), the validator warns when an authored prop and authored attrs
// DISAGREE (below), and the panel and stencil take their values from the same tables. Lookup tables are
// prototype-free: they are indexed by values out of user JSON.
const table = (o) => Object.assign(Object.create(null), o);
export const DASH_BY_LINE_STYLE = table({ solid: 'none', dashed: '12 6', dotted: '0 6', breaks: '16 8' });
/** A Legend line key's dashes (1.30.0): the connectors' own, as the key explains connectors. */
export const LEGEND_DASH = table({ solid: 'none', dashed: '8 4', dotted: '2 4' });
export const BRACKET_PATHS = table({
  right: 'M calc(w) 0 Q calc(w - 12) 0 calc(w - 12) calc(0.25 * h) L calc(w - 12) calc(0.45 * h) Q calc(w - 12) calc(0.5 * h) calc(w - 16) calc(0.5 * h) Q calc(w - 12) calc(0.5 * h) calc(w - 12) calc(0.55 * h) L calc(w - 12) calc(0.75 * h) Q calc(w - 12) calc(h) calc(w) calc(h)',
  left: 'M 0 0 Q 12 0 12 calc(0.25 * h) L 12 calc(0.45 * h) Q 12 calc(0.5 * h) 16 calc(0.5 * h) Q 12 calc(0.5 * h) 12 calc(0.55 * h) L 12 calc(0.75 * h) Q 12 calc(h) 0 calc(h)',
});
export const BRACKET_LABEL_X = table({ right: 0, left: 18 });
// A process Decision's outline (1.30.1; owner, 2026-12-11, "option 3"): the diamond, or Mermaid's hexagon (`{{ }}`)
// for a long question. A diamond holds text only in its middle - a two-line question at 16 px needed 320 x 120 - and
// a hexagon holds it in about 248 x 64. Its tips are a quarter of its height, as Mermaid draws them; JointJS 4 reads
// a calc() nested in a calc(), so the path follows any resize. The text runs between the tips, 8 px clear of each.
export const DECISION_SHAPES = table({
  diamond: { d: 'M calc(0.5 * w) 0 L calc(w) calc(0.5 * h) L calc(0.5 * w) calc(h) L 0 calc(0.5 * h) Z', wrap: 'calc(0.6 * w - 8)' },
  hexagon: {
    d: 'M 0 calc(0.5 * h) L calc(0.25 * h) 0 L calc(w - calc(0.25 * h)) 0 L calc(w) calc(0.5 * h) L calc(w - calc(0.25 * h)) calc(h) L calc(0.25 * h) calc(h) Z',
    wrap: 'calc(w - calc(0.5 * h + 16))',
  },
});
// `external` was #F6B355 (1.75:1 on the light canvas); the palette's amber clears 3:1 on both.
// `external` is the brand amber #F6B355 (owner call 2026-10-08): the role colour fills only the participant's ACCENT
// BAR, a shape, and shapes keep the brand amber; the Mermaid import already used it, so the stencil now matches.
export const SEQ_ROLE_ACCENT = table({ generic: '#8A9099', salesforce: '#2E844A', api: '#1D73C9', external: '#F6B355', actor: '#8A9099' });
export const BPMN_EVENT_STYLE = table({
  start:        { 'body/fill': '#DCF1E2', 'body/stroke': '#008B46', 'body/strokeWidth': 1.5, 'innerRing/stroke': 'none', 'icon/fill': '#008B46' },
  intermediate: { 'body/fill': '#FDF1DC', 'body/stroke': '#A06F03', 'body/strokeWidth': 1.5, 'innerRing/stroke': '#A06F03', 'innerRing/strokeWidth': 1.5, 'icon/fill': '#A06F03' },
  end:          { 'body/fill': '#F9E3E5', 'body/stroke': '#DA4E55', 'body/strokeWidth': 4, 'innerRing/stroke': 'none', 'icon/fill': '#DA4E55' },
});
export const BPMN_GATEWAY_GLYPH = table({ exclusive: '×', parallel: '+', inclusive: '○', event: '◇' });

// Per type: each rule names its prop, the prop's class default (a prop AT its default was not authored - except
// where `always` says the default is itself a look worth applying), the attrs it wants, and the attr values that
// mean "untouched" (the class defaults; `undefined` always counts). Keep `dflt` / `untouched` equal to the shape
// classes' own defaults - dev/tests/e2e/prop-attrs.spec.js reads them off the live classes and fails on drift.
export const PROP_ATTR_RULES = table({
  'sf.DataObject': [
    { prop: 'objectName', dflt: 'Object', want: (v) => ({ 'headerLabel/text': v }), untouched: { 'headerLabel/text': ['Object'] } },
    { prop: 'headerColor', dflt: '#1D73C9', want: (v) => ({ 'header/fill': v, 'headerCover/fill': v }),
      untouched: { 'header/fill': ['#1D73C9'], 'headerCover/fill': ['#1D73C9'] } },
  ],
  'sf.Line': [
    { prop: 'lineStyle', dflt: 'solid', values: Object.keys(DASH_BY_LINE_STYLE),
      want: (v) => ({ 'line/strokeDasharray': DASH_BY_LINE_STYLE[v] }), untouched: { 'line/strokeDasharray': ['none'] } },
  ],
  // 1.30.0: a Legend key for a line style - a connector's own dashes, not sf.Line's.
  'df.Legend': [
    { prop: 'keyKind', dflt: 'swatch', values: ['swatch', 'line'],
      want: (v) => (v === 'line' ? { 'swatch/display': 'none', 'keyLine/display': 'block', 'label/x': 38 } : null),
      untouched: { 'swatch/display': [], 'keyLine/display': ['none'], 'label/x': [28] } },
    { prop: 'lineStyle', dflt: 'solid', values: Object.keys(LEGEND_DASH),
      want: (v) => ({ 'keyLine/strokeDasharray': LEGEND_DASH[v] }), untouched: { 'keyLine/strokeDasharray': ['none'] } },
    { prop: 'keyArrow', dflt: false, values: [true, false],
      want: (v) => (v ? { 'keyArrow/display': 'block' } : null), untouched: { 'keyArrow/display': ['none'] } },
  ],
  'sf.Annotation': [
    { prop: 'bracketSide', dflt: 'right', values: Object.keys(BRACKET_PATHS),
      want: (v) => ({ 'bracket/d': BRACKET_PATHS[v], 'label/x': BRACKET_LABEL_X[v] }),
      untouched: { 'bracket/d': [BRACKET_PATHS.right], 'label/x': [0] } },
  ],
  // Two rules for one prop: the outline and the text width each apply on their own, so an authored wrap width (the
  // site's decisions carry `calc(0.62 * w)`) keeps the text where the author put it but cannot stop the hexagon.
  'sf.FlowDecision': [
    { prop: 'decisionShape', dflt: 'diamond', values: Object.keys(DECISION_SHAPES),
      want: (v) => ({ 'body/d': DECISION_SHAPES[v].d }), untouched: { 'body/d': [DECISION_SHAPES.diamond.d] } },
    { prop: 'decisionShape', dflt: 'diamond', values: Object.keys(DECISION_SHAPES),
      want: (v) => ({ 'label/textWrap/width': DECISION_SHAPES[v].wrap }), untouched: { 'label/textWrap/width': [DECISION_SHAPES.diamond.wrap] } },
  ],
  'sf.SequenceParticipant': [
    { prop: 'participantRole', dflt: 'generic', values: Object.keys(SEQ_ROLE_ACCENT),
      want: (v) => ({ 'headerAccent/fill': SEQ_ROLE_ACCENT[v], 'headerBottomAccent/fill': SEQ_ROLE_ACCENT[v] }),
      untouched: { 'headerAccent/fill': ['var(--color-primary)'], 'headerBottomAccent/fill': ['var(--color-primary)'] } },
  ],
  'sf.SequenceFragment': [
    { prop: 'fragmentLabel', dflt: 'loop', want: (v) => ({ 'titleText/text': v }), untouched: { 'titleText/text': ['loop'] } },
    { prop: 'condition', dflt: '', want: (v) => ({ 'conditionText/text': `[${v}]` }), untouched: { 'conditionText/text': [''] } },
    { prop: 'fragmentType', dflt: 'standard', values: ['standard', 'alternative'],
      want: (v, get) => (v === 'alternative' ? {
        'dividerLine/visibility': 'visible', 'elseText/visibility': 'visible',
        'elseText/text': get('elseCondition') ? `[${get('elseCondition')}]` : '[else]',
      } : null),
      untouched: { 'dividerLine/visibility': ['hidden'], 'elseText/visibility': ['hidden'], 'elseText/text': [''] } },
  ],
  // `always`: the class's own default look (white body, black ring) is no event type at all, so even the default
  // `start` is applied - otherwise every hand-written start event renders as neither start nor anything else.
  'sf.BpmnEvent': [
    { prop: 'eventType', dflt: 'start', always: true, values: Object.keys(BPMN_EVENT_STYLE),
      want: (v) => BPMN_EVENT_STYLE[v],
      untouched: { 'body/fill': ['#FFFFFF'], 'body/stroke': ['#222222'], 'body/strokeWidth': [1.5], 'innerRing/stroke': ['none'],
        'innerRing/strokeWidth': [1], 'icon/fill': ['#222222'] } },
  ],
  // `always` for the same reason, from the other side: a BLANK glyph is never a look anyone chose (the stencil and
  // the panel always set one), so even the default `exclusive` fills an empty marker.
  'sf.BpmnGateway': [
    { prop: 'gatewayType', dflt: 'exclusive', always: true, values: Object.keys(BPMN_GATEWAY_GLYPH),
      want: (v) => ({ 'marker/text': BPMN_GATEWAY_GLYPH[v] }), untouched: { 'marker/text': [BPMN_GATEWAY_GLYPH.exclusive, ''] } },
  ],
});

/**
 * What a cell's authored props mean for its attrs. Pure: `get(prop)` and `getAttr('a/b')` read either a live JointJS
 * cell (class defaults merged in) or plain JSON (absent = undefined), so the loader and the validator share it.
 * Returns `{ patches, conflicts, unknown }`: `patches` are attr writes for props whose target attrs are all still
 * untouched; `conflicts` name an authored prop whose authored attr says something else (the attr renders, so the
 * loader leaves it); `unknown` names a prop value the table does not know (nothing to apply).
 */
export function propAttrPlan(type, get, getAttr) {
  const patches = {}, conflicts = [], unknown = [];
  for (const r of PROP_ATTR_RULES[type] || []) {
    const v = get(r.prop);
    if (v === undefined || v === null || (!r.always && v === r.dflt)) continue;
    if (r.values && !r.values.includes(v)) {
      // Once per prop: a prop with two rules (sf.FlowDecision) would otherwise be reported twice.
      if (!unknown.some((u) => u.prop === r.prop)) unknown.push({ prop: r.prop, value: v, values: r.values });
      continue;
    }
    const want = r.want(v, get);
    if (!want) continue;
    const mine = {}, clash = [];
    for (const [path, value] of Object.entries(want)) {
      const cur = getAttr(path);
      if (cur === value) continue;
      if (cur === undefined || (r.untouched[path] || []).includes(cur)) mine[path] = value;
      else clash.push({ path, cur, value });
    }
    // All or nothing per prop: half-applying a look (a red cover over a blue header) is worse than either.
    if (clash.length) conflicts.push({ prop: r.prop, value: v, clash });
    else Object.assign(patches, mine);
  }
  return { patches, conflicts, unknown };
}

// Every cell `type` the app will render. A cell with any other type is SILENTLY DROPPED on load (a deliberate
// security choice - a noisy error would let an attacker probe the allowlist), which is exactly the one failure an
// author can't see without this validator.
export const ALLOWED_CELL_TYPES = new Set([
  // Architecture
  'sf.SimpleNode', 'sf.Container', 'sf.Zone', 'sf.TextLabel', 'sf.Note',
  'sf.Annotation', 'sf.Image', 'sf.Link', 'sf.Line', 'sf.Task',
  // BPMN / Process
  'sf.BpmnEvent', 'sf.BpmnTask', 'sf.BpmnGateway', 'sf.BpmnSubprocess',
  'sf.BpmnLoop', 'sf.BpmnPool', 'sf.BpmnDataObject',
  // Flow
  'sf.FlowProcess', 'sf.FlowDecision', 'sf.FlowTerminator', 'sf.FlowDatabase',
  'sf.FlowDocument', 'sf.FlowIO', 'sf.FlowPredefined', 'sf.FlowOffPage',
  // Data Model
  'sf.DataObject',
  // Org Chart
  'sf.OrgPerson',
  // sf.TaskGroup (RACI section grouper, registered in shapes.js since v1.15) was MISSING from the loader allowlist,
  // so a saved org diagram containing one had that cell silently dropped on load. Added here (the loader imports this
  // set) to close that gap - the allowlist's own contract is to mirror the shapes registered in shapes.js.
  'sf.TaskGroup',
  // Gantt
  'sf.GanttTask', 'sf.GanttMilestone', 'sf.GanttMarker', 'sf.GanttTimeline',
  'sf.GanttGroup',
  // Sequence
  'sf.SequenceParticipant', 'sf.SequenceActor', 'sf.SequenceActivation',
  'sf.SequenceFragment',
  // Flow (Salesforce Flow elements; net-new df.* — distinct from the legacy sf.Flow* flowchart family above)
  'df.FlowStart', 'df.FlowEnd', 'df.FlowScreen', 'df.FlowAction', 'df.FlowSubflow',
  'df.FlowSendToFlow', 'df.FlowSendEmail', 'df.FlowSendSms', 'df.FlowSendWhatsApp',
  'df.FlowSendToData360', 'df.FlowSendMobileApp', 'df.FlowSendMobileInApp', 'df.FlowForwardToBot',
  'df.FlowRunAgent', 'df.FlowCreateCampaignMember', 'df.FlowCreateTask', 'df.FlowExit',
  'df.FlowApex', 'df.FlowNotifyUser', 'df.FlowAssignToUser', 'df.FlowAssignToQueue', 'df.FlowNotifyAssignedUser',
  'df.FlowAssignment', 'df.FlowDecision', 'df.FlowLoop', 'df.FlowTransform', 'df.FlowPathExperiment',
  'df.FlowSplitByDate', 'df.FlowSplitByFieldValue', 'df.FlowPersonalizePaths',
  'df.FlowCollectionSort', 'df.FlowCollectionFilter',
  'df.FlowWait', 'df.FlowWaitUntilDate', 'df.FlowWaitUntilEvent', 'df.FlowWaitForConditions',
  'df.FlowEinsteinDecision', 'df.FlowDetermineCrmRecord',
  'df.FlowGetRecords', 'df.FlowCreateRecords', 'df.FlowUpdateRecords', 'df.FlowDeleteRecords',
  'df.FlowRollback',
  'df.FlowStage',
  'df.FlowPlaceholder',
  // Data 360 batch transform nodes (1.28.2), on the Flow canvas
  'df.FlowDtInput', 'df.FlowDtFilter', 'df.FlowDtTransform', 'df.FlowDtAppend', 'df.FlowDtJoin', 'df.FlowDtAggregate', 'df.FlowDtUpdate', 'df.FlowDtOutput',
  // Generic (df.* net-new shapes; sf.* legacy kept for save back-compat)
  'df.Pill', 'df.Legend', 'df.Table', 'df.Placeholder', 'df.Venn',
  // JointJS link
  'standard.Link',
]);

const VALID_DIAGRAM_TYPES = new Set(['architecture', 'process', 'datamodel', 'datamapping', 'org', 'gantt', 'sequence', 'flow']);
// Aliases the loader normalises (kept lenient).
const DIAGRAM_TYPE_ALIASES = Object.assign(Object.create(null), { data: 'datamodel', datamodel: 'datamodel', organisation: 'org', organization: 'org', mapping: 'datamapping', salesforceflow: 'flow', flowbuilder: 'flow', sfflow: 'flow' });

/** The diagram type(s) a TYPE-SPECIFIC shape belongs to. Cross-type generics (Note/TextLabel/Line/Image/Pill/Legend/
 *  Table/Link/Container/Zone/SimpleNode/Annotation/Task) return null - they're valid anywhere, so no warning. */
export function shapeHomeTypes(cellType) {
  if (typeof cellType !== 'string') return null;
  if (cellType.startsWith('sf.Bpmn') || cellType.startsWith('sf.Flow')) return ['process'];
  if (cellType.startsWith('df.Flow')) return ['flow'];   // net-new Salesforce Flow elements (distinct namespace from sf.Flow*)
  if (cellType === 'sf.DataObject') return ['datamodel', 'datamapping'];
  if (cellType === 'sf.OrgPerson') return ['org'];
  if (cellType.startsWith('sf.Gantt')) return ['gantt'];
  if (cellType.startsWith('sf.Sequence')) return ['sequence'];
  return null;
}

const isLink = (c) => c && typeof c === 'object' && c.source != null && c.target != null;

/**
 * Validate ONE diagram envelope. Pure - no I/O, no DOM. Reads cells from `diagram.graph.cells` (canonical) or
 * `diagram.cells` (bare graph). Returns { errors, warnings } as arrays of plain strings. ERRORS are things the loader
 * drops/throws on (the diagram won't import as authored); WARNINGS are best-practice / silent-degrade issues.
 */
// df.Venn (1.27.0). The join names mirror js/venn-model.js JOINS: this leaf imports nothing, so
// dev/tests/venn-model.test.js holds the two lists equal. A wrong value draws (the view falls back), so these warn.
export const VENN_JOIN_TYPES = ['inner', 'left', 'right', 'full', 'leftExcluding', 'rightExcluding', 'fullExcluding'];
const VENN_REGION_KEYS = Object.assign(Object.create(null), { 2: ['A', 'B', 'AB'], 3: ['A', 'B', 'C', 'AB', 'AC', 'BC', 'ABC'],
  4: ['A', 'B', 'C', 'D', 'AB', 'AC', 'AD', 'BC', 'BD', 'CD', 'ABC', 'ABD', 'ACD', 'BCD', 'ABCD'] });
const VENN_LETTERS = 'ABCD';
/** The marker (`**` or `~~`) that is balanced across a text but not within one of its lines, else null. Markers pair
 *  within a line everywhere in the app (js/markdown.js, the Venn labels), so such a pair is printed literally: the
 *  usual cause is one pair around two lines, "**SALESFORCE\nIMPORT**", which validated clean and drew its asterisks
 *  (2026-11-29). A lone literal (`2 ** 3`) is odd across the whole text and so is not flagged. */
export function crossLineMarker(text) {
  const s = typeof text === 'string' ? text : '';
  if (!s.includes('\n')) return null;
  for (const m of ['**', '~~']) {
    const count = (t) => t.split(m).length - 1;
    if (count(s) % 2 === 0 && s.split('\n').some((line) => count(line) % 2 === 1)) return m;
  }
  return null;
}

/** [where, text] for each markdown text an author writes on a cell: a Note's body, a Text or Line caption, a Table's
 *  cells (unless plainCells), a Venn's set names and overlap texts. */
function markdownTexts(c, ct) {
  const out = [];
  const attr = (k) => c.attrs && c.attrs[k] && c.attrs[k].text;
  if (ct === 'sf.Note') out.push(['`attrs.subtitle.text`', attr('subtitle')]);
  if (ct === 'sf.TextLabel' || ct === 'sf.Line') out.push(['`attrs.label.text`', attr('label')]);
  if (ct === 'df.Table' && !c.plainCells && Array.isArray(c.rows)) {
    c.rows.forEach((row, r) => { if (Array.isArray(row)) row.forEach((cell, k) => out.push([`row ${r + 1} cell ${k + 1}`, cell])); });
  }
  if (ct === 'df.Venn') {
    if (Array.isArray(c.sets)) c.sets.forEach((s, i) => out.push([`set ${i + 1} label`, s && s.label]));
    if (c.regions && typeof c.regions === 'object' && !Array.isArray(c.regions)) {
      for (const [k, r] of Object.entries(c.regions)) out.push([`region "${k}" label`, r && r.label]);
    }
  }
  return out.filter(([, t]) => typeof t === 'string');
}

function markdownWarnings(c, ct) {
  const out = [];
  for (const [where, text] of markdownTexts(c, ct)) {
    const m = crossLineMarker(text);
    if (m) out.push(`${ct} "${c.id ?? '?'}" ${where}: a ${m === '**' ? 'bold' : 'strikethrough'} ${m} pair spans a line break, so both show as literal ${m} - markers pair within one line: wrap each line, e.g. "${m}SALESFORCE${m}\\n${m}IMPORT${m}".`);
  }
  return out;
}

function vennWarnings(c) {
  const out = [];
  const at = `df.Venn "${c.id ?? '?'}"`;
  const sets = Array.isArray(c.sets) ? c.sets : null;
  if (!sets || sets.length < 2 || sets.length > 4) out.push(`${at} needs \`sets\` with 2 to 4 entries ({label, color}) - it draws ${sets && sets.length > 4 ? 'the first 4' : '2 default sets'}.`);
  const n = sets ? Math.max(2, Math.min(4, sets.length)) : 2;
  if (c.vennMode != null && c.vennMode !== 'join' && c.vennMode !== 'overlaps') out.push(`${at}: \`vennMode\` is "join" or "overlaps" (or omit it: joins imply "join") - it falls back to that rule.`);
  const joins = c.joins == null ? [] : c.joins;
  const mode = c.vennMode === 'join' || c.vennMode === 'overlaps' ? c.vennMode : (Array.isArray(joins) && joins.some(Boolean) ? 'join' : 'overlaps');
  if (!Array.isArray(joins)) out.push(`${at}: \`joins\` must be an array of join types, one per pair of tables.`);
  else if (joins.length) {
    const bad = joins.filter((j) => j && !VENN_JOIN_TYPES.includes(j));
    if (bad.length) out.push(`${at}: unknown join ${bad.map((j) => JSON.stringify(j)).join(', ')} - use ${VENN_JOIN_TYPES.join(', ')}.`);
    if (joins.length > n - 1) out.push(`${at}: ${n} sets take ${n - 1} join(s), one per pair read left to right; the extra ${joins.length - (n - 1)} is ignored.`);
  }
  if (mode === 'join' && !(Array.isArray(joins) && joins[0])) out.push(`${at}: \`vennMode: "join"\` with no first join fills nothing - set \`joins\`, e.g. ["left"].`);
  // 1.29.0 (Fill from SQL): what each join's ON needs, and the WHERE as conditions over tables, by letter.
  const letterWarn = (where, v, max) => {
    if (v == null || v === '') return;
    if (typeof v !== 'string' || ![...v].every((l) => VENN_LETTERS.slice(0, max).includes(l))) {
      out.push(`${at}: ${where} ${JSON.stringify(v)} is not letters of the tables (${VENN_LETTERS.slice(0, max).split('').join(', ')}).`);
    }
  };
  if (c.joinOn != null) {
    if (!Array.isArray(c.joinOn)) out.push(`${at}: \`joinOn\` must be an array, one string of letters per join.`);
    else c.joinOn.slice(0, n - 1).forEach((v, j) => letterWarn(`joinOn[${j}] (the earlier tables join ${j + 1}'s ON needs)`, v, j + 1));
  }
  if (c.where != null) {
    if (!Array.isArray(c.where)) out.push(`${at}: \`where\` must be an array of conditions, one per condition joined by AND.`);
    else {
      if (mode !== 'join' && c.where.length) out.push(`${at}: \`where\` is drawn only in a join - set \`vennMode: "join"\`.`);
      c.where.forEach((w, k) => {
        const label = `where[${k}]`;
        if (!w || typeof w !== 'object' || Array.isArray(w)) { out.push(`${at}: ${label} must be an object ({text, needs, without, anyOf, filters}).`); return; }
        letterWarn(`${label}.needs`, w.needs, n); letterWarn(`${label}.without`, w.without, n); letterWarn(`${label}.filters`, w.filters, n);
        if (w.anyOf != null) {
          if (!Array.isArray(w.anyOf)) out.push(`${at}: ${label}.anyOf must be an array of {needs, without}.`);
          else w.anyOf.forEach((a, i) => { letterWarn(`${label}.anyOf[${i}].needs`, a && a.needs, n); letterWarn(`${label}.anyOf[${i}].without`, a && a.without, n); });
        }
        if (!w.text && !w.needs && !w.without && !w.anyOf && !w.filters) out.push(`${at}: ${label} has no \`text\` and no reading - it draws nothing.`);
      });
    }
  }
  if (c.sharedCentre === false && !(n === 3 && mode === 'overlaps')) out.push(`${at}: \`sharedCentre: false\` applies to three sets showing overlaps (a join draws circles, which always share a centre) - ignored.`);
  const openCentre = c.sharedCentre === false && n === 3 && mode === 'overlaps';
  if (c.regions != null && (typeof c.regions !== 'object' || Array.isArray(c.regions))) {
    out.push(`${at}: \`regions\` must be an object keyed by region (${VENN_REGION_KEYS[n].join(', ')}).`);
    return out;
  }
  const entries = Object.entries(c.regions || {});
  if (mode === 'join' && entries.length) out.push(`${at}: a join fills every region itself, so \`regions\` is not drawn; use \`vennMode: "overlaps"\` to label or highlight areas.`);
  for (const [key, r] of entries) {
    if (!VENN_REGION_KEYS[n].includes(key)) { out.push(`${at}: region "${key}" does not exist with ${n} sets (use ${VENN_REGION_KEYS[n].join(', ')}) - ignored.`); continue; }
    if (key.length === 1 && r && r.label) out.push(`${at}: region "${key}" is one set's own area, which shows that set's name - put its words in that set's \`label\`.`);
    if (openCentre && key === 'ABC') out.push(`${at}: region "ABC" is not drawn with \`sharedCentre: false\` (no area lies in all three sets).`);
    const fill = r && r.fill;
    if (fill != null && fill !== 'on' && !/^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(String(fill))) {
      out.push(`${at}: region "${key}" fill ${JSON.stringify(fill)} is not "on" (the highlight colour) or a hex colour.`);
    }
  }
  return out;
}

export function validateDiagram(diagram) {
  const errors = [];
  const warnings = [];
  if (!diagram || typeof diagram !== 'object') return { errors: ['Top level is not a JSON object.'], warnings };

  const cells = Array.isArray(diagram.graph?.cells) ? diagram.graph.cells
    : Array.isArray(diagram.cells) ? diagram.cells : null;
  if (!cells) return { errors: ['Missing cells array (expected `graph.cells` or `cells`).'], warnings };

  if (cells.length > MAX_CELL_COUNT) errors.push(`Too many cells: ${cells.length} > ${MAX_CELL_COUNT} (load THROWS).`);

  // diagramType (the loader falls back to `architecture` when missing/unknown, silently disabling type-gated UI).
  const rawType = diagram.diagramType;
  // Case-insensitive, like the app (persistence.normalizeDiagramType lowercases): "Flow" opens as a flow, so warning
  // that it "opens as architecture" was false (audit 2026-09-23).
  const lower = typeof rawType === 'string' ? rawType.trim().toLowerCase() : rawType;
  const type = DIAGRAM_TYPE_ALIASES[lower] || lower;
  if (rawType == null) warnings.push('Missing `diagramType` - the diagram opens as "architecture", hiding the type-specific stencil + controls.');
  else if (!VALID_DIAGRAM_TYPES.has(type)) warnings.push(`Unknown diagramType "${rawType}" - opens as "architecture". Use one of: ${[...VALID_DIAGRAM_TYPES].join(', ')}.`);
  if (diagram.appVersion == null) warnings.push('Missing `appVersion` - set it to the current app version so the version-warning logic behaves.');

  const ids = new Set();
  const seen = new Set();
  const byId = new Map();   // id -> cell (first occurrence) - powers the reciprocity / field-port checks below.
  // First pass: collect valid cell ids (for the dangling-link check) + structural/allowlist/dup checks.
  for (const c of cells) {
    if (!c || typeof c !== 'object') { errors.push('A cell is not an object (dropped on load).'); continue; }
    const id = c.id;
    const ct = c.type;
    if (typeof id !== 'string' || !id) errors.push(`Cell missing a string \`id\` (type ${JSON.stringify(ct)}).`);
    else { if (seen.has(id)) errors.push(`Duplicate cell id "${id}".`); else byId.set(id, c); seen.add(id); ids.add(id); }
    if (typeof ct !== 'string' || !ct) { errors.push(`Cell "${id ?? '?'}" missing a string \`type\`.`); continue; }
    if (!ALLOWED_CELL_TYPES.has(ct)) {
      errors.push(`Cell "${id ?? '?'}" has unknown type "${ct}" - SILENTLY DROPPED on load (not in the shape allowlist).`);
      continue;
    }
    // Best-practice: a type-specific shape used in the wrong diagram type (only warns when diagramType is known).
    const home = shapeHomeTypes(ct);
    if (home && type && VALID_DIAGRAM_TYPES.has(type) && !home.includes(type)) {
      warnings.push(`Cell "${id}" is a ${ct} (a ${home.join('/')} shape) but diagramType is "${type}".`);
    }
    if (ct === 'df.Venn') warnings.push(...vennWarnings(c));
    // 1.29.1: a Venn's caption and a result card's query are plain text; anything else is dropped from the panel.
    if (ct === 'df.Venn' && c.caption != null && typeof c.caption !== 'string') warnings.push(`df.Venn "${id}": \`caption\` must be a string (lines joined by \\n) - it is not drawn.`);
    else if (ct === 'df.Venn' && typeof c.caption === 'string' && c.caption.trim() && (c.vennMode === 'overlaps' || (c.vennMode !== 'join' && !(Array.isArray(c.joins) && c.joins.some(Boolean))))) {
      warnings.push(`df.Venn "${id}": \`caption\` is drawn only in a join - set \`vennMode: "join"\`.`);
    }
    if (ct === 'sf.DataObject' && c.query != null && typeof c.query !== 'string') warnings.push(`Cell "${id}": \`query\` must be a string, the SQL that produced the card.`);
    if (ct === 'sf.GanttTimeline' && c.relativeAxis != null && typeof c.relativeAxis !== 'boolean') warnings.push(`sf.GanttTimeline "${id}": \`relativeAxis\` is true or false (true labels the columns Day / Week / Month 1..n from \`startDate\`) - read as ${c.relativeAxis ? 'true' : 'false'}.`);
    if (ct === 'sf.GanttTimeline' && c.relativeAxis === true && c.viewMode === 'hour') warnings.push(`sf.GanttTimeline "${id}": \`relativeAxis\` has no effect in hour view, which keeps its clock times.`);
    // 1.30.0: a Venn's overlap text size and its tint strength.
    if (ct === 'df.Venn' && c.overlapFontSize != null && !(Number.isFinite(c.overlapFontSize) && c.overlapFontSize >= 8 && c.overlapFontSize <= 72)) warnings.push(`df.Venn "${id}": \`overlapFontSize\` is a number from 8 to 72 (the overlaps' text size) - it falls back to \`fontSize\`.`);
    if (ct === 'df.Venn' && c.tintOpacity != null && !(Number.isFinite(c.tintOpacity) && c.tintOpacity >= 0.05 && c.tintOpacity <= 0.9)) warnings.push(`df.Venn "${id}": \`tintOpacity\` is a number from 0.05 to 0.9 (each set's fill strength; default 0.28) - out of range it is clamped.`);
    warnings.push(...markdownWarnings(c, ct));
  }

  // A review comment (1.29.0): a Note whose `comment` names the shape it is on. A comment on a missing shape loads, but
  // draws no line - say so rather than leave the reader wondering what it was about.
  for (const c of cells) {
    if (c?.type !== 'sf.Note' || c.comment == null) continue;
    if (typeof c.comment !== 'object' || Array.isArray(c.comment)) { warnings.push(`Note "${c.id}": \`comment\` must be an object ({ for, author, createdAt, resolved, hidden }).`); continue; }
    const t = c.comment.for;
    if (t != null && !ids.has(t)) warnings.push(`Note "${c.id}" is a comment on "${t}", which is not in the diagram - it draws no line.`);
    // Replies (1.29.0): a list of { author, createdAt, text }, drawn under the comment's text.
    const r = c.comment.replies;
    if (r != null && (!Array.isArray(r) || r.some((x) => !x || typeof x !== 'object' || typeof x.text !== 'string'))) {
      warnings.push(`Note "${c.id}": \`comment.replies\` must be a list of { author, createdAt, text }, each with its text.`);
    }
  }

  // Second pass: dangling links (the loader drops a link whose source/target id isn't present).
  for (const c of cells) {
    if (!isLink(c)) continue;
    for (const end of ['source', 'target']) {
      const ref = c[end];
      const rid = ref && typeof ref === 'object' ? ref.id : undefined;
      if (rid != null && !ids.has(rid)) {
        errors.push(`Link "${c.id ?? '?'}" ${end} references missing cell "${rid}" - the link is DROPPED on load.`);
      }
    }
  }

  // Third pass: dangling `parent` / `embeds` (the loader STRIPS a parent whose cell isn't present). Not just
  // cosmetic - a link/element with a parent attr pointing at a missing cell makes JointJS throw "Embedding of
  // already embedded cells" on a node drag (the reparent skips the unembed but still embeds), FREEZING the canvas
  // until reload. The loader now strips these, so this is a warning (the diagram still loads + works), but an
  // author should fix the id so the intended grouping survives.
  for (const c of cells) {
    if (!c || typeof c !== 'object') continue;
    if (c.parent != null && !ids.has(c.parent)) {
      warnings.push(`Cell "${c.id ?? '?'}" has \`parent\` "${c.parent}" referencing a missing cell - the parent ref is STRIPPED on load (use a real cell id to keep the grouping).`);
    }
    if (Array.isArray(c.embeds)) {
      for (const eid of c.embeds) {
        if (!ids.has(eid)) warnings.push(`Cell "${c.id ?? '?'}" \`embeds\` a missing cell "${eid}" - pruned on load.`);
      }
    }
  }

  // Type-specific QUIET-DEGRADE traps (documented in DIAGRAM_JSON_SPEC.md "Common authoring mistakes"). Unlike the
  // generic failures above, the loader neither drops nor heals these - the cell loads but renders WRONG, so an author
  // can't see the mistake without this check. All WARNINGS (the diagram still imports).

  // One-sided embed: both cells are present but the parent<->embeds relationship is declared on only one side.
  // json-pipeline.js S6 only strips parent/embeds pointing at a MISSING cell; it does NOT reconcile a half-declared
  // embed. JointJS reads `parent` and `embeds` as independent attributes, so a one-sided embed group-moves /
  // reparents asymmetrically. The spec tells authors to set BOTH sides (child `parent` AND the id in parent `embeds`).
  for (const c of cells) {
    if (!c || typeof c !== 'object' || typeof c.id !== 'string') continue;
    if (typeof c.parent === 'string' && ids.has(c.parent)) {
      const p = byId.get(c.parent);
      const embeds = Array.isArray(p?.embeds) ? p.embeds : [];
      if (!embeds.includes(c.id)) {
        warnings.push(`Cell "${c.id}" sets \`parent\` "${c.parent}" but that cell's \`embeds\` doesn't list "${c.id}" - set BOTH sides (the loader won't reconcile a one-sided embed).`);
      }
    }
    if (Array.isArray(c.embeds)) {
      for (const eid of c.embeds) {
        if (!ids.has(eid)) continue;   // missing-child case already warned above
        const child = byId.get(eid);
        if (child && child.parent !== c.id) {
          warnings.push(`Cell "${c.id}" \`embeds\` "${eid}" but that cell's \`parent\` is ${child.parent == null ? 'unset' : `"${child.parent}"`}, not "${c.id}" - set BOTH sides.`);
        }
      }
    }
  }

  // ZERO-sided embed: a frame whose bounds geometrically enclose elements that declare NO relationship to it
  // (neither in its `embeds[]` nor carrying `parent`). The one-sided check above cannot see this - it only walks
  // declared links - so a generated diagram with five containers and 17 free-floating cards inside them validates
  // CLEAN while every container is a decorative rectangle: the frame doesn't group-move, doesn't content-hug, and
  // dragging it leaves its cards behind. Geometry is the only signal available here, so require FULL containment
  // of >= 2 elements before warning - one stray overlap is a layout accident, a whole stack is a missed embed.
  // Salesforce Flow diagrams are the one type where a Zone behind cards is CORRECT: the flow converter draws its
  // stage bands as plain backdrops on purpose (claude-plugin/.../flow-convert.js "Deliberately NOT embeds/parent" -
  // an embedded band would drag its members around on an in-app Auto Layout). Warning there was a false positive
  // on every generated flow (1.23.2 audit), which would have pushed a warnings-clean policy into breaking the
  // documented behaviour. Capture is a structural claim on every other type.
  const CAPTURE_FRAMES = new Set(type === 'flow' ? [] : ['sf.Container', 'sf.Zone', 'sf.TaskGroup', 'sf.BpmnPool', 'sf.BpmnSubprocess', 'sf.BpmnLoop']);
  // Whether frame `p` could own a nested frame `ch` - mirrors canEmbed in js/canvas/embedding.js for the frame
  // pairs (a Zone cannot embed a Zone or a TaskGroup; a Container cannot embed a Container, nor a frame from a lower z
  // tier - Zone, TaskGroup, Task, Pool, Subprocess, Loop; a TaskGroup owns only Tasks). Kept inline because this module
  // is a zero-dependency leaf.
  const frameCanEmbed = (p, ch) => (
    p === 'sf.Zone' ? (ch !== 'sf.Zone' && ch !== 'sf.TaskGroup')
    : p === 'sf.Container' ? !['sf.Container', 'sf.Zone', 'sf.TaskGroup', 'sf.Task', 'sf.BpmnPool', 'sf.BpmnSubprocess', 'sf.BpmnLoop'].includes(ch)
    : p === 'sf.TaskGroup' ? ch === 'sf.Task'
    : p === 'sf.BpmnPool' ? ch !== 'sf.BpmnPool'
    : p === 'sf.BpmnSubprocess' ? (ch !== 'sf.BpmnPool' && ch !== 'sf.BpmnSubprocess')
    : p === 'sf.BpmnLoop' ? !['sf.BpmnPool', 'sf.BpmnSubprocess', 'sf.BpmnLoop'].includes(ch)
    : false);
  const boxOf = (c) => (c && c.position && c.size
    && Number.isFinite(c.position.x) && Number.isFinite(c.position.y)
    && Number.isFinite(c.size.width) && Number.isFinite(c.size.height))
    ? { x: c.position.x, y: c.position.y, w: c.size.width, h: c.size.height } : null;
  for (const c of cells) {
    if (!c || !CAPTURE_FRAMES.has(c.type)) continue;
    // A frame that declares SOME children is still checked for the rest: the old early-continue on a non-empty
    // `embeds` let a lane with one captured card and four loose ones through silently (1.23.2 audit).
    const declared = new Set(Array.isArray(c.embeds) ? c.embeds : []);
    const fb = boxOf(c);
    if (!fb) continue;
    const inside = [];
    for (const o of cells) {
      if (!o || o === c || typeof o.id !== 'string') continue;
      if (o.parent != null || declared.has(o.id)) continue;   // already owned by some frame, or declared by this one
      // An UNOWNED nested frame counts as a loose child when this frame could own it: the spec's own
      // Department-Zone-over-Team-Containers pattern validated clean with the Containers unowned (1.23.2 audit).
      // A nesting the app forbids (Zone in Zone, TaskGroup in Zone) can never be captured, so it is not a miss.
      if (CAPTURE_FRAMES.has(o.type) && !frameCanEmbed(c.type, o.type)) continue;
      const ob = boxOf(o);
      if (!ob) continue;
      if (ob.x >= fb.x && ob.y >= fb.y && ob.x + ob.w <= fb.x + fb.w && ob.y + ob.h <= fb.y + fb.h) inside.push(o.id);
    }
    if (inside.length >= 2) {
      const partial = declared.size ? ` (it already declares ${declared.size})` : '';
      warnings.push(`Cell "${c.id}" (${c.type}) visually contains ${inside.length} undeclared element(s) (${inside.slice(0, 3).join(', ')}${inside.length > 3 ? ', …' : ''})${partial} - none of them set \`parent\` and none is in its \`embeds\`, so the frame is DECORATIVE for them (it won't group-move or auto-size with them, and dragging it leaves them behind). Set BOTH sides: the ids in \`embeds[]\` AND \`parent: "${c.id}"\` on each child.`);
    }
  }

  // Data Model relationships (1.23.2 audit). sf.DataObject's port ring is ONLY port-top / port-bottom (plus the
  // header er-left / er-right and the field-<side>-<fid> ports): a link naming port-left / port-right on one does
  // not throw - JointJS anchors it to the body and the line lands mid-card - so it is a quiet-degrade trap. And a
  // non-mapping link between two DataObjects with NO ER marker on either end loads fine but carries no cardinality:
  // the Table view's Relationships grid and the mapping grid's Cardinality column both read an em-dash for it.
  if (type === 'datamodel' || type === 'datamapping') {
    const isDataObject = (id) => byId.get(id)?.type === 'sf.DataObject';
    const ER_MARKER = /L\s*-12\s+-?8|a [345] [345]|M\s*-?\d+\s+-8\s*L\s*-?\d+\s+8/;   // crow / circle / bar (erEndToken's tests)
    for (const c of cells) {
      if (!c || c.type !== 'standard.Link') continue;
      const s = c.source, t = c.target;
      for (const end of [s, t]) {
        if (end && isDataObject(end.id) && (end.port === 'port-left' || end.port === 'port-right')) {
          warnings.push(`Link "${c.id ?? '?'}" anchors on "${end.port}" of "${end.id}", but an sf.DataObject has no left/right ring ports (only port-top / port-bottom, the header er-left / er-right, and field-<side>-<fid>) - the line lands on the card body. Use er-left / er-right for an object-level relationship, or a field port for a field-level one.`);
        }
      }
      if (c.linkKind === 'mapping' || !s?.id || !t?.id || !isDataObject(s.id) || !isDataObject(t.id)) continue;
      const line = c.attrs?.line || {};
      const has = (m) => !!(m && typeof m.d === 'string' && ER_MARKER.test(m.d));
      if (has(line.sourceMarker) !== has(line.targetMarker)) {
        warnings.push(`Link "${c.id ?? '?'}" relates "${s.id}" to "${t.id}" with an ER marker on ONE end only - the Table view reads the other end as an em-dash (e.g. "1:—"). Set both \`sourceMarker\` and \`targetMarker\`.`);
      } else if (!has(line.sourceMarker) && !has(line.targetMarker)
        // A lineage join on field ports with no key behind it has no cardinality to draw: SQL Studio marks one only
        // where a key settles it (spec "Object-level relationships", 2026-10-16). A header-port relationship still warns.
        && !(type === 'datamapping' && /^field-(left|right)-/.test(String(s.port || '')) && /^field-(left|right)-/.test(String(t.port || '')))) {
        warnings.push(`Link "${c.id ?? '?'}" relates "${s.id}" to "${t.id}" with no ER marker on either end - it loads, but carries no cardinality (the Table view reads an em-dash). Set \`attrs.line.sourceMarker\` / \`targetMarker\` to the Marker Types ER paths (bar = 1, crow's foot = Many, circle = 0), drawn FROM the one end TO the many end.`);
      }
    }
  }

  // Gantt: `order` IS the row slot - two GanttTasks with the same order collide in one row. (A MISSING order is
  // auto-healed from the bar's Y on load, so only the un-healed duplicate is flagged.)
  const ganttRow = new Map();   // order value -> first task id that claimed it
  for (const c of cells) {
    if (!c || c.type !== 'sf.GanttTask' || typeof c.order !== 'number') continue;
    if (ganttRow.has(c.order)) {
      warnings.push(`GanttTask "${c.id ?? '?'}" reuses \`order\` ${c.order} (already used by "${ganttRow.get(c.order)}") - each bar needs a distinct 0-based row slot.`);
    } else ganttRow.set(c.order, c.id ?? '?');
  }

  // OrgPerson: the name must be the TOP-LEVEL `personName` - the view overwrites attrs.nameLabel from it every
  // render, so a name placed only in attrs paints once then vanishes. A `vacant` slot may legitimately have none.
  for (const c of cells) {
    if (!c || c.type !== 'sf.OrgPerson') continue;
    const hasName = typeof c.personName === 'string' && c.personName.trim() !== '';
    if (!hasName && c.vacant !== true) {
      warnings.push(`OrgPerson "${c.id ?? '?'}" has no top-level \`personName\` - put the name there (not in attrs.nameLabel), or set \`vacant: true\`.`);
    }
  }

  // A link with no `router` falls back to JointJS's default, a STRAIGHT line - right for a sequence message, a
  // diagonal everywhere else. The loader adds the router for only three kinds (migrateLinks): Flow connectors (an
  // end on a df.Flow* card, or a legacy `connectorKind`), mapping links and Gantt dependencies. The JSON spec's
  // own Org example shipped without one and this validator called it clean (fixed 2026-09-24). One grouped
  // warning, not one per link: a generator that forgets routers forgets them on every link.
  if (type !== 'sequence') {
    const healed = (c) => c.linkKind === 'mapping' || c.linkKind === 'ganttDep' || c.connectorKind != null
      || [c.source, c.target].some((e) => String(byId.get(e?.id)?.type || '').startsWith('df.Flow'));
    const bare = cells.filter((c) => c && c.type === 'standard.Link' && c.router == null && !healed(c));
    if (bare.length) {
      const ids = bare.slice(0, 3).map((c) => `"${c.id ?? '?'}"`).join(', ') + (bare.length > 3 ? ', …' : '');
      warnings.push(`${bare.length} link(s) have no \`router\` (${ids}) - outside a Flow, the loader does not add one, so each renders as a straight DIAGONAL line. Add "router": { "name": "sfManhattan" } and "connector": { "name": "rounded", "args": { "radius": 8 } }.`);
    }
  }

  // DataObject field ports: a link end referencing `field-{left,right}-<fid>` must name a fid that exists on that
  // object's `fields` - a stale fid builds no port, so the link end dangles. Only checked when the object's fields
  // actually carry fids (generators MAY omit them; the app assigns on load) and the ref isn't the legacy numeric
  // index form (`field-left-3`, which migrateLinks re-keys), to avoid false positives.
  const FIELD_PORT = /^field-(?:left|right)-(.+)$/;
  for (const c of cells) {
    if (!isLink(c)) continue;
    for (const end of ['source', 'target']) {
      const ref = c[end];
      if (!ref || typeof ref !== 'object' || typeof ref.port !== 'string' || typeof ref.id !== 'string') continue;
      const m = FIELD_PORT.exec(ref.port);
      if (!m || /^\d+$/.test(m[1])) continue;
      const obj = byId.get(ref.id);
      if (!obj || obj.type !== 'sf.DataObject' || !Array.isArray(obj.fields)) continue;
      const fids = obj.fields.map((f) => f && f.fid).filter((x) => typeof x === 'string');
      if (fids.length && !fids.includes(m[1])) {
        warnings.push(`Link "${c.id ?? '?'}" ${end} port "${ref.port}" references field id "${m[1]}" not on DataObject "${ref.id}" - copy a real \`fid\` from its fields (a stale one builds no port, so the end dangles).`);
      }
    }
  }

  // Field ids within one DataObject (K3, 2026-10-15). Two fields sharing a fid would build two ports with one id,
  // which JointJS rejects; the loader gives the repeat a new fid, so a link meant for it lands on the first field. An
  // all-digit fid reads like the pre-1.15 array-index port form. Warnings, not errors: the loader copes with both.
  for (const c of cells) {
    if (!c || c.type !== 'sf.DataObject' || !Array.isArray(c.fields)) continue;
    const seen = new Set();
    for (const f of c.fields) {
      if (!f || typeof f !== 'object' || f.fid == null || f.fid === '') continue;
      const fid = String(f.fid);
      if (seen.has(fid)) {
        warnings.push(`DataObject "${c.id ?? '?'}" repeats field id "${fid}" - every \`fid\` must be unique within its object (the loader gives the repeat a new one, so a link meant for it lands on the first field).`);
        continue;
      }
      seen.add(fid);
      if (/^\d+$/.test(fid)) {
        warnings.push(`DataObject "${c.id ?? '?'}" has an all-digit field id "${fid}" - start it with a letter ("f${fid}"): \`field-left-${fid}\` reads like the legacy array-index port form.`);
      }
    }
  }

  // BpmnGateway: the decision glyph lives in `attrs.marker.text` and is NOT derived from `gatewayType` on load
  // (it's applied only at stencil-drop). Since 2026-09-25 the loader DOES derive it (propAttrPlan above), so an
  // authored gateway without a glyph renders right; what still renders wrong is covered by the prop/attrs check below.

  // Props vs attrs (propAttrPlan): the loader applies an authored prop only to attrs still at their class default,
  // so a prop and an authored attr that DISAGREE render the attr and ignore the prop - the author meant one of them.
  for (const c of cells) {
    if (!c || typeof c.type !== 'string') continue;
    // Every level of the path: a Decision's `label/textWrap/width` is three deep, and reading two returned the
    // textWrap object, which never equals a width.
    const plan = propAttrPlan(c.type, (k) => c[k], (path) => path.split('/').reduce((o, k) => o?.[k], c.attrs));
    for (const u of plan.unknown) {
      warnings.push(`${c.type} "${c.id ?? '?'}" has \`${u.prop}\` "${u.value}", which is not one of ${u.values.join(' / ')} - nothing renders from it.`);
    }
    for (const k of plan.conflicts) {
      const said = k.clash.map((x) => `attrs.${x.path.replaceAll('/', '.')} is ${JSON.stringify(x.cur)} (the prop means ${JSON.stringify(x.value)})`).join('; ');
      warnings.push(`${c.type} "${c.id ?? '?'}" has \`${k.prop}\` "${k.value}" but ${said} - the attrs render and the prop is ignored. Make them agree, or drop the attrs and let the loader apply the prop.`);
    }
  }

  frameLinkWarnings(cells, byId, warnings);
  // Geometry checks run only where the author owns the geometry: a converted Flow keeps Flow Builder's coordinates,
  // Gantt positions are computed, and a Sequence lays out on its lifelines. A Data Mapping is hand-written now that the
  // type covers any pipeline (2026-10-15), so it gets the frame-room check alone (owner call): the near-miss grid
  // fires on every shipped MCN template (cards 10-12 px off across lanes), and the rest were not measured there.
  if (['architecture', 'process', 'datamodel', 'org'].includes(type)) layoutWarnings(cells, warnings, type);
  else if (type === 'datamapping') frameRoomWarnings(elementsById(cells), cells.filter((c) => isLink(c)), warnings, cells);

  return { errors, warnings };
}

// A link with vertices that is not embedded in the frame holding both its ends keeps its bends where they are when
// the frame moves (JointJS translates a frame's EMBEDDED links only - checked on 4.0.4). The app embeds such a link
// itself the first time either end is dragged (finalizeEmbedding reparents every connected link, using JointJS
// `Link#reparent`'s rule, mirrored here), so authoring it just matches the app's resting state. Links without
// vertices are not flagged: they follow their ends wherever the frame goes.
function frameLinkWarnings(cells, byId, warnings) {
  const ancestors = (id) => {
    const out = [];
    for (let p = byId.get(id)?.parent; typeof p === 'string' && byId.has(p) && !out.includes(p); p = byId.get(p).parent) out.push(p);
    return out;
  };
  const hits = [];
  for (const c of cells) {
    if (!isLink(c) || !Array.isArray(c.vertices) || !c.vertices.length) continue;
    const s = c.source?.id, t = c.target?.id;
    if (!byId.has(s) || !byId.has(t) || s === t) continue;
    const sa = ancestors(s), ta = ancestors(t);
    const want = sa.includes(t) ? t : ta.includes(s) ? s : sa.find((a) => ta.includes(a));
    if (want && c.parent !== want) hits.push(`"${c.id ?? '?'}" in "${want}"`);
  }
  if (hits.length) {
    warnings.push(`${hits.length} link(s) with vertices are not embedded in the frame that holds both their ends (${listSome(hits)}) - moving the frame moves the cards but leaves these bends behind. Set \`parent\` to that frame on the link AND list the link in the frame's \`embeds[]\`, as the app does once either end is dragged.`);
  }
}

const listSome = (items, n = 4) => items.slice(0, n).join(', ') + (items.length > n ? ', …' : '');

// LAYOUT checks (2026-10-12). From real use: four generated diagrams validated with 0 errors and 0 warnings, yet each
// needed hand fixes before it could go into a document. The checks above prove a diagram LOADS; these flag geometry
// that loads fine but reads as a mistake. Each fires only in a band no author means (a near miss, not a deliberate
// offset), and each is ONE grouped warning, like the router check above.
const SIDE_OF_PORT = Object.assign(Object.create(null), { 'port-top': 'top', 'port-bottom': 'bottom', 'port-left': 'left', 'port-right': 'right' });
// A data model's field-row and header ports face a side too (`field-left-<fid>`, `er-right`): they turn their link
// 32 px out like any other, so the frame-room check must measure them (2026-10-15 review).
const sideOfPort = (port) => SIDE_OF_PORT[port]
  || (/^(field-left-|er-left$)/.test(String(port || '')) ? 'left' : /^(field-right-|er-right$)/.test(String(port || '')) ? 'right' : null);
const FRAME_TYPES = new Set(['sf.Container', 'sf.Zone', 'sf.TaskGroup', 'sf.BpmnPool', 'sf.BpmnSubprocess', 'sf.BpmnLoop']);
// Text and badges placed relative to something else, so their edges carry no grid.
const NOT_CARDS = new Set(['sf.TextLabel', 'sf.Annotation', 'sf.Line', 'df.Pill', 'df.Legend']);
// The loader recomputes these heights (the Sizing rule, content-sized cards), so an authored centre or bottom edge is
// not where the card ends up. Only their left and top edges are compared.
const CONTENT_SIZED = new Set(['sf.DataObject', 'sf.OrgPerson', 'sf.Note', 'df.Table']);
const NEAR_MISS_MIN = 4;    // unlinked neighbours offset by this little do not read as misaligned
const FAN_GAP_MIN = 48;     // measured: a 4-way fan-out tangles at 24 px, crowds at 36, draws one trunk + bus at 64
const PAIR_GAP_MIN = 40;    // one link between offset facing cards: under this it hooks or doubles back (a Z from 40)
const PAIR_GAP_ALIGNED = 16; // the same cards lined up draw a straight arrow from here; closer, it runs into the card
const FRAME_ROOM = 48;      // a link turns 32 px out of its port and keeps 16 px off what is in its way (the app's frame pad)
const DM_COLUMN_GAP = 128;  // data models: the app's DATAMODEL_COLUMN_GAP (Auto Layout) and the ERD generator's COL_GAP
// Which side a BPMN pool's 30 px title band is DRAWN on, read from its header rect's attrs as the renderer reads them,
// not from poolDirection. The stencil's vertical pool draws a full-width band across the top (width calc(w), height
// 30); a pool written with only "poolDirection": "vertical" keeps the class default, a full-height band down the left
// (corpus comparison, 2026-10-15). A calc() size spans the pool; a missing one is the class default (30 by calc(h)).
// Read by the pool fit, tuck and drop ghost (js/canvas/embedding.js) and the frame-room check below.
export function poolHeaderSide(header) {
  const w = header?.width ?? 30, h = header?.height ?? 'calc(h)';
  const spans = (v) => typeof v === 'string' && v.includes('calc(');
  if (spans(w) !== spans(h)) return spans(w) ? 'top' : 'left';
  return Number(w) > Number(h) ? 'top' : 'left';
}
// Header bands a line must not run through: a Container's 41 px title bar on top, a Pool's 30 px band on the side its
// header attrs draw it (the left by default, the top for the stencil's vertical pool).
const frameBand = (f, side) => (f.type === 'sf.Container' ? (side === 'top' ? 41 : 0)
  : f.type === 'sf.BpmnPool' && side === poolHeaderSide(f.attrs?.header) ? 30 : 0);
const NEAR_MISS_MAX = 15;  // an offset up to this reads as a slip; beyond it, as a choice

const box = (c) => (c && c.position && c.size && [c.position.x, c.position.y, c.size.width, c.size.height].every(Number.isFinite)
  ? { x: c.position.x, y: c.position.y, w: c.size.width, h: c.size.height, r: c.position.x + c.size.width, b: c.position.y + c.size.height,
    cx: c.position.x + c.size.width / 2, cy: c.position.y + c.size.height / 2 }
  : null);
const elementsById = (cells) => {
  const els = new Map();
  for (const c of cells) if (c && !isLink(c) && typeof c.id === 'string') els.set(c.id, c);
  return els;
};

// 5. A frame too tight for its own links. A link between two cards of one frame that leaves a card towards the
//    frame's edge turns 32 px out of its port and keeps 16 px clear, so a card closer than 48 px to that edge draws
//    the line on or past the border (a "No" loop along a pool's bottom edge, cards 28 px above it: a client's HLD
//    figure 6, 2026-10-14). The app never re-fits a frame on load, so it renders as authored. A link to a card
//    outside the frame crosses the border anyway and is not counted.
// ── Join lanes (SQL Studio's lineage, 2026-10-16) ────────────────────────────────────────────────────────────────────
// Pure and JSON-only, so they live in this leaf: the validator's frame-room check counts them (backlog, 2026-10-19), and
// js/canvas/join-lanes.js imports them for the router, the zone fit, Auto Layout and the import, so the validator and
// the app read one copy.
export const JOIN_LANE_GAP = 16;
export const JOIN_COLUMN_TOL = 64;   // cards whose outer edges are this close stand in one column
const COLUMN_TOL = JOIN_COLUMN_TOL;

/**
 * items: [{ id, side: 'left' | 'right', edge, ports: [key, key], y1, y2 }] - one per join link. `edge` is the cards'
 * outer edge on that side (the smaller x for 'left'), `ports` the two port keys, y1 <= y2 the ports' heights.
 * Returns Map(id -> { lane, x }): x is the lane's vertical, `stub` px out from the column's outermost edge plus one
 * JOIN_LANE_GAP per lane. A column's lane count is max(lane) + 1 over its items.
 */
export function assignJoinLanes(items, { stub = 32, gap = JOIN_LANE_GAP } = {}) {
  const out = new Map();
  for (const side of ['left', 'right']) {
    const sideItems = items.filter((it) => it.side === side).sort((a, b) => a.edge - b.edge);
    // Columns: cards whose outer edges lie within COLUMN_TOL of the previous one's.
    const columns = [];
    for (const it of sideItems) {
      const col = columns[columns.length - 1];
      if (col && it.edge - col[col.length - 1].edge <= COLUMN_TOL) col.push(it); else columns.push([it]);
    }
    for (const col of columns) {
      const origin = side === 'left' ? Math.min(...col.map((it) => it.edge)) : Math.max(...col.map((it) => it.edge));
      // Buses: joins that share a port (union-find over the port keys).
      const parent = col.map((_, i) => i);
      const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
      const byPort = new Map();
      col.forEach((it, i) => it.ports.forEach((k) => {
        if (byPort.has(k)) parent[find(i)] = find(byPort.get(k)); else byPort.set(k, i);
      }));
      const buses = new Map();
      col.forEach((it, i) => {
        const r = find(i);
        const b = buses.get(r) || { members: [], y1: Infinity, y2: -Infinity };
        b.members.push(it); b.y1 = Math.min(b.y1, it.y1); b.y2 = Math.max(b.y2, it.y2);
        buses.set(r, b);
      });
      // Lanes: shortest span innermost; each bus takes the innermost lane no overlapping bus holds (touching overlaps).
      const placed = [];
      const order = [...buses.values()].sort((a, b) => (a.y2 - a.y1) - (b.y2 - b.y1) || a.y1 - b.y1);
      for (const b of order) {
        let lane = 0;
        while (placed.some((p) => p.lane === lane && p.y1 <= b.y2 && b.y1 <= p.y2)) lane++;
        b.lane = lane; placed.push(b);
        const x = side === 'left' ? origin - stub - gap * lane : origin + stub + gap * lane;
        for (const m of b.members) out.set(m.id, { lane, x });
      }
    }
  }
  return out;
}

/** How many lanes a set of items needs on each side: { left, right }. 0 when none. */
export function joinLaneCounts(lanes, items) {
  const counts = { left: 0, right: 0 };
  for (const it of items) {
    const l = lanes.get(it.id);
    if (l) counts[it.side] = Math.max(counts[it.side], l.lane + 1);
  }
  return counts;
}

export const joinPortSide = (port) => (/^(field-left-|er-left$)/.test(String(port || '')) ? 'left'
  : /^(field-right-|er-right$)/.test(String(port || '')) ? 'right' : null);

/** A DataObject port's height inside its card, from the JSON alone: the header is 32 px and each field row 22 px, the
 *  port at the row's middle; the header's er-left / er-right sit mid-header. Null for a collapsed or key-only card,
 *  whose rows the JSON does not settle. */
function portYInCard(card, port) {
  if (!card || card.type !== 'sf.DataObject' || card.collapsed || card.keyFieldsOnly) return null;
  if (port === 'er-left' || port === 'er-right') return 16;
  const m = /^field-(?:left|right)-(.+)$/.exec(String(port || ''));
  if (!m) return null;
  const i = (card.fields || []).findIndex((f) => f && f.fid === m[1]);
  return i < 0 ? null : 32 + i * 22 + 11;
}

/** The join links of a Data Mapping JSON, as assignJoinLanes items, grouped by the zone that holds both cards. */
export function joinItemsByZone(cells) {
  const byId = new Map(cells.filter((c) => c && c.id).map((c) => [c.id, c]));
  const out = new Map();
  for (const l of cells) {
    if (!l || l.type !== 'standard.Link' || l.linkKind === 'mapping' || l.router?.name !== 'sfManhattan' || (l.vertices || []).length) continue;
    const sc = byId.get(l.source?.id), tc = byId.get(l.target?.id);
    if (!sc || !tc || sc === tc || !sc.parent || sc.parent !== tc.parent) continue;
    const side = joinPortSide(l.source.port);
    if (!side || side !== joinPortSide(l.target.port)) continue;
    const sy = portYInCard(sc, l.source.port), ty = portYInCard(tc, l.target.port);
    if (sy == null || ty == null) continue;
    const sb = { x: sc.position.x, r: sc.position.x + sc.size.width }, tb = { x: tc.position.x, r: tc.position.x + tc.size.width };
    if (Math.max(sb.x, tb.x) >= Math.min(sb.r, tb.r)) continue;   // not one column
    const y1 = sc.position.y + sy, y2 = tc.position.y + ty;
    const item = { id: l.id, side, edge: side === 'left' ? Math.min(sb.x, tb.x) : Math.max(sb.r, tb.r),
      ports: [`${sc.id}::${l.source.port}`, `${tc.id}::${l.target.port}`], y1: Math.min(y1, y2), y2: Math.max(y1, y2) };
    if (!out.has(sc.parent)) out.set(sc.parent, []);
    out.get(sc.parent).push(item);
  }
  return out;
}


// `laneCells` (a Data Mapping): the side of a card that carries joins needs room for every join lane on that side of its
// zone, 16 px per lane past the first (the zone fit and the import keep the same room). Without it a lineage whose
// joins need three lanes validated clean with its outer lanes past the border.
function frameRoomWarnings(els, links, warnings, laneCells = null) {
  const laneNeed = new Map();   // `${cardId}|${side}` -> px a join side needs
  if (laneCells) {
    for (const items of joinItemsByZone(laneCells).values()) {
      const counts = joinLaneCounts(assignJoinLanes(items), items);
      for (const it of items) {
        if (counts[it.side] < 2) continue;
        const need = FRAME_ROOM + JOIN_LANE_GAP * (counts[it.side] - 1);
        for (const key of it.ports) laneNeed.set(`${key.split('::')[0]}|${it.side}`, need);
      }
    }
  }
  const frameOf = (c) => {
    for (let p = els.get(c?.parent), n = 0; p && n < 32; p = els.get(p.parent), n++) if (FRAME_TYPES.has(p.type)) return p;
    return null;
  };
  const roomHits = [];
  const roomSeen = new Set();
  for (const l of links) {
    const sc = els.get(l.source?.id), tc = els.get(l.target?.id);
    const f = sc && tc ? frameOf(sc) : null;
    if (!f || frameOf(tc) !== f) continue;
    const fb = box(f);
    if (!fb) continue;
    for (const [c, end] of [[sc, l.source], [tc, l.target]]) {
      const side = sideOfPort(end?.port);
      const cb = box(c);
      if (!side || !cb || roomSeen.has(`${c.id}|${side}`)) continue;
      const band = frameBand(f, side);
      const gap = side === 'bottom' ? fb.b - cb.b : side === 'top' ? cb.y - (fb.y + band)
        : side === 'right' ? fb.r - cb.r : cb.x - (fb.x + band);
      const need = laneNeed.get(`${c.id}|${side}`) || FRAME_ROOM;
      if (gap >= 0 && gap < need) {
        roomSeen.add(`${c.id}|${side}`);
        roomHits.push(`"${c.id}" ${side} ${Math.round(gap)} px inside "${f.id}"${need > FRAME_ROOM ? ` (its join lanes need ${need})` : ''}`);
      }
    }
  }
  if (roomHits.length) {
    warnings.push(`${roomHits.length} card side(s) where a link leaves sit too close to their frame's edge (${listSome(roomHits)}) - a link turns 32 px out of its port and keeps 16 px clear, so the line runs on or past the frame's border. Leave ${FRAME_ROOM} px between those cards and the frame's edge (below a Container's title bar, past a Pool's title band), plus ${JOIN_LANE_GAP} px for each join lane past the first on that side of a Data Mapping zone.`);
  }
}

function layoutWarnings(cells, warnings, type) {
  const els = elementsById(cells);
  const links = cells.filter((c) => isLink(c));
  const bent = (l) => Array.isArray(l.vertices) && l.vertices.length > 0;

  // 1. A BPMN gateway or event label sits BELOW the shape by default (y: calc(h + 10)), exactly where a link leaving
  //    port-bottom runs, so the connector is drawn through the text. Same for a label moved above onto a port-top link.
  const labelHits = [];
  for (const c of els.values()) {
    if (c.type !== 'sf.BpmnGateway' && c.type !== 'sf.BpmnEvent') continue;
    const lab = c.attrs?.label || {};
    if (typeof lab.text !== 'string' || !lab.text.trim()) continue;
    if (lab.x != null && lab.x !== 'calc(0.5 * w)') continue;   // moved sideways, clear of top and bottom
    const h = c.size?.height ?? 48;
    const side = lab.y == null || (typeof lab.y === 'string' && /h\s*\+/.test(lab.y)) || (typeof lab.y === 'number' && lab.y >= h) ? 'bottom'
      : (typeof lab.y === 'number' && lab.y < 0) ? 'top' : null;
    if (!side) continue;
    const hit = links.find((l) => [l.source, l.target].some((e) => e?.id === c.id && e?.port === `port-${side}`));
    if (hit) labelHits.push(`"${c.id}" ${side}, link "${hit.id ?? '?'}"`);
  }
  if (labelHits.length) {
    warnings.push(`${labelHits.length} gateway/event label(s) sit on the side a link uses (${listSome(labelHits)}) - the connector is drawn through the text. Put the label on a side no link uses: above is "label": { "y": -10, "textVerticalAnchor": "bottom" }, right is { "x": "calc(w + 10)", "y": "calc(0.5 * h)", "textAnchor": "start", "textVerticalAnchor": "middle" }.`);
  }

  // 2. Fan-out (or fan-in) through one port into a row that starts too close: the router turns 32 px out of a port
  //    and needs the arrowhead's room at the far end, so a short gap tangles the branches instead of sharing one
  //    trunk and bus. A shared vertex does NOT fix it (measured), and a stored vertex rots on the first drag.
  //    Only branches that enter the FACING port count: one that turns into a side port is not part of the row (a
  //    hand-drawn fixture's hub sent one branch sideways into a card 40 px above it, and the bus was fine).
  const fanHits = [];
  const fanKeys = new Set();   // ports flagged here: check 3b leaves their links alone
  const groups = new Map();
  const FACING = Object.assign(Object.create(null), { top: 'bottom', bottom: 'top', left: 'right', right: 'left' });
  for (const l of links) {   // links with vertices count too: the measured shared vertex tangled at 24 and 36 px
    for (const [near, far] of [[l.source, l.target], [l.target, l.source]]) {
      if (!SIDE_OF_PORT[near?.port] || !els.has(near.id) || !els.has(far?.id)) continue;
      if (SIDE_OF_PORT[far.port] !== FACING[SIDE_OF_PORT[near.port]]) continue;
      const k = near.id + '|' + near.port;
      if (!groups.has(k)) groups.set(k, new Set());
      groups.get(k).add(far.id);
    }
  }
  for (const [k, farIds] of groups) {
    if (farIds.size < 2) continue;
    const [id, port] = k.split('|');
    const n = box(els.get(id));
    if (!n) continue;
    const side = SIDE_OF_PORT[port];
    const gaps = [...farIds].map((f) => box(els.get(f))).filter(Boolean).map((f) => (
      side === 'bottom' ? f.y - n.b : side === 'top' ? n.y - f.b : side === 'right' ? f.x - n.r : n.x - f.r))
      .filter((g) => g >= 0);
    if (gaps.length >= 2 && Math.min(...gaps) < FAN_GAP_MIN) { fanHits.push(`"${id}" ${port}, ${Math.round(Math.min(...gaps))} px`); fanKeys.add(k); }
  }
  if (fanHits.length) {
    warnings.push(`${fanHits.length} fan-out(s) leave one port into a row closer than ${FAN_GAP_MIN} px (${listSome(fanHits)}) - the branches tangle instead of sharing one trunk and bus. Leave 64 px between the shape and the row; the router then draws the trunk and bus itself, with no vertices.`);
  }

  // 3. A link between facing side ports whose ends are offset by 2 px or more but by less than half the smaller card:
  //    the two cards are visibly meant to line up, and the link draws a small step. The router's 4 px snap does NOT
  //    save the small offsets: it moves the route, not the ports, so a 2 px offset still draws a visible slant
  //    (measured on the spec's own process example). Covers an event not centred on its task row and a cross-lane
  //    link that is not quite vertical.
  const stepHits = [];
  const pairHits = [];
  for (const l of links) {
    if (bent(l)) continue;
    const sp = SIDE_OF_PORT[l.source?.port], tp = SIDE_OF_PORT[l.target?.port];
    const sc = els.get(l.source?.id), tc = els.get(l.target?.id);
    if (!sp || !tp || !sc || !tc || CONTENT_SIZED.has(sc.type) || CONTENT_SIZED.has(tc.type)) continue;
    const s = box(sc), t = box(tc);
    if (!s || !t) continue;
    let d = null, lim = 0, gap = 0;
    if ((sp === 'right' && tp === 'left' && t.x >= s.r) || (sp === 'left' && tp === 'right' && t.r <= s.x)) { d = Math.abs(s.cy - t.cy); lim = Math.min(s.h, t.h) / 2; gap = sp === 'right' ? t.x - s.r : s.x - t.r; }
    else if ((sp === 'bottom' && tp === 'top' && t.y >= s.b) || (sp === 'top' && tp === 'bottom' && t.b <= s.y)) { d = Math.abs(s.cx - t.cx); lim = Math.min(s.w, t.w) / 2; gap = sp === 'bottom' ? t.y - s.b : s.y - t.b; }
    if (d == null) continue;
    if (d > 1 && d < lim) { stepHits.push(`"${l.id ?? '?'}" ${Math.round(d)} px`); continue; }
    // 3b. The same facing pair, too close to draw. Each end's line turns 32 px out of its port, so cards under 40 px
    //     apart with their ends offset get a hook past the arrow or a line doubling back; from 40 px the router draws
    //     a Z through the gap. Lined up, a straight arrow fits from 16 px. (Small offsets are the step above, whose
    //     fix, lining the cards up, also fixes this.) Measured on a grid of gaps 8-44 px and offsets 0-40 px.
    const fanned = fanKeys.has(`${l.source.id}|${l.source.port}`) || fanKeys.has(`${l.target.id}|${l.target.port}`);
    if (!fanned && gap < (d > 1 ? PAIR_GAP_MIN : PAIR_GAP_ALIGNED)) pairHits.push(`"${l.id ?? '?'}" ${Math.round(gap)} px`);
  }
  if (stepHits.length) {
    warnings.push(`${stepHits.length} link(s) between facing ports almost line up (${listSome(stepHits)}) - the ends are offset, so each draws a small step (a slant, under 5 px). Give both cards the same centre on that axis (an event beside a task: event.y = task.y + task.height / 2 - event.height / 2).`);
  }
  if (pairHits.length) {
    warnings.push(`${pairHits.length} link(s) join facing cards too close to draw a line between them (${listSome(pairHits)}) - the line hooks past its arrow or doubles back. Leave at least ${PAIR_GAP_MIN} px between cards whose ends are offset (${PAIR_GAP_ALIGNED} px when they line up), and 64 px reads best.`);
  }

  // 4. Near-miss grid: two NEIGHBOURING cards in one column (or one row) whose edges and centres all miss each other
  //    by 5-15 px (4 px or less does not read as misaligned). Neighbours only: a reader compares a
  //    card with the next one, not with a card three columns away (a hand-drawn fixture flagged an 8 px offset
  //    across 900 px with a column of cards between). Cards inside frames count - the grid is the canvas's.
  const cards = [...els.values()].filter((c) => !FRAME_TYPES.has(c.type) && !NOT_CARDS.has(c.type)).map((c) => ({ c, b: box(c) })).filter((o) => o.b);
  const gridHits = [];
  const miss = (ds) => { const m = Math.min(...ds); return m > NEAR_MISS_MIN && m <= NEAR_MISS_MAX ? m : null; };
  const between = (a, b, axis) => cards.some(({ b: o }) => (axis === 'x'
    ? o.y >= Math.min(a.b, b.b) && o.b <= Math.max(a.y, b.y) && o.r > Math.min(a.x, b.x) && o.x < Math.max(a.r, b.r)
    : o.x >= Math.min(a.r, b.r) && o.r <= Math.max(a.x, b.x) && o.b > Math.min(a.y, b.y) && o.y < Math.max(a.b, b.b)));
  for (let i = 0; i < cards.length; i++) {
    for (let j = i + 1; j < cards.length; j++) {
      const A = cards[i], B = cards[j], a = A.b, b = B.b;
      const ox = Math.min(a.r, b.r) - Math.max(a.x, b.x), oy = Math.min(a.b, b.b) - Math.max(a.y, b.y);
      if (ox > 0 && oy > 0) continue;   // overlapping cards are a different problem
      const fixedH = CONTENT_SIZED.has(A.c.type) || CONTENT_SIZED.has(B.c.type);
      let m = null, what = '';
      if (ox >= Math.min(a.w, b.w) / 2) { m = miss([Math.abs(a.x - b.x), Math.abs(a.cx - b.cx), Math.abs(a.r - b.r)]); what = 'x'; }
      else if (oy >= Math.min(a.h, b.h) / 2) { m = miss(fixedH ? [Math.abs(a.y - b.y)] : [Math.abs(a.y - b.y), Math.abs(a.cy - b.cy), Math.abs(a.b - b.b)]); what = 'y'; }
      if (m != null && !between(a, b, what)) gridHits.push(`"${A.c.id}"/"${B.c.id}" ${what} ${Math.round(m)} px`);
    }
  }
  // 5. A frame too tight for its own links (also run alone on a Data Mapping, see validateDiagram).
  frameRoomWarnings(els, links, warnings);

  // 6. Data models: a link across a gap under 128 px between two columns. Every field row and side port turns its link
  //    32 px out, so in a narrower gap the turns of both columns land on the same few lines, and links of different
  //    colours run on one line (the skill-written client figures had 80 px; at 64 px the turns coincide). Auto Layout
  //    and the ERD generator use 128 (1.25.8).
  if (type === 'datamodel') {
    const hSide = (port) => (/right/.test(String(port || '')) ? 'right' : /left/.test(String(port || '')) ? 'left' : null);
    const colHits = [];
    for (const l of links) {
      const sc = els.get(l.source?.id), tc = els.get(l.target?.id);
      if (sc?.type !== 'sf.DataObject' || tc?.type !== 'sf.DataObject') continue;
      const s = box(sc), t = box(tc), sp = hSide(l.source?.port), tp = hSide(l.target?.port);
      if (!s || !t || !sp || !tp) continue;
      const gap = sp === 'right' && tp === 'left' && t.x >= s.r ? t.x - s.r : sp === 'left' && tp === 'right' && t.r <= s.x ? s.x - t.r : null;
      if (gap != null && gap < DM_COLUMN_GAP) colHits.push(`"${l.id ?? '?'}" ${Math.round(gap)} px`);
    }
    if (colHits.length) {
      warnings.push(`${colHits.length} data-model link(s) cross a gap under ${DM_COLUMN_GAP} px between two columns (${listSome(colHits)}) - a link turns 32 px out of each card's side, so in a narrower gap the links of both columns turn onto the same few lines and different colours share one. Leave ${DM_COLUMN_GAP} px between columns, as Auto Layout and the ERD generator do.`);
    }
  }

  if (gridHits.length) {
    warnings.push(`${gridHits.length} pair(s) of neighbouring cards almost line up (${listSome(gridHits)}) - an offset of ${NEAR_MISS_MIN + 1}-${NEAR_MISS_MAX} px reads as a slip, not a choice. Put cards on one column grid shared across the canvas (frames included), and give every card in a row the same y (or the same centre, for cards of different heights).`);
  }
}

/** Validate a single diagram OR a `diagramforce-export` bundle (validates each `diagrams[]` entry). Returns an array
 *  of { name, errors, warnings } so the CLI can report per-diagram. */
export function validateFile(json) {
  if (json && json.schema === 'diagramforce-export' && Array.isArray(json.diagrams)) {
    return json.diagrams.map((d, i) => ({ name: d?.name || `diagrams[${i}]`, ...validateDiagram(d) }));
  }
  return [{ name: json?.title || 'diagram', ...validateDiagram(json) }];
}
