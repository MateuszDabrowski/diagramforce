// Data Mapping — table view (Phase 2 overhaul + CR refinements).
//
// A strictly READ-ONLY spreadsheet projection of the graph that mirrors the official
// CSV/Excel mapping contract. Grain = ONE row per active mapping link (linkKind
// 'mapping'); a source field mapped to N targets denormalises to N rows. Optional
// "Show Unmapped Fields" (on by default) appends a row per field with zero
// connections (blank target section). All editing stays on the canvas — the table
// never mutates the graph.
//
// Layout: a single wide <table> in an overflow-x:auto scroller, with a two-tier
// header — a blue "Data Objects" section (source columns) and an orange "Data Object
// Relationship" section (target columns). Headers are click-to-sort; the topbar
// carries a CSV export button and the Show/Hide-Unmapped toggle.
import { csvCell, escHtml, sanitizeFilenamePart, toMarkdownTable } from './util.js?v=1.30.1';
import { getActiveTabName, getActiveTabType } from './tabs.js?v=1.30.1';
// The flow tab's own glyph (a zero-import leaf), wrapped below as the flow table's nav-button icon.
import { diagramTypeIconMarkup } from './tabs/diagram-types.js?v=1.30.1';
import { startBatch, endBatch, setLocked, undo } from './history.js?v=1.30.1';
import { SF_FIELD_TYPES } from './properties.js?v=1.30.1';
import { keyImpliesRequired } from './field-model.js?v=1.30.1';
import { buildModal, showToast, showError } from './feedback.js?v=1.30.1';
import { buildObjectSchemaCsv } from './data-export.js?v=1.30.1';
import { triggerDownload } from './persistence.js?v=1.30.1';
import { ganttAxisOf, ganttTimelineFor, growTimelineToFitDates, layoutTimelineTasks, resequenceGanttOrders } from './gantt-layout.js?v=1.30.1';
import { durationDays, addDaysISO, durationMinutes, addMinutesISO, relativeDay, relativeDayISO, relativeEndDay } from './gantt-scale.js?v=1.30.1';
// Row-model builders (S9): the mapping / model / gantt projections + their ER-cardinality helpers.
// Graph-free helpers (fieldOf/mappingTypeOf/linkLabelText) are reused by the draft-session code below.
import {
  buildData, buildModelData, buildGanttData, sortRows, suppressColumns,
  fieldOf, mappingTypeOf, linkLabelText, MAPPING_TYPES,
  parseFilter, rowMatchesFilter, FILTER_TITLE, FILTER_TITLE_INVALID,
} from './table-view/builders.js?v=1.30.1';
// The filter's aria-live result count rides the app's existing sr-only region (a11y.js imports only
// properties.js + util.js, so the direction stays acyclic). announce() is called ONLY from the
// debounced input handler - never from render() - so graph-change re-renders stay silent.
import { announce } from './a11y.js?v=1.30.1';
// S9: the Gantt project-plan table's LIVE structural ops (Add/Delete/Reorder task + the ganttDep
// dependency editor) extracted to ./table-view/gantt-plan.js; initGanttPlan wires the live graph +
// syncGanttDraft/render callbacks in init(). The drafted cell edits + buildGanttData stay here.
import { addGanttTask, deleteGanttBar, reorderGanttBar, openDepEditor, initGanttPlan } from './table-view/gantt-plan.js?v=1.30.1';
// 1.22.2: the Flow Table view's stacked-sections render (its own sort / CSV / Markdown). Same injected-
// context shape as gantt-plan.js - it never imports this facade back.
import { initFlowTable, renderFlowTable, resetFlowTableFilter, exportFlowCsvFromGraph, FLOW_TABLE_TITLE, SEC_CHEVRON, captureTableView, restoreTableView, focusOnDiagram } from './table-view/flow-table.js?v=1.30.1';
import { buildModelRelationships, REL_COLUMNS } from './table-view/builders.js?v=1.30.1';

let graph = null;
let container = null;      // #mapping-table-view
let paperEl = null;        // #paper (hidden while the table shows)
let _active = false;
let _showUnmapped = true;  // CR: on by default
let _showAllCols = false;  // C2: read-mode "Show All Columns" toggle - off = all-blank columns auto-hidden
let _sortKey = null;       // column key currently sorted by (null = graph order)
let _sortDir = 'asc';      // 'asc' | 'desc'
// Relationships grid (model mode, 1.23.2): a second READ-ONLY <table> under the schema grid, with its own
// sort + collapse. Module-scoped and never reset, for flow-table's reason: the grid id is fixed, so the
// state stays correct by construction across tab/mode switches, and a collapsed band SAYS so on screen.
// Kept apart from _sortKey/_lastRows/_lastCols so every existing consumer of those (applyFilter's 1:1 tr
// contract, exportCsv, the edit session) keeps reading the FIRST .df-tbl__table untouched.
let _relSort = { key: null, dir: 'asc' };
let _relCollapsed = false;
let _lastRelRows = [];
let _lastRelCols = [];
let _relFilterMatches = null;
// The PRIMARY grid's band collapses too (owner ask, 1.23.2): a reader after Relationships folds the long
// schema/mapping grid out of the way. Same module-scoped, never-reset state as the relationships grid. Inert
// while editing (the draft lives in those rows; sort is frozen mid-edit for the same reason) and never on
// Gantt (an edit surface with no second grid beneath it to reach).
let _primaryCollapsed = false;
// ── Filter + Search (post-1.22.2) ── the topbar text filter for the mapping/model grids (gantt is
// excluded: it is an EDIT surface, and hiding rows during a session risks edits landing relative to
// hidden rows; flow keeps its own twin state in flow-table.js - the two never show simultaneously).
// The query survives a Diagram|Table flip (like _showUnmapped) but clears on graph `reset`: a sort
// is a visible generic preference (its arrow shows), a stale query silently hides rows of a diagram
// it was never typed against - the cross-mode bleed flow-table.js calls a flaw not to replicate.
let _filterQuery = '';       // the raw query as typed - written on every input event
let _filterTimer = null;     // the 120 ms debounce (the stencil search precedent, Gap 28)
let _filterAnnounced = false;// last announcement had an active query -> clearing announces once
let _filterMatches = null;   // rows matched by the ACTIVE query (null = no query) - feeds the exports
let _lastRows = [];        // rows as currently rendered — feeds the CSV export
let _lastCols = null;      // columns as currently rendered (C2 may thin them) - feeds Copy as Markdown
let _rerenderTimer = null;
// Which projection is showing: 'mapping' (Data Mapping lineage) or 'model' (Data Model per-field schema,
// v1.16.1). Set in show() from the active diagram type; stable while the table is up (a tab change resets
// the toolbar to Diagram view first).
let _mode = 'mapping';
const isModelMode = () => _mode === 'model';
const isMappingMode = () => _mode === 'mapping';
const isGanttMode = () => _mode === 'gantt';   // Phase 5: a Gantt project-plan table (peer of the chart)
const isFlowMode = () => _mode === 'flow';     // 1.22.2: the stacked-sections Flow Details projection
// The container's aria-label in index.html is hardcoded to the mapping wording, so every mode was
// announced as "Field mapping table"; show() now sets it from the live mode instead.
const modeTitle = () => isFlowMode() ? FLOW_TABLE_TITLE : isGanttMode() ? 'Project Plan' : isModelMode() ? 'Field Schema' : 'Field Mapping';

// ── Inline FIELD-level edit session (Edit Fields → Save / Cancel) ──
// A session holds an unapplied working COPY of every editable field (keyed objId::fid),
// so undo/redo is locked, the diagram is the single committer on Save, and the draft
// survives a flip to the diagram view (to reference it). Nothing is written to the graph
// until Save — then the whole diff lands as ONE history entry.
let _editing = false;
let _draft = null;         // Map(objId::fid -> { objId, fid, apiName, label, type, sampleValues, keyType, required })
let _orig = null;          // frozen snapshot taken when the session opened (drives the diff + the changed-cell tint)
let _linkDraft = null;     // Map(linkId -> { linkId, mappingType, expressionRule }) — editable mapping-link props
let _linkOrig = null;      // frozen link-prop snapshot
let _barDraft = null;      // Phase 5b: Map(barId -> { taskLabel, startDate, endDate, progress, assignee, _tlId })
let _barOrig = null;       // frozen GanttTask-prop snapshot
let _applying = false;     // true only while Save writes to the graph — suppresses the diagram-edit watcher
let _guardOpen = false;    // a Save/Discard guard overlay is currently showing (don't stack a second)
let _requestTableView = null;   // () => switch the toolbar back to Table view (wired by app.js, used by #5)

// FIELD-LEVEL editable cells only (a quick way to fix typos / field names / types / keys / sample values).
// `kind` picks the control: text input, type picklist, mutually-exclusive key checkbox (pk/fk/fqk), or the
// Nullable checkbox (derived from required + key). Object-level (Object Name / Category / Data Layer) and
// mapping-level (Cardinality / Mapping Type / Expression) cells stay read-only — they affect a whole
// object/relationship and belong on the canvas.
const EDIT_COLS = Object.assign(Object.create(null), {
  srcApi:           { side: 'src', kind: 'text',   prop: 'apiName' },
  srcLabel:         { side: 'src', kind: 'text',   prop: 'label' },
  srcType:          { side: 'src', kind: 'select', prop: 'type' },
  srcSampleValues:  { side: 'src', kind: 'text',   prop: 'sampleValues' },
  pk:               { side: 'src', kind: 'key',    token: 'pk' },
  fk:               { side: 'src', kind: 'key',    token: 'fk' },
  fqk:              { side: 'src', kind: 'key',    token: 'fqk' },
  nullable:         { side: 'src', kind: 'nullable' },
  tgtApi:           { side: 'tgt', kind: 'text',   prop: 'apiName' },
  tgtLabel:         { side: 'tgt', kind: 'text',   prop: 'label' },
  tgtType:          { side: 'tgt', kind: 'select', prop: 'type' },
  tgtSampleValues:  { side: 'tgt', kind: 'text',   prop: 'sampleValues' },
  tgtPk:            { side: 'tgt', kind: 'key',    token: 'pk' },
  tgtFk:            { side: 'tgt', kind: 'key',    token: 'fk' },
  tgtFqk:           { side: 'tgt', kind: 'key',    token: 'fqk' },
  tgtNullable:      { side: 'tgt', kind: 'nullable' },
  // Mapping-LEVEL (per mapping link, not per field) — editable only on a mapped row (one with a link).
  mappingType:      { kind: 'linkSelect', prop: 'mappingType' },
  expressionRule:   { kind: 'linkText',   prop: 'expressionRule' },
  // Data MODEL table only (single-sided per-field schema): Length text + Deprecated checkbox.
  srcLength:        { side: 'src', kind: 'text', prop: 'length' },
  srcDeprecatedEdit:{ side: 'src', kind: 'bool', prop: 'deprecated' },
});
// The field props a session may write (everything else on the field — fid — is preserved untouched).
// Drives the snapshot, the diff, and the apply. `required` + `deprecated` are compared as booleans.
const EDIT_PROPS = ['apiName', 'label', 'type', 'sampleValues', 'keyType', 'required', 'length', 'deprecated'];
const BOOL_PROPS = new Set(['required', 'deprecated']);

// Phase 5b/5c: editable Gantt plan columns. Duration is DERIVED (end − start) — editing it rewrites endDate
// (start + N days). Group is a drafted `<select>` (the timeline's groups[] + Ungrouped); a group change
// re-slots the bar via resequenceGanttOrders on Save. Dependencies stay a draft-free LIVE editor (they are
// ganttDep links, not a scalar prop — see the deps popover). The draft stores the primitive props +
// groupId; `GANTT_EDIT_PROPS` drives the diff + apply.
const GANTT_EDIT_COLS = Object.assign(Object.create(null), {
  name:     { kind: 'text',   prop: 'taskLabel' },
  start:    { kind: 'date',   prop: 'startDate' },
  end:      { kind: 'date',   prop: 'endDate' },
  duration: { kind: 'number', prop: 'duration' },   // special: writes endDate
  progress: { kind: 'number', prop: 'progress', min: 0, max: 100 },
  assignee: { kind: 'text',   prop: 'assignee' },
  group:    { kind: 'groupSelect', prop: 'groupId' },   // <select> of the timeline's groups[] + Ungrouped
  dependencies: { kind: 'depEdit' },   // a button → the live predecessor-link editor (ganttDep links)
});
const GANTT_EDIT_PROPS = ['taskLabel', 'startDate', 'endDate', 'progress', 'assignee', 'groupId'];
const barDirty = (d, o) => !!o && GANTT_EDIT_PROPS.some(p => (d[p] ?? '') !== (o[p] ?? ''));
const clampInt = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(Number(v) || 0)));
// Has this bar's draft COLUMN changed vs the snapshot? Duration is derived (end − start) → compare spans.
const barColChanged = (d, o, prop) => prop === 'duration'
  ? durationMinutes(d.startDate, d.endDate) !== durationMinutes(o.startDate, o.endDate)
  : (d[prop] ?? '') !== (o[prop] ?? '');
// Duration in the unit of the bar's timeline: hours on an hour view (1.29.0, to the quarter), whole days elsewhere.
const barDuration = (d, hourly) => hourly
  ? (() => { const m = durationMinutes(d.startDate, d.endDate); return m == null ? null : +(m / 60).toFixed(2); })()
  : durationDays(d.startDate, d.endDate);
// Review L8: what is wrong with a draft's dates, or '' when nothing is. A cleared date or an End before its Start used
// to Save as typed: the bar shrank to a sliver, Duration read "-5d", and a reload rewrote both dates from pixels.
const barSpanError = (d) => (!d.startDate || !d.endDate) ? 'Start and End are both required'
  : (d.endDate < d.startDate) ? 'End is before Start' : '';
// Save is blocked only by dates the user changed in this session; a span that arrived inverted is flagged, not a lock.
const barSpanBlocks = (d, o) => !!barSpanError(d) && (d.startDate !== o?.startDate || d.endDate !== o?.endDate);
const ganttDraftBlocked = () => !!_barDraft && [..._barDraft].some(([id, d]) => barSpanBlocks(d, _barOrig?.get(id)));
const SAVE_BLOCKED_TITLE = 'Fix the highlighted dates first';
// Paint (or clear) the invalid-date flag on one Start / End input.
function flagDateInput(input, err) {
  if (!input) return;
  input.classList.toggle('df-tbl__input--invalid', !!err);
  if (err) { input.setAttribute('aria-invalid', 'true'); input.title = err; }
  else { input.removeAttribute('aria-invalid'); input.removeAttribute('title'); }
}
// Link props the session may write (mapping rows only).
const LINK_PROPS = ['mappingType', 'expressionRule'];
const linkDirty = (d, o) => !!o && LINK_PROPS.some(p => (d[p] ?? '') !== (o[p] ?? ''));

// Side → (objId, fid) accessor on a row; '' when that side has no field (e.g. an unmapped row's target).
const sideIds = (side, r) => side === 'src'
  ? { objId: r._srcObjId || '', fid: r._srcFid || '' }
  : { objId: r._tgtObjId || '', fid: r._tgtFid || '' };
const draftKeyOf = (objId, fid) => `${objId}::${fid}`;
// A field is Nullable unless it's explicitly required, or a PK / FQK (a key is inherently mandatory) —
// mirrors srcCells()/buildData()'s notNull rule and the diagram-view field editor's auto-required.
const isNullable = (d) => !!d && !(d.required || keyImpliesRequired(d.keyType));

// Columns in render order. `section` drives the three coloured header blocks
// (src = Data Sources, map = Data Mapping, tgt = Data Targets) + the dividers. Display
// `label`s drop the Source/Target prefix (the section colour disambiguates); the `csv`
// label carries the prefix so a flat export stays unambiguous. The Target section mirrors
// the Source section column-for-column.
const COLUMNS = [
  { key: 'srcDataLayer',  label: 'Data Layer',    csv: 'Source Data Layer',     section: 'src', sortable: true },
  { key: 'srcObject',     label: 'Object Name',   csv: 'Source Object Name',    section: 'src', sortable: true },
  { key: 'srcCategory',   label: 'Category',      csv: 'Source Category',       section: 'src', sortable: true },
  { key: 'srcApi',        label: 'Field API Name', csv: 'Source Field API Name', section: 'src', sortable: true },
  { key: 'srcLabel',      label: 'Field Label',   csv: 'Source Field Label',    section: 'src', sortable: true },
  { key: 'srcType',       label: 'Data Type',     csv: 'Source Data Type',      section: 'src', sortable: true },
  { key: 'pk',            label: 'PK',            csv: 'Source PK',             section: 'src' },
  { key: 'fk',            label: 'FK',            csv: 'Source FK',             section: 'src' },
  { key: 'fqk',           label: 'FQK',           csv: 'Source FQK',            section: 'src' },
  { key: 'nullable',      label: 'Nullable',      csv: 'Source Nullable',       section: 'src' },
  { key: 'srcSampleValues', label: 'Sample Values', csv: 'Source Sample Values', section: 'src', sortable: true },
  // Deprecated flags are EXPORT-ONLY (kept out of the on-screen table for readability —
  // a deprecated field is shown instead by striking its API Name / Label). CSV-only.
  { key: 'srcDeprecated', label: 'Deprecated',    csv: 'Source Deprecated',     section: 'src', exportOnly: true },
  // Cardinality leads the Data Mapping section — derived from the TARGET object's
  // header-level ER relationship (crow's-foot end markers); em-dash when none.
  { key: 'cardinality',   label: 'Cardinality',      csv: 'Cardinality',         section: 'map', sortable: true },
  { key: 'mappingType',   label: 'Mapping Type',     section: 'map', sortable: true },
  { key: 'expressionRule', label: 'Expression / Rule', section: 'map' },
  { key: 'tgtDataLayer',  label: 'Data Layer',    csv: 'Target Data Layer',     section: 'tgt', sortable: true },
  { key: 'tgtObject',     label: 'Object Name',   csv: 'Target Object Name',    section: 'tgt', sortable: true },
  { key: 'tgtCategory',   label: 'Category',      csv: 'Target Category',       section: 'tgt', sortable: true },
  { key: 'tgtApi',        label: 'Field API Name', csv: 'Target Field API Name', section: 'tgt', sortable: true },
  { key: 'tgtLabel',      label: 'Field Label',   csv: 'Target Field Label',    section: 'tgt', sortable: true },
  { key: 'tgtType',       label: 'Data Type',     csv: 'Target Data Type',      section: 'tgt', sortable: true },
  { key: 'tgtPk',         label: 'PK',            csv: 'Target PK',             section: 'tgt' },
  { key: 'tgtFk',         label: 'FK',            csv: 'Target FK',             section: 'tgt' },
  { key: 'tgtFqk',        label: 'FQK',           csv: 'Target FQK',            section: 'tgt' },
  { key: 'tgtNullable',   label: 'Nullable',      csv: 'Target Nullable',       section: 'tgt' },
  { key: 'tgtSampleValues', label: 'Sample Values', csv: 'Target Sample Values', section: 'tgt', sortable: true },
  { key: 'tgtDeprecated', label: 'Deprecated',    csv: 'Target Deprecated',     section: 'tgt', exportOnly: true },
];
// Columns shown in the on-screen table (export-only columns are CSV-only). Row rendering uses
// VIS - possibly thinned by the C2 auto-suppression at render time; the CSV export uses COLUMNS.
// Header colspans + section dividers are computed in render() from the LIVE column set.
const VIS = COLUMNS.filter(c => !c.exportOnly);

// ── Data MODEL schema table (v1.16.1) ───────────────────────────────────────
// One row per field across every object — the on-screen twin of the Data Model CSV export
// (data-export.js: Object, API Name, Label, Type, Length, Required, Deprecated, Key, Sample Values).
// Reuses the src* field keys (so the existing field edit-controls apply) + Length / Deprecated. Single
// section, no src/map/tgt dividers. The CSV button reuses buildObjectSchemaCsv for an identical export.
const MODEL_COLUMNS = [
  { key: 'srcObject',         label: 'Object',         section: 'mdl', sortable: true },   // read-only object name
  { key: 'srcApi',            label: 'Field API Name', section: 'mdl', sortable: true },
  { key: 'srcLabel',          label: 'Field Label',    section: 'mdl', sortable: true },
  { key: 'srcType',           label: 'Data Type',      section: 'mdl', sortable: true },
  { key: 'srcLength',         label: 'Length',         section: 'mdl', sortable: true },
  { key: 'pk',                label: 'PK',             section: 'mdl' },
  { key: 'fk',                label: 'FK',             section: 'mdl' },
  { key: 'fqk',               label: 'FQK',            section: 'mdl' },
  { key: 'nullable',          label: 'Nullable',       section: 'mdl' },
  // C4 (1.22.0): the object a field-anchored ER relationship points at ('unlinked' on a dangling
  // FK/FQK; blank otherwise). Table-only - the schema CSV contract (buildObjectSchemaCsv) is unchanged.
  { key: 'srcReferences',     label: 'References',     section: 'mdl', sortable: true },
  { key: 'srcDeprecatedEdit', label: 'Deprecated',     section: 'mdl' },
  { key: 'srcSampleValues',   label: 'Sample Values',  section: 'mdl', sortable: true },
];

// ── Gantt project-plan schema table (Phase 5) ───────────────────────────────
// One row per sf.GanttTask bar (in ganttRowLayout order, so grouped bars stay together), across every
// timeline in the tab. Dates are the source of truth; Duration/Dependencies/Group are derived. Single
// section, no dividers. Phase 5 is read-only (editing Start/End/Duration lands in 5b).
const GANTT_COLUMNS = [
  { key: 'name',         label: 'Name',         section: 'gantt', sortable: true },
  { key: 'start',        label: 'Start',        section: 'gantt', sortable: true },
  { key: 'end',          label: 'End',          section: 'gantt', sortable: true },
  { key: 'duration',     label: 'Duration',     section: 'gantt', center: true },
  { key: 'progress',     label: 'Progress',     section: 'gantt', center: true },
  { key: 'assignee',     label: 'Assignee',     section: 'gantt', center: true },
  { key: 'dependencies', label: 'Dependencies', section: 'gantt' },
  { key: 'group',        label: 'Group',        section: 'gantt', sortable: true },
];
const schemaOf = () => isGanttMode() ? GANTT_COLUMNS : isModelMode() ? MODEL_COLUMNS : VIS;

// Inline SLDS-style glyphs (no sprite symbols for these — same inline-SVG
// convention the toolbar buttons use).
const ICON_DOWNLOAD = '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 1.8v8"/><path d="M4.8 6.6 8 9.8l3.2-3.2"/><path d="M2.4 11.4v1.3a1.1 1.1 0 0 0 1.1 1.1h9a1.1 1.1 0 0 0 1.1-1.1v-1.3"/></svg>';
const ICON_CHECKBOX = '<svg class="df-toolbar__checkbox" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="2" width="12" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="1.5"/><path class="df-toolbar__checkbox-tick" d="M4.5 8l2.5 2.5 5-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ICON_COPY = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.3"/><path d="M10.5 5.5V3.8a1.3 1.3 0 0 0-1.3-1.3H3.8a1.3 1.3 0 0 0-1.3 1.3v5.4a1.3 1.3 0 0 0 1.3 1.3h1.7"/></svg>';
// The flow table's click-to-focus nav button: the SAME glyph the flow tab carries
// (tabs/diagram-types.js), so "this row, on the diagram" is said by artwork the user already reads
// as "the flow diagram" - no new icon to learn, none to draw.
const ICON_DIAGRAM = `<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">${diagramTypeIconMarkup('flow')}</svg>`;
const ICON_WARN = '<svg class="df-tbl__warn" viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M7.13 1.85 .9 12.9a1 1 0 0 0 .87 1.5h12.46a1 1 0 0 0 .87-1.5L8.87 1.85a1 1 0 0 0-1.74 0Z" fill="#FE9339"/><rect x="7.15" y="5.4" width="1.7" height="4.5" rx="0.85" fill="#412700"/><circle cx="8" cy="11.7" r="0.95" fill="#412700"/></svg>';
const ICON_PENCIL = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11.4 2.3a1.3 1.3 0 0 1 1.8 0l.5.5a1.3 1.3 0 0 1 0 1.8L5.4 13.4l-3 .6.6-3z"/><path d="M10.3 3.4l2.3 2.3"/></svg>';
// Counter-clockwise revert arrow (per-row "reset to original").
const ICON_UNDO = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8a5 5 0 1 1 1.5 3.5"/><path d="M3 4.5V8h3.5"/></svg>';
// Trash (delete a task row) + a 6-dot drag handle (reorder), matching the timeline panel's editor.
const ICON_TRASH = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4.5h10"/><path d="M5.5 4.5V3.2a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1.3"/><path d="M4.3 4.5l.6 8a1 1 0 0 0 1 .9h4.2a1 1 0 0 0 1-.9l.6-8"/><path d="M6.8 7v4M9.2 7v4"/></svg>';
const ICON_DRAG = '<svg viewBox="0 0 10 14" width="10" height="14" fill="currentColor" aria-hidden="true"><circle cx="3" cy="2" r="1.2"/><circle cx="7" cy="2" r="1.2"/><circle cx="3" cy="7" r="1.2"/><circle cx="7" cy="7" r="1.2"/><circle cx="3" cy="12" r="1.2"/><circle cx="7" cy="12" r="1.2"/></svg>';

export function init(modules) {
  graph = modules.graph;
  container = document.getElementById('mapping-table-view');
  paperEl = document.getElementById('paper');
  // Wire the extracted Gantt structural-ops module: the live graph + the facade callbacks its ops
  // call after a live mutation (syncGanttDraft re-snapshots the bar draft; render re-draws; the dep
  // editor's onClose refreshes only while an edit session is open).
  initGanttPlan({ graph, syncGanttDraft, render, isEditSession: () => _active && _editing });
  // The Flow Table view renders its own container payload; the icons are consts in this file, so they
  // are injected rather than imported back (that import would be the cycle gantt-plan.js forbids).
  initFlowTable({ graph, container, icons: { download: ICON_DOWNLOAD, copy: ICON_COPY, check: ICON_CHECKBOX, diagram: ICON_DIAGRAM } });
  // Live refresh: re-evaluate + redraw whenever the active graph changes structurally
  // (guarded so it's inert while the diagram view is showing). Coalesced to one frame.
  if (graph) {
    // change:parent / change:embeds keep the Source/Target DATA LAYER columns live when an
    // object is dragged into or out of a mapping-layer zone (its parent container changes).
    // The trailing flow card props (1.22.2) keep the Flow Details table live: `change:labels` already
    // covered a decision connector relabel, so renaming an element or editing a Flow Details field left
    // the table stale with no cue - and the working relabel case made the gap harder to spot by hand.
    // Deliberately NOT added to onDiagramSchemaEdit below: that guard early-returns on !_editing and
    // flow has no session to protect.
    graph.on('add remove reset change:source change:target change:fields change:attrs change:linkKind change:labels change:mappingType change:expressionRule change:parent change:embeds change:details change:name change:apiName change:object change:filters', scheduleRerender);
    // Phase 5: keep the Gantt plan table live as bars/dependencies change on the canvas (dates, label,
    // progress, assignee, order, group, a drawn/removed ganttDep link, the timeline's groups[]).
    graph.on('change:startDate change:endDate change:taskLabel change:progress change:assignee change:order change:groupId change:depType change:lag change:groups', scheduleRerender);
    // (#9) While a table edit session is OPEN but the user has flipped to the diagram view to
    // reference it, a genuine SCHEMA edit there means two sources are mutating the same model —
    // pop the Save/Discard guard. A tighter event set than the live-refresh one above (no attrs/
    // labels/position noise; reset is a tab swap, handled separately) so panning, recolouring, or
    // selecting in the diagram doesn't trip it.
    graph.on('add remove change:fields change:source change:target change:linkKind change:mappingType change:expressionRule change:category change:parent change:embeds', onDiagramSchemaEdit);
    // ...and the Gantt plan's fields: an "Edit Plan" session changed a bar's Start, the user dragged that bar in the
    // Diagram view, and Save then wrote the table's start with the drag's end - a span nobody entered, possibly with
    // end before start, and no warning (audit 2026-09-23). Same guard for the plan table.
    graph.on('change:startDate change:endDate change:taskLabel change:order change:groupId change:progress change:assignee', onDiagramSchemaEdit);
    // A graph swap (tab close/switch, session restore, import-replace) invalidates the draft —
    // abort the session silently so it can't zombie a lock or write into the wrong graph.
    graph.on('reset', abortSessionOnReset);
    // The filter query clears on the same signal (both renderers): mode cannot change without a tab
    // change (_mode derives from the tab type), so this one hook covers tab switch, mode switch and
    // diagram switch. See the _filterQuery comment above for why it clears where the sort bleeds.
    graph.on('reset', clearFilterOnReset);
  }
}

function scheduleRerender() {
  // Never auto-rerender mid-edit — it would blow away the in-progress <input>s. (The Done handler
  // applies the edits itself and then re-renders.)
  if (!_active || _editing || _rerenderTimer) return;
  _rerenderTimer = setTimeout(() => { _rerenderTimer = null; if (_active && !_editing) render(); }, 80);
}

export function isActive() { return _active; }
/** An Edit Fields session holds unapplied edits in memory only: the update reload waits for it (app.js). */
export function isEditing() { return _editing; }
/** An edit session holding a change not applied yet (an open, untouched one holds nothing to lose). */
export function hasUnappliedEdits() { return _editing && pendingChangeCount() > 0; }

// (#5) Lets the diagram-edit guard's "Keep editing" flip the toolbar back to Table view. Wired by app.js.
export function setRequestTableView(fn) { _requestTableView = fn; }

export function show() {
  if (!container) return;
  // Pick the projection from the active diagram type (datamodel → per-field schema, else mapping lineage).
  // Stable while the table is up — a tab change resets the toolbar to Diagram view first.
  if (!_editing) {
    const t = getActiveTabType?.();
    // Flow must be named here as well as in the display-options gate: the trailing arm falls through to
    // 'mapping', so widening only the gate would render the MAPPING projection over a flow graph - a
    // "Field Mapping" title and "No mapping connectors on this diagram yet".
    _mode = t === 'gantt' ? 'gantt' : t === 'flow' ? 'flow' : t === 'datamodel' ? 'model' : 'mapping';
  }
  _active = true;
  container.setAttribute('aria-label', `${modeTitle()} table`);
  // UN-HIDE FIRST, then render. Both happen in one task, so no paint lands between them and the user
  // sees no flash of an empty table - but a renderer that MEASURES needs a laid-out container, and
  // rendering into a `hidden` one gives every element offsetWidth 0. That is exactly what silently
  // defeated the flow table's section-width alignment: it measured the widest section during render,
  // read 0 for all five, and pinned nothing. Order matters here; do not swap these back.
  container.hidden = false;
  render({ fresh: true });        // clean re-evaluation of the active graph cells, scrolled to the top
  if (paperEl) paperEl.style.visibility = 'hidden';
}

export function hide() {
  if (!container) return;
  _active = false;
  container.hidden = true;
  if (paperEl) paperEl.style.visibility = '';
}


export function render({ fresh = false } = {}) {
  if (!container || !graph) return;
  // Flow: a stacked-sections READ-ONLY projection with its own chrome (./table-view/flow-table.js).
  // Early return, because every line below interleaves the field/gantt EDIT-session markup
  // (renderEditableCell / cellChanged / revertCell / actCell are called inline per cell) and flow
  // `details` are import-only by design - there is no session to render and none to protect.
  if (isFlowMode()) { renderFlowTable({ fresh }); return; }
  // Keep the scroll position and the focused control across the innerHTML rebuild below (review L3). A fresh show
  // (another tab's table may be in the container) starts at the top.
  const view = fresh ? null : captureTableView(container);
  const isModel = isModelMode();
  const isGantt = isGanttMode();
  const baseCols = schemaOf();
  const built = isGantt ? buildGanttData(graph) : isModel ? buildModelData(graph) : buildData(graph, { showUnmapped: _showUnmapped });
  const rows = sortRows(built.rows, { sortKey: _sortKey, sortDir: _sortDir });
  _lastRows = rows;
  // C2: measure the all-blank columns in READ mode (gantt is exempt - its 8 fixed columns never
  // horizontal-scroll and the plan's em-dash placeholders are informative). Suppression applies
  // only while the Show-All-Columns toggle is off; EDIT mode always renders the full set (the
  // first sample value must be typeable into a currently-empty column).
  const sup = (!isGantt && !_editing) ? suppressColumns(baseCols, rows) : { cols: baseCols, hidden: 0, typeNote: '' };
  const cols = (_editing || _showAllCols) ? baseCols : sup.cols;
  const typeNote = (_editing || _showAllCols) ? '' : sup.typeNote;
  _lastCols = cols;
  // Relationships (model mode): built, C2-suppressed and sorted INDEPENDENTLY of the schema grid.
  // Mapping mode lists the STRUCTURAL ER links (linkKind !== 'mapping') that until now only fed the Cardinality
  // column - the mapping links themselves stay the primary grid's rows, so the two grids never double-count.
  const isMapping = !isModel && !isGantt;
  let relHtml = '', relHidden = 0;
  if (isModel || isMapping) {
    const rel = buildModelRelationships(graph);
    const relSorted = sortRows(rel.rows, { sortKey: _relSort.key, sortDir: _relSort.dir });
    const relSup = (!_editing && !_showAllCols) ? suppressColumns(REL_COLUMNS, relSorted) : { cols: REL_COLUMNS, hidden: 0 };
    _lastRelRows = relSorted; _lastRelCols = relSup.cols; relHidden = relSup.hidden || 0;
    relHtml = relTableHtml(relSorted, relSup.cols, rel);
  } else { _lastRelRows = []; _lastRelCols = []; _relFilterMatches = null; }
  // Section boundaries (vertical dividers) follow the LIVE column set - C2 can thin a section.
  const starts = new Set(cols.map((c, i) => (i > 0 && c.section !== cols[i - 1].section) ? i : -1).filter(i => i > 0));
  const { mappingCount, objectCount, unmappedCount, fieldCount, taskCount } = built;

  const revHdr = _editing ? '<th rowspan="2" class="df-tbl__revcol" aria-label="Revert row"></th>' : '';
  // Read mode, Data Model and Mapping: a leading column of icon-only "Show on the diagram" buttons, the Flow table's
  // design (never the whole row: approaches/smaller-reverts.md). Edit mode has none, since its cells are inputs.
  const navCol = !isGantt && !_editing;
  const navHdr = navCol ? '<th rowspan="2" class="df-tbl__nav"></th>' : '';
  // Gantt edit mode gets a trailing per-row actions column (drag-reorder handle + delete).
  const ganttEdit = isGantt && _editing;
  const actHdr = ganttEdit ? '<th rowspan="2" class="df-tbl__actcol" aria-label="Row actions"></th>' : '';
  // Mapping-mode section colspans count the LIVE columns per section; a section C2 emptied
  // entirely (e.g. an all-unmapped diagram's target side) is skipped rather than left colspan-0.
  const primaryFolds = !isGantt && !_editing;
  const primaryCollapsed = primaryFolds && _primaryCollapsed;
  // Collapse affordance on the primary band: data-sec="primary" makes every band of the grid a toggle; the caret
  // renders once, on the FIRST band actually rendered (mapping mode's Data Sources can be C2-emptied entirely).
  let caretPlaced = false;
  const foldAttrs = () => primaryFolds ? ` data-sec="primary" role="button" tabindex="0" aria-expanded="${!primaryCollapsed}" title="Collapse or expand this section"` : '';
  const caret = () => { if (!primaryFolds || caretPlaced) return ''; caretPlaced = true; return SEC_CHEVRON; };
  const secTh = (sec, label) => {
    const n = cols.filter(c => c.section === sec).length;
    return n ? `<th colspan="${n}" class="df-tbl__sec df-tbl__sec--${sec}"${foldAttrs()}>${caret()}${label}</th>` : '';
  };
  const tier1 = (isModel || isGantt)
    ? `<tr class="df-tbl__sections">${revHdr}${navHdr}<th colspan="${cols.length}" class="df-tbl__sec df-tbl__sec--mdl"${foldAttrs()}>${caret()}${isGantt ? 'Project Plan' : 'Data Model'}</th>${actHdr}</tr>`
    : `<tr class="df-tbl__sections">${revHdr}${navHdr}
        ${secTh('src', 'Data Sources')}
        ${secTh('map', 'Data Mapping')}
        ${secTh('tgt', 'Data Targets')}
      </tr>`;
  const tier2 = `<tr class="df-tbl__cols">${cols.map((c, i) => {
    const div = starts.has(i) ? ' df-tbl__divider' : '';
    const sortable = (c.sortable && !_editing) ? ' df-tbl__th--sortable' : '';   // sorting is frozen mid-edit
    const active = (_sortKey === c.key) ? ' df-tbl__th--sorted' : '';
    const arrow = (_sortKey === c.key) ? `<span class="df-tbl__sort-ind">${_sortDir === 'desc' ? '▼' : '▲'}</span>` : '';
    const attr = (c.sortable && !_editing) ? ` data-sort="${c.key}" role="button" tabindex="0"` : '';
    return `<th class="${(div + sortable + active).trim()}"${attr}>${escHtml(c.label)}${arrow}</th>`;
  }).join('')}</tr>`;

  // Placeholders ([No Mapping Layer] / [Layer] / em-dash) render dimmed + italic.
  const cellHtml = (key, val) => {
    const s = String(val ?? '');
    const placeholder = ((key === 'srcDataLayer' || key === 'tgtDataLayer') && s.startsWith('[')) || ((key === 'expressionRule' || key === 'cardinality') && s === '—');
    return placeholder ? `<span class="df-tbl__placeholder">${escHtml(s)}</span>` : escHtml(s);
  };
  // A deprecated field is shown by striking its identity cells (API Name + Label) on
  // the relevant side. Source side keys: srcApi/srcLabel; target side: tgtApi/tgtLabel.
  const isStruck = (key, r) =>
    (r._srcDeprecated && (key === 'srcApi' || key === 'srcLabel')) ||
    (r._tgtDeprecated && (key === 'tgtApi' || key === 'tgtLabel'));
  // ── Edit mode: render an editable field cell from the DRAFT buffer ──
  // Text input / type picklist / mutually-exclusive key checkbox / Nullable checkbox — but ONLY when this
  // side has a real field on the row (so an unmapped row's empty target stays blank and no rows can be
  // conjured). Values come from the draft (the graph is untouched until Save). Returns null = not editable.
  const renderEditableCell = (key, r) => {
    // Phase 5b: Gantt plan inputs (text / date / number) from the bar draft. Dependencies + Group aren't in
    // GANTT_EDIT_COLS → null → read-only text. Duration shows the derived end−start span.
    if (isGantt) {
      const gec = GANTT_EDIT_COLS[key];
      if (!gec) return null;
      const d = r._barId && _barDraft?.get(r._barId);
      if (!d) return null;
      const bk = escHtml(String(r._barId));
      if (gec.kind === 'date') {
        const err = barSpanError(d);
        const bad = err ? ` df-tbl__input--invalid" aria-invalid="true" title="${escHtml(err)}` : '';
        // A relative axis (1.30.0) edits day numbers: Start day, and the last day the bar covers.
        if (r._relative) {
          const t = ganttAxisOf(graph.getCell(r._barId));
          const n = t ? (gec.prop === 'endDate' ? relativeEndDay(t, d.startDate, d.endDate) : relativeDay(t, d.startDate)) : null;
          return `<input type="number" min="1" step="1" class="df-tbl__input df-tbl__input--num${bad}" data-bk="${bk}" data-bprop="${gec.prop}" data-rel="1" value="${n == null ? '' : n}" />`;
        }
        // An hour-view bar edits a time too (datetime-local reads and writes 'YYYY-MM-DDTHH:MM', the stored form).
        const type = r._hourly ? 'datetime-local' : 'date';
        return `<input type="${type}" class="df-tbl__input${bad}" data-bk="${bk}" data-bprop="${gec.prop}"${r._hourly ? ' data-hourly="1" step="900"' : ''} value="${escHtml(String(d[gec.prop] ?? ''))}" />`;
      }
      if (gec.kind === 'number') {
        const v = key === 'duration' ? barDuration(d, r._hourly) : d[gec.prop];
        const val = (v == null || v === '') ? '' : escHtml(String(v));
        const rng = `${gec.min != null ? ` min="${gec.min}"` : ''}${gec.max != null ? ` max="${gec.max}"` : ''}`;
        const hourly = key === 'duration' && r._hourly ? ' data-hourly="1" step="0.25" title="Hours"' : '';
        return `<input type="number" class="df-tbl__input df-tbl__input--num" data-bk="${bk}" data-bprop="${gec.prop}"${hourly} value="${val}"${rng} />`;
      }
      if (gec.kind === 'groupSelect') {
        // Options = the bar's timeline's groups[] + an Ungrouped sentinel (value ''). No groups → read-only '—'.
        const tl = r._tlId && graph.getCell(r._tlId);
        const groups = (tl && tl.get('groups')) || [];
        if (!groups.length) return null;
        const cur = String(d.groupId ?? '');
        const opts = `<option value=""${cur === '' ? ' selected' : ''}>Ungrouped</option>` +
          groups.map(g => `<option value="${escHtml(String(g.id))}"${String(g.id) === cur ? ' selected' : ''}>${escHtml(String(g.label || 'Group'))}</option>`).join('');
        return `<select class="df-tbl__input df-tbl__select" data-bk="${bk}" data-bprop="groupId">${opts}</select>`;
      }
      if (gec.kind === 'depEdit') {
        // A button showing the current predecessor summary (or "+ Add"); opens the live ganttDep-link editor.
        const has = r.dependencies && r.dependencies !== '—';
        const lbl = has ? escHtml(String(r.dependencies)) : '+ Add';
        return `<button type="button" class="df-tbl__dep-edit${has ? '' : ' df-tbl__dep-edit--empty'}" data-bar="${bk}" title="Edit dependencies">${lbl}</button>`;
      }
      return `<input type="text" class="df-tbl__input" data-bk="${bk}" data-bprop="${gec.prop}" value="${escHtml(String(d[gec.prop] ?? ''))}" />`;
    }
    const ec = EDIT_COLS[key];
    if (!ec) return null;
    // Mapping-LEVEL cells (Mapping Type picklist + Expression text) — editable only on a mapped row.
    if (ec.kind === 'linkSelect' || ec.kind === 'linkText') {
      const linkId = r._linkId;
      const d = linkId && _linkDraft?.get(linkId);
      if (!d) return null;
      const lk = escHtml(String(linkId));
      if (ec.kind === 'linkText') {
        const v = escHtml(String(d.expressionRule ?? ''));
        return `<input type="text" class="df-tbl__input" data-link="${lk}" data-lprop="expressionRule" value="${v}" placeholder="—" />`;
      }
      const cur = String(d.mappingType ?? 'Standard');
      const opts = MAPPING_TYPES.map(t => `<option value="${escHtml(t)}"${t === cur ? ' selected' : ''}>${escHtml(t)}</option>`).join('');
      return `<select class="df-tbl__input df-tbl__select" data-link="${lk}" data-lprop="mappingType">${opts}</select>`;
    }
    const { objId, fid } = sideIds(ec.side, r);
    if (!objId || !fid) return null;
    const d = _draft?.get(draftKeyOf(objId, fid));
    if (!d) return null;
    const k = escHtml(draftKeyOf(objId, fid));
    if (ec.kind === 'text') {
      const v = escHtml(String(d[ec.prop] ?? ''));
      return `<input type="text" class="df-tbl__input" data-k="${k}" data-prop="${ec.prop}" value="${v}" />`;
    }
    if (ec.kind === 'select') {
      const cur = String(d.type ?? '');
      // Keep a legacy/custom value selectable so opening the picker can't silently retype the field.
      const types = (!cur || SF_FIELD_TYPES.includes(cur)) ? SF_FIELD_TYPES : [cur, ...SF_FIELD_TYPES];
      const opts = types.map(t => `<option value="${escHtml(t)}"${t === cur ? ' selected' : ''}>${escHtml(t)}</option>`).join('');
      return `<select class="df-tbl__input df-tbl__select" data-k="${k}" data-prop="type">${opts}</select>`;
    }
    if (ec.kind === 'key') {
      const on = d.keyType === ec.token;
      return `<button type="button" class="df-tbl__check${on ? ' is-checked' : ''}" data-k="${k}" data-key="${ec.token}" role="checkbox" aria-checked="${on}" title="${ec.token.toUpperCase()}">${ICON_CHECKBOX}</button>`;
    }
    if (ec.kind === 'bool') {   // plain boolean checkbox (Deprecated) — no interdependencies
      const on = !!d[ec.prop];
      return `<button type="button" class="df-tbl__check${on ? ' is-checked' : ''}" data-k="${k}" data-bool="${ec.prop}" role="checkbox" aria-checked="${on}" title="Deprecated">${ICON_CHECKBOX}</button>`;
    }
    // nullable — derived from required + key; forced off (and locked) when the field is a PK / FQK.
    const forced = keyImpliesRequired(d.keyType);
    const on = isNullable(d);
    return `<button type="button" class="df-tbl__check${on ? ' is-checked' : ''}${forced ? ' df-tbl__check--locked' : ''}" data-k="${k}" data-nullable role="checkbox" aria-checked="${on}"${forced ? ' disabled aria-disabled="true" title="A PK / FQK is always mandatory"' : ' title="Nullable"'}>${ICON_CHECKBOX}</button>`;
  };
  // A cell shows the brand-amber "changed" tint when its draft value differs from the session snapshot.
  const cellChanged = (key, r) => {
    if (isGantt) {
      const gec = GANTT_EDIT_COLS[key];
      if (!gec || gec.kind === 'depEdit') return false;   // deps aren't drafted → never a "changed" tint
      const d = r._barId && _barDraft?.get(r._barId), o = r._barId && _barOrig?.get(r._barId);
      if (!d || !o) return false;
      if (key === 'duration') return durationMinutes(d.startDate, d.endDate) !== durationMinutes(o.startDate, o.endDate);
      return (d[gec.prop] ?? '') !== (o[gec.prop] ?? '');
    }
    const ec = EDIT_COLS[key];
    if (!ec) return false;
    if (ec.kind === 'linkSelect' || ec.kind === 'linkText') {
      const linkId = r._linkId;
      const d = linkId && _linkDraft?.get(linkId), o = linkId && _linkOrig?.get(linkId);
      return !!d && !!o && (d[ec.prop] ?? '') !== (o[ec.prop] ?? '');
    }
    const { objId, fid } = sideIds(ec.side, r);
    if (!objId || !fid) return false;
    const dk = draftKeyOf(objId, fid);
    const d = _draft?.get(dk), o = _orig?.get(dk);
    if (!d || !o) return false;
    if (ec.kind === 'text' || ec.kind === 'select') return (d[ec.prop] ?? '') !== (o[ec.prop] ?? '');
    if (ec.kind === 'bool') return !!d[ec.prop] !== !!o[ec.prop];
    if (ec.kind === 'key') return (d.keyType === ec.token) !== (o.keyType === ec.token);
    return isNullable(d) !== isNullable(o);   // nullable
  };
  // Per-row revert button (#4) — leads each row in edit mode; shown only when the row has unsaved changes.
  // The cell always carries data-row so a live text/select edit (which doesn't re-render) can toggle the
  // button in place via updateRowRevert().
  const revertCell = (r) => !_editing ? '' :
    `<td class="df-tbl__revcol" data-row="${escHtml(rowKeyOf(r))}">${rowChanged(r) ? revertBtnHtml(r) : ''}</td>`;
  // Trailing per-row actions (gantt edit only): a drag-reorder handle + a delete button, keyed by bar id.
  const actCell = (r) => !ganttEdit ? '' :
    `<td class="df-tbl__actcol"><span class="df-tbl__act-drag" draggable="true" data-bar="${escHtml(String(r._barId))}" role="button" tabindex="0" title="Drag to reorder, or press Alt+Up / Alt+Down" aria-label="Move task (Alt+Up or Alt+Down)">${ICON_DRAG}</span><button type="button" class="df-tbl__act-del" data-bar="${escHtml(String(r._barId))}" title="Delete task" aria-label="Delete task">${ICON_TRASH}</button></td>`;
  // "+ Add task" appends to the FIRST timeline (the flat table can't disambiguate); name it when there's >1 so
  // the user knows where the task lands.
  const tls = ganttEdit ? ganttTimelines() : [];
  const addLabel = tls.length > 1 ? `+ Add task to ${escHtml(String(tls[0].get('timelineTitle') || 'Tasks'))}` : '+ Add task';
  const addRowHtml = (ganttEdit && tls.length)
    ? `<tr class="df-tbl__addrow"><td colspan="${cols.length + 2}"><button type="button" id="tbl-add-task" class="df-tbl__add-task">${addLabel}</button></td></tr>`
    : '';
  const body = (rows.length
    ? rows.map(r => `<tr${ganttEdit ? ` data-bar="${escHtml(String(r._barId))}"` : ''}${isGantt ? '' : rowAnchor(r)}${!isModel && !isGantt && !r._mapped ? ' class="df-tbl__row--unmapped"' : ''}>${revertCell(r)}${navCol ? `<td class="df-tbl__nav">${navBtnHtml(r._mapped ? { link: r._linkId } : { obj: r._srcObjId, fid: r._srcFid })}</td>` : ''}${cols.map((c, i) => {
        const div = starts.has(i) ? ' df-tbl__divider' : '';
        const center = c.center ? ' df-tbl__center' : '';
        const strike = isStruck(c.key, r) ? ' df-tbl__strike' : '';
        // The type-mismatch warning rides on the Mapping Type cell (read-only OR editable).
        const warn = (c.key === 'mappingType' && r._warn)
          ? `<span class="df-tbl__warn-wrap" title="Source type “${escHtml(r.srcType)}” ≠ target type “${escHtml(r.tgtType)}” on a Standard mapping - a Formula/Calculated transform may be required.">${ICON_WARN}</span>`
          : '';
        const ctrl = _editing ? renderEditableCell(c.key, r) : null;
        if (ctrl !== null) {
          const kind = (isGantt ? GANTT_EDIT_COLS[c.key] : EDIT_COLS[c.key])?.kind;
          const checkbox = kind === 'key' || kind === 'nullable' || kind === 'bool';
          const numCenter = isGantt && c.center;   // Duration / Progress / Assignee stay centred while editing
          const changed = cellChanged(c.key, r) ? ' df-tbl__cell--changed' : '';
          return `<td class="${('df-tbl__cell--edit' + (checkbox || numCenter ? ' df-tbl__center' : '') + div + changed).trim()}">${ctrl}${warn}</td>`;
        }
        return `<td class="${(div + center + strike).trim()}">${cellHtml(c.key, r[c.key]) + warn}</td>`;
      }).join('')}${actCell(r)}</tr>`).join('')
    : `<tr><td colspan="${cols.length + (_editing ? 1 : 0) + (ganttEdit ? 1 : 0) + (navCol ? 1 : 0)}" class="df-tbl__empty">${isGantt ? (ganttEdit && ganttTimelines().length ? 'No tasks yet - use + Add task below.' : 'No tasks on this Gantt yet - add a timeline and tasks on the canvas, then return here.') : isModel ? 'No fields yet - add objects and fields on the canvas, then return here.' : 'No mapping connectors on this diagram yet - draw field-to-field links on the canvas, then return here.'}</td></tr>`)
    + addRowHtml;

  // In edit mode the note becomes a live unsaved-change tally; otherwise a mode-specific summary.
  const changeCount = _editing ? pendingChangeCount() : 0;
  // C2: when the type column(s) collapsed (one distinct type - nothing for the type check to
  // compare), the fact they carried moves into the note line so no information is lost.
  const note = (_editing
    ? `${changeCount} unsaved change${changeCount === 1 ? '' : 's'}`
    : isGantt
      ? `${taskCount} task${taskCount === 1 ? '' : 's'}`
      : isModel
        ? `${fieldCount} field${fieldCount === 1 ? '' : 's'} across ${objectCount} object${objectCount === 1 ? '' : 's'}`
        : `${mappingCount} mapping${mappingCount === 1 ? '' : 's'} across ${objectCount} object${objectCount === 1 ? '' : 's'}` + (unmappedCount ? ` · ${unmappedCount} unmapped field${unmappedCount === 1 ? '' : 's'}` : ''))
    + (typeNote ? ` · ${typeNote}` : '');
  const toggleLabel = 'Show Unmapped Fields';   // static label; the checkbox tick shows on/off state
  const csvLabel = isGantt ? 'Export Plan to CSV' : isModel ? 'Export Schema to CSV' : 'Export Mapping to CSV';

  // Topbar — Edit mode: Cancel + Save. Model mode: Edit + CSV (no unmapped concept). Mapping mode:
  // Show-Unmapped (left) + Edit + CSV. The toggle/CSV/sort are withheld mid-edit (no row reshuffle).
  const editTitle = isGantt ? 'Edit the plan inline (name, start / end / duration, progress, assignee, group, dependencies) - add, delete and reorder tasks' : 'Edit field-level values inline (typos, names, types, keys, sample values)';
  const editBtn = `<button type="button" id="tbl-edit" class="df-tbl__csv df-tbl__push" title="${escHtml(editTitle)}">${ICON_PENCIL}<span>${isGantt ? 'Edit Plan' : 'Edit Fields'}</span></button>`;
  const csvBtn = `<button type="button" id="tbl-csv" class="df-tbl__csv" title="Export the visible rows as a CSV file">${ICON_DOWNLOAD}<span>${escHtml(csvLabel)}</span></button>`;
  // Copy as Markdown — the visible table as a GFM table on the clipboard (Confluence / Jira / Notion / GitHub).
  // Relationships CSV (model mode): its OWN file. The schema CSV is a documented per-field contract shared
  // with Save > Export to CSV (buildObjectSchemaCsv), so relationship rows never ride into it.
  const relCsvBtn = ((isModel || isMapping) && !_editing && _lastRelRows.length)
    ? `<button type="button" id="tbl-csv-rel" class="df-tbl__csv" title="Export the visible relationships as a CSV file">${ICON_DOWNLOAD}<span>Export Relationships to CSV</span></button>`
    : '';
  const mdBtn = `<button type="button" id="tbl-md" class="df-tbl__csv" title="Copy the visible table as a Markdown table - paste into Confluence, Jira, Notion or GitHub">${ICON_COPY}<span>Copy as Markdown</span></button>`;
  // C2: the Show-All-Columns toggle appears only when columns ARE auto-hidden (or the user already
  // toggled them back on and needs the way out) - a table with nothing to hide gains zero chrome.
  const colsBtn = (!isGantt && !_editing && (sup.hidden > 0 || relHidden > 0 || _showAllCols))
    ? `<button type="button" id="tbl-show-cols" class="df-toolbar__menu-item df-toolbar__menu-item--icon df-toolbar__menu-item--toggle df-tbl__toggle${_showAllCols ? ' is-checked' : ''}" title="${sup.hidden ? `${sup.hidden} all-blank column${sup.hidden === 1 ? '' : 's'} hidden - toggle the full column set` : 'Showing the full column set'}">${ICON_CHECKBOX}Show All Columns</button>`
    : '';
  const saveBlocked = _editing && isGantt && ganttDraftBlocked();
  const topbarActions = _editing
    ? `<button type="button" id="tbl-edit-cancel" class="df-tbl__csv df-tbl__push">Cancel</button>
       <button type="button" id="tbl-edit-save" class="df-tbl__csv df-tbl__csv--primary"${saveBlocked ? ` disabled title="${SAVE_BLOCKED_TITLE}"` : ''}>Save</button>`
    : isGantt
      ? `${editBtn}${mdBtn}${csvBtn}`   // Phase 5b: editable (Edit Plan + Copy MD + CSV)
      : isModel
        ? `${colsBtn}${editBtn}${mdBtn}${relCsvBtn}${csvBtn}`
        : `<button type="button" id="tbl-show-unmapped" class="df-toolbar__menu-item df-toolbar__menu-item--icon df-toolbar__menu-item--toggle df-tbl__toggle${_showUnmapped ? ' is-checked' : ''}">${ICON_CHECKBOX}${escHtml(toggleLabel)}</button>${colsBtn}${editBtn}${mdBtn}${relCsvBtn}${csvBtn}`;

  // The input renders in EVERY read-mode paint - DISABLED when there are no rows, never absent.
  // It was gated on rows.length at first ("chrome only when there is something to filter"), and that
  // gate flaked 3% of firefox edit-spec runs: the table's first paint can be EMPTY (the 80 ms
  // scheduleRerender settles the graph after the view opens), so the populated re-render ADDED the
  // input and shifted every button right of it ~188px in exactly the window between Playwright's
  // hit-test and its coordinate click - #tbl-edit clicks landed on nothing and beginEdit never ran.
  // Measured: gated = 1-2 flakes per 65 runs; unconditional = 130/130 clean. Topbar geometry must
  // not change between an empty and a populated paint of the same mode. Gantt is out by scope (see
  // the state block above). Mid-edit the whole read topbar collapses to Cancel/Save, so the input is
  // SUSPENDED, not cleared: the surviving _filterQuery re-applies when the session ends.
  const filterHtml = (!isGantt && !_editing)
    ? `<input type="search" id="tbl-filter" class="df-tbl__filter" placeholder="Filter rows" aria-label="Filter table rows" title="${escHtml(FILTER_TITLE)}" value="${escHtml(_filterQuery)}"${(rows.length || _lastRelRows.length) ? '' : ' disabled'} /><span class="df-tbl__note" id="tbl-filter-note"></span>`
    : '';

  container.innerHTML = `<div class="df-tbl${_editing ? ' df-tbl--editing' : ''}">
      <div class="df-tbl__topbar">
        <h2 class="df-tbl__title">${modeTitle()}</h2>
        <span class="df-tbl__note" id="tbl-note">${escHtml(note)}</span>
        ${filterHtml}
        ${topbarActions}
      </div>
      <div class="df-tbl__scroll">
        <table class="df-tbl__table${primaryCollapsed ? ' df-tbl__table--collapsed' : ''}"><thead>${tier1}${tier2}</thead><tbody>${body}</tbody></table>${relHtml}
      </div>
    </div>`;

  if (_editing) {
    container.querySelector('#tbl-edit-save')?.addEventListener('click', saveEdits);
    container.querySelector('#tbl-edit-cancel')?.addEventListener('click', cancelEdits);
    // Text + picklist: update the draft live and re-tint the cell in place — no re-render (keeps caret).
    container.querySelectorAll('.df-tbl__input[data-prop]').forEach(el => {
      el.addEventListener(el.tagName === 'SELECT' ? 'change' : 'input', () => onFieldInput(el));
    });
    // Phase 5b: Gantt plan inputs — text/number/date live on 'input' (caret preserved); the Group <select>
    // commits on 'change'. Start/End/Duration are interdependent; onBarInput syncs the sibling IN PLACE.
    container.querySelectorAll('.df-tbl__input[data-bprop]').forEach(el => {
      el.addEventListener(el.tagName === 'SELECT' ? 'change' : 'input', () => onBarInput(el));
    });
    // Phase 5c: Gantt structural ops (LIVE + undoable, separate from the Save/Cancel draft) — add / delete /
    // drag-reorder. Each mutates the graph then re-syncs the draft + re-renders (see the live-ops block above).
    container.querySelector('#tbl-add-task')?.addEventListener('click', () => addGanttTask(ganttTimelines()[0]?.id));
    container.querySelectorAll('.df-tbl__act-del').forEach(btn =>
      btn.addEventListener('click', () => deleteGanttBar(btn.dataset.bar)));
    container.querySelectorAll('.df-tbl__dep-edit').forEach(btn =>
      btn.addEventListener('click', () => openDepEditor(btn.dataset.bar, btn)));
    container.querySelectorAll('.df-tbl__act-drag').forEach(h => {
      h.addEventListener('dragstart', (e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', h.dataset.bar); h.closest('tr')?.classList.add('df-tbl__row--dragging'); });
      h.addEventListener('dragend', () => container.querySelectorAll('.df-tbl__row--dragging, .df-tbl__row--drag-over, .df-tbl__row--drag-over-before').forEach(r => r.classList.remove('df-tbl__row--dragging', 'df-tbl__row--drag-over', 'df-tbl__row--drag-over-before')));
      // Review L12: the keyboard path. Alt+Up / Alt+Down moves the task one row; the re-render keeps focus on this
      // handle (restoreTableView) and the new position is announced.
      h.addEventListener('keydown', (e) => {
        if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
        e.preventDefault();
        moveGanttRowByKey(h.dataset.bar, e.key === 'ArrowUp' ? -1 : 1);
      });
    });
    // The pointer's half of the target row picks the side: top half = before it, bottom half = after it. With only
    // "after", no drop could make a task the first row (review L12).
    const dropBefore = (tr, e) => { const r = tr.getBoundingClientRect(); return e.clientY < r.top + r.height / 2; };
    container.querySelectorAll('tr[data-bar]').forEach(tr => {
      tr.addEventListener('dragover', (e) => {
        e.preventDefault(); e.dataTransfer.dropEffect = 'move';
        const before = dropBefore(tr, e);
        tr.classList.toggle('df-tbl__row--drag-over-before', before);
        tr.classList.toggle('df-tbl__row--drag-over', !before);
      });
      tr.addEventListener('dragleave', () => tr.classList.remove('df-tbl__row--drag-over', 'df-tbl__row--drag-over-before'));
      tr.addEventListener('drop', (e) => {
        e.preventDefault();
        tr.classList.remove('df-tbl__row--drag-over', 'df-tbl__row--drag-over-before');
        const from = e.dataTransfer.getData('text/plain');
        if (from && from !== tr.dataset.bar) reorderGanttBar(from, tr.dataset.bar, !dropBefore(tr, e));
      });
    });
    // Mapping-level (link) Mapping Type / Expression inputs — same live-update path, keyed by link id.
    container.querySelectorAll('.df-tbl__input[data-lprop]').forEach(el => {
      el.addEventListener(el.tagName === 'SELECT' ? 'change' : 'input', () => onLinkInput(el));
    });
    // Per-row revert (#4) — re-render after resetting the row's drafts so its cells + the revert button update.
    container.querySelectorAll('.df-tbl__revert').forEach(btn => btn.addEventListener('click', () => {
      const row = _lastRows.find(x => rowKeyOf(x) === btn.dataset.row);
      if (row) revertRow(row);
    }));
    // Key / Nullable checkboxes carry interdependencies (key ↔ required ↔ nullable), so a click mutates
    // the draft then re-renders so every dependent cell + tint updates together.
    container.querySelectorAll('.df-tbl__check[data-key]').forEach(el =>
      el.addEventListener('click', () => { toggleKey(el.dataset.k, el.dataset.key); render(); }));
    container.querySelectorAll('.df-tbl__check[data-nullable]:not([disabled])').forEach(el =>
      el.addEventListener('click', () => { toggleNullable(el.dataset.k); render(); }));
    container.querySelectorAll('.df-tbl__check[data-bool]').forEach(el =>
      el.addEventListener('click', () => { toggleBool(el.dataset.k, el.dataset.bool); render(); }));
  } else {
    container.querySelector('#tbl-edit')?.addEventListener('click', beginEdit);
    container.querySelector('#tbl-show-unmapped')?.addEventListener('click', () => { _showUnmapped = !_showUnmapped; render(); });
    container.querySelector('#tbl-show-cols')?.addEventListener('click', () => { _showAllCols = !_showAllCols; render(); });
    container.querySelector('#tbl-csv')?.addEventListener('click', exportCsv);
    container.querySelector('#tbl-csv-rel')?.addEventListener('click', exportRelCsv);
    container.querySelector('#tbl-md')?.addEventListener('click', copyTableAsMarkdown);
    // [data-sort] scopes this to the schema/mapping grid: the relationships grid's sortable ths carry
    // data-relsort instead, and an unscoped selector here called toggleSort(null) on them - which reset
    // the schema sort on every relationships-header click.
    container.querySelectorAll('.df-tbl__th--sortable[data-sort]').forEach(th => {
      const key = th.getAttribute('data-sort');
      const go = () => toggleSort(key);
      th.addEventListener('click', go);
      th.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
    });
    container.querySelectorAll('.df-tbl__navbtn').forEach(b => {
      b.addEventListener('click', () => focusOnDiagram(b.getAttribute('data-link') || b.getAttribute('data-obj'), b.getAttribute('data-fid')));
    });
    container.querySelectorAll('[data-relsort]').forEach(th => {
      const key = th.getAttribute('data-relsort');
      const go = () => toggleRelSort(key);
      th.addEventListener('click', go);
      th.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
    });
    container.querySelectorAll('.df-tbl__sec[data-sec="primary"]').forEach(th => {
      const go = () => togglePrimarySection(th);
      th.addEventListener('click', go);
      th.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
    });
    const relBand = container.querySelector('.df-tbl__sec[data-sec="relationships"]');
    if (relBand) {
      const go = () => toggleRelSection(relBand);
      relBand.addEventListener('click', go);
      relBand.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
    }
    const filterEl = container.querySelector('#tbl-filter');
    filterEl?.addEventListener('input', () => {
      // The query is written IMMEDIATELY (an interleaved graph-change re-render must paint the
      // correct value=); only the row pass + the announcement are debounced. 120 ms = the stencil
      // search precedent - below the ~150 ms feels-instant threshold, still coalescing bursts.
      _filterQuery = filterEl.value;
      clearTimeout(_filterTimer);
      _filterTimer = setTimeout(() => {
        const r = applyFilter();
        if (r.active) { announce(`${r.n} of ${r.m} rows match`); _filterAnnounced = true; }
        else if (_filterAnnounced) { announce('Filter cleared'); _filterAnnounced = false; }
      }, 120);
    });
  }
  // Re-apply the surviving query after ANY re-render (sort click, graph change, edit-session end) -
  // silently: only the debounced input handler above may announce. No-ops mid-edit and in gantt/flow.
  applyFilter();
  restoreTableView(container, view, ['#tbl-add-task', '#tbl-edit']);   // a deleted last row; Save / Cancel -> Edit
}

// ── Filter + Search: the visibility pass ────────────────────────────────────
// A pure-DOM pass, deliberately NOT a re-render: render() rebuilds container.innerHTML wholesale,
// so filtering through it would destroy the input and drop focus on every keystroke. Render emits
// every row; this toggles `hidden` per <tr> and paints the counts in place. It also freezes the C2
// column set while typing - suppressColumns keeps measuring ALL rows, so columns cannot pop in and
// out per keystroke and the haystack cannot change under the query mid-type (no circularity between
// matching and suppression). Sorting composes for free: filtering is an order-preserving subset and
// sortRows is stable, so filter-then-sort equals sort-then-filter.
// Returns { active, n, m } for the debounced announcer; render()-driven re-applies ignore it.
function applyFilter() {
  const inert = { active: false, n: 0, m: 0 };
  if (!container || _editing || isGanttMode() || isFlowMode()) return inert;
  const input = container.querySelector('#tbl-filter');
  if (!input) { _filterMatches = null; return inert; }   // edit mode / gantt (no input rendered)
  // Zero rows: the input renders DISABLED for geometry stability (see filterHtml), so no query can
  // arrive - but a stale one can survive in _filterQuery. Bail before the row pass, or the
  // structural empty <tr> (which the trs selector cannot tell from a data row) gets hidden and the
  // view looks broken instead of empty.
  if (!_lastRows.length && !_lastRelRows.length) { _filterMatches = null; _relFilterMatches = null; return inert; }
  const matcher = parseFilter(_filterQuery);
  // The invalid-regex signal: a border tint + aria + a swapped tooltip, never a toast - typing
  // '/[' on the way to '/[abc]/' is the normal path this feature invites, not an error to shout at.
  input.classList.toggle('df-tbl__filter--invalid', !!matcher.invalid);
  if (matcher.invalid) { input.setAttribute('aria-invalid', 'true'); input.title = FILTER_TITLE_INVALID; }
  else { input.removeAttribute('aria-invalid'); input.title = FILTER_TITLE; }
  const tbody = container.querySelector('.df-tbl__table tbody');
  if (!tbody) return inert;
  const trs = [...tbody.querySelectorAll('tr:not(.df-tbl__nomatch)')];
  const noteEl = container.querySelector('#tbl-filter-note');
  let nomatch = tbody.querySelector('.df-tbl__nomatch');
  if (matcher.empty) {
    trs.forEach(tr => { tr.hidden = false; });
    nomatch?.remove();
    if (noteEl) noteEl.textContent = '';
    _filterMatches = null;
    filterRelGrid(matcher);
    return inert;
  }
  const cols = _lastCols || [];
  const matched = [];
  // Guarded: with ZERO schema rows the tbody holds only the structural empty <tr>, which must stay visible
  // while a query narrows the relationships grid below.
  if (_lastRows.length) trs.forEach((tr, i) => {
    const row = _lastRows[i];   // render() emits rows in _lastRows order, 1:1 (read mode, non-empty)
    const hit = !!row && rowMatchesFilter(row, cols, matcher);
    tr.hidden = !hit;
    if (hit && row) matched.push(row);
  });
  _filterMatches = matched;
  filterRelGrid(matcher);
  // The structural #tbl-note is NEVER rewritten - the measured counts stay the structural truth;
  // the filtered tally lives in its own span beside the input.
  if (noteEl) noteEl.textContent = `${matched.length} of ${_lastRows.length} rows`;
  if (!matched.length && _lastRows.length) {
    // The no-matches line is inserted LAZILY (never emitted by render) so the tbody row count stays
    // the structural truth for everything that counts rows. Its copy QUOTES the live query - which
    // is what distinguishes it from the structural empty state (whose copy never quotes anything).
    if (!nomatch) {
      nomatch = document.createElement('tr');
      nomatch.className = 'df-tbl__nomatch';
      nomatch.appendChild(Object.assign(document.createElement('td'), { className: 'df-tbl__empty df-tbl__nomatch-cell' }));
      tbody.appendChild(nomatch);
    }
    const td = nomatch.querySelector('td');
    td.colSpan = (cols.length || 1) + 1;   // + the nav column (applyFilter runs in read mode only)
    td.textContent = `No rows match "${_filterQuery.trim()}".`;   // textContent - no HTML injection path
  } else {
    nomatch?.remove();
  }
  return { active: true, n: matched.length, m: _lastRows.length };
}

// Both renderers' filters clear together on a graph swap - see the init() wiring for why `reset`
// is the right (and sufficient) signal.
function clearFilterOnReset() {
  clearTimeout(_filterTimer);
  _filterTimer = null;
  _filterQuery = '';
  _filterMatches = null;
  _filterAnnounced = false;
  resetFlowTableFilter();
}

// ── Edit session lifecycle ──────────────────────────────────────────────────

// Open the session: snapshot every editable field referenced by the current rows into a frozen `_orig`
// + a mutable `_draft`, lock undo/redo, and re-render into edit mode.
function beginEdit() {
  if (_editing) return;
  // Gantt: drop any active column sort on entering Edit Plan. Drag-reorder rewrites `order` against the natural
  // ganttRowLayout sequence, so a sorted view (where visible order ≠ order sequence) would mis-slot the drop.
  // Editing the plan inherently wants the true plan order (matches the timeline panel, which never sorts).
  if (isGanttMode()) _sortKey = null;
  buildDraft();
  _editing = true;
  setLocked(true);    // (#7) undo/redo can't run mid-edit — the draft is the only pending change
  render();
  // Land on the first editable cell. Only here, on entering the session: every edit-mode re-render (a checkbox, a
  // revert, a plan add) used to do it too, which jumped the table to row 1 (review L3).
  container.querySelector('.df-tbl__input')?.focus();
}

// Snapshot the editable props of each field that appears (as source or target) in the rendered rows.
// Keyed objId::fid so a field denormalised across N rows is snapshot once.
function buildDraft() {
  _draft = new Map();
  _orig = new Map();
  _linkDraft = new Map();
  _linkOrig = new Map();
  _barDraft = new Map();
  _barOrig = new Map();
  // Phase 5b: snapshot each Gantt bar's editable props once (keyed by bar id), then bail — gantt uses its
  // own draft only. Duration is not stored (derived from start/end); progress kept as a number ('' = unset).
  if (isGanttMode()) {
    for (const r of _lastRows) {
      if (!r._barId || _barDraft.has(r._barId)) continue;
      const bar = graph.getCell(r._barId);
      if (!bar) continue;
      const prog = bar.get('progress');
      const s = {
        taskLabel: bar.get('taskLabel') || bar.attr('label/text') || '',
        startDate: bar.get('startDate') || '',
        endDate: bar.get('endDate') || '',
        progress: (prog == null || prog === '') ? '' : Number(prog),
        assignee: bar.get('assignee') || '',
        groupId: bar.get('groupId') || null,
        _tlId: r._tlId,
      };
      _barOrig.set(r._barId, { ...s });
      _barDraft.set(r._barId, { ...s });
    }
    return;
  }
  const snap = (objId, fid) => {
    if (!objId || !fid) return;
    const key = draftKeyOf(objId, fid);
    if (_draft.has(key)) return;
    const f = fieldOf(graph.getCell(objId), fid);
    if (!f) return;
    const s = { objId, fid, apiName: f.apiName || '', label: f.label || '', type: f.type || '', sampleValues: f.sampleValues || '', keyType: f.keyType || null, required: !!f.required, length: f.length || '', deprecated: !!f.deprecated };
    _orig.set(key, { ...s });
    _draft.set(key, { ...s });
  };
  // Mapping-link props (Mapping Type + Expression). Snapshot the EFFECTIVE expression the row shows
  // (prop → legacy fallback → visual label) so the input opens on the current text.
  const snapLink = (linkId) => {
    if (!linkId || _linkDraft.has(linkId)) return;
    const l = graph.getCell(linkId);
    if (!l) return;
    const s = { linkId, mappingType: mappingTypeOf(l), expressionRule: (l.prop('expressionRule') || l.prop('mappingLabel') || linkLabelText(l) || '').trim() };
    _linkOrig.set(linkId, { ...s });
    _linkDraft.set(linkId, { ...s });
  };
  for (const r of _lastRows) { snap(r._srcObjId, r._srcFid); snap(r._tgtObjId, r._tgtFid); snapLink(r._linkId); }
}

// True when a draft field differs from its snapshot on any editable prop (required compared as a boolean).
const fieldDirty = (d, o) => !!o && EDIT_PROPS.some(p => (BOOL_PROPS.has(p) ? !!d[p] !== !!o[p] : (d[p] ?? '') !== (o[p] ?? '')));

// Number of fields whose draft differs from the snapshot — counted per field (not per cell), so a
// denormalised field or a coupled key+nullable flip still reads as a single changed field.
function pendingChangeCount() {
  if (isGanttMode()) {
    if (!_barDraft || !_barOrig) return 0;
    let n = 0;
    for (const [id, d] of _barDraft) if (barDirty(d, _barOrig.get(id))) n++;
    return n;
  }
  if (!_draft || !_orig) return 0;
  let n = 0;
  for (const [key, d] of _draft) if (fieldDirty(d, _orig.get(key))) n++;
  if (_linkDraft) for (const [id, d] of _linkDraft) if (linkDirty(d, _linkOrig.get(id))) n++;
  return n;
}

// Close the session: optionally commit the draft (one history entry), then drop the buffers + unlock
// undo/redo. Re-renders out of edit mode when the table is showing.
function endEditSession(commit) {
  if (commit) applyEdits();
  _editing = false;
  _draft = null;
  _orig = null;
  _linkDraft = null;
  _linkOrig = null;
  _barDraft = null;
  _barOrig = null;
  setLocked(false);   // (#10) buttons live again — Save's batch (if any) is now the top undo entry
  if (_active) render();
}

// Save/Cancel handlers for the staged edit overlay (wired to #tbl-edit-save/#tbl-edit-cancel above).
// Internal-only — the external edit-session API is guardLeave (below), wired via tabs.setSwitchGuard.
function saveEdits() { if (_editing && !(isGanttMode() && ganttDraftBlocked())) endEditSession(true); }
function cancelEdits() { if (_editing) endEditSession(false); }

// Commit the draft → graph: for every field whose draft differs from its snapshot, write the merged props
// back, grouped per object into ONE `fields` set, all inside a single undo batch (#10). Existing fields
// only — nothing is added or removed. `_applying` suppresses the diagram-edit watcher (#9).
function applyEdits() {
  if (isGanttMode()) { applyGanttEdits(); return; }
  if (!graph || !_draft || !_orig) return;
  const byObj = new Map();   // objId -> Map(fid -> draftState)
  for (const [key, d] of _draft) {
    if (!fieldDirty(d, _orig.get(key))) continue;
    if (!byObj.has(d.objId)) byObj.set(d.objId, new Map());
    byObj.get(d.objId).set(d.fid, d);
  }
  const linkChanges = [...(_linkDraft || new Map())].filter(([id, d]) => linkDirty(d, _linkOrig.get(id)));
  if (!byObj.size && !linkChanges.length) return;
  _applying = true;
  startBatch();
  try {
    for (const [objId, changes] of byObj) {
      const o = graph.getCell(objId);
      if (!o?.get) continue;
      const fields = (o.get('fields') || []).map(f => {
        const d = f?.fid && changes.get(f.fid);
        if (!d) return f;
        const merged = { ...f };
        for (const p of EDIT_PROPS) merged[p] = d[p];   // writes every editable prop from the draft
        return merged;
      });
      o.set('fields', fields);   // DataObjectView re-renders the field rows; no resize (count is unchanged)
    }
    // Mapping-level props (one undo batch with the field writes). syncMappingTypeBadge runs off the
    // change:mappingType handler; the expression note is plain prop state read back by buildData.
    for (const [linkId, d] of linkChanges) {
      const l = graph.getCell(linkId);
      if (!l?.prop) continue;
      const o = _linkOrig.get(linkId);
      if (d.mappingType !== o.mappingType) l.prop('mappingType', d.mappingType);
      if ((d.expressionRule || '') !== (o.expressionRule || '')) l.prop('expressionRule', d.expressionRule);
    }
  } finally {
    endBatch();
    _applying = false;
  }
}

// Phase 5b: commit the Gantt plan draft → graph. For every bar whose draft differs, write the five primitive
// props back (label also mirrored to the on-bar text, assignee to its label), grow each timeline whose dates were
// written and re-derive geometry ONCE per timeline - all in ONE undo batch, with `_applying` suppressing the
// diagram-edit watcher.
function applyGanttEdits() {
  if (!graph || !_barDraft || !_barOrig) return;
  const dirty = [...(_barDraft)].filter(([id, d]) => barDirty(d, _barOrig.get(id)));
  if (!dirty.length) return;
  _applying = true;
  startBatch();
  const regroup = new Set();   // timelines whose bar grouping changed → re-slot after the writes
  const touched = new Set();   // every timeline a written bar belongs to → one layout pass
  const dated = new Map();     // timeline → the earliest Start written on it (null: only Ends) → grow to the typed dates
  try {
    for (const [id, d] of dirty) {
      const bar = graph.getCell(id);
      if (!bar?.set) continue;
      const o = _barOrig.get(id);
      if (d.taskLabel !== o.taskLabel) { bar.set('taskLabel', d.taskLabel); bar.attr('label/text', d.taskLabel); }
      // Invalid dates are never written (the table's Save is disabled for them; this covers the leave guard's Save).
      let wroteDate = false, wroteStart = null;
      if (!barSpanError(d)) {
        if (d.startDate !== o.startDate) { bar.set('startDate', d.startDate); wroteDate = true; wroteStart = d.startDate; }
        if (d.endDate !== o.endDate) { bar.set('endDate', d.endDate); wroteDate = true; }
      }
      if ((d.progress ?? '') !== (o.progress ?? '')) bar.set('progress', d.progress === '' ? 0 : clampInt(d.progress, 0, 100));
      if (d.assignee !== o.assignee) { bar.set('assignee', d.assignee); bar.attr('assigneeLabel/text', d.assignee); }
      const tl = (d._tlId && graph.getCell(d._tlId)) || ganttTimelineFor(bar);
      if ((d.groupId ?? null) !== (o.groupId ?? null)) { bar.set('groupId', d.groupId || null); if (tl) regroup.add(tl.id); }
      if (tl) touched.add(tl);
      if (tl && wroteDate) { const was = dated.get(tl) || null; dated.set(tl, !wroteStart || (was && was < wroteStart) ? was : wroteStart); }
    }
    // A typed date past either end grows the timeline, as a drag past the right edge does (review L5): a later End
    // ran the bar past the axis, an earlier Start drew it over the task list. Only a Save that wrote a date grows, and
    // the start moves back only to a typed Start: a rename-only Save pulled the axis back to an old Day Marker. Then
    // x/width from the new dates (Y from order), one pass per timeline rather than one per bar (review L10).
    for (const [tl, leftTo] of dated) growTimelineToFitDates(tl, { leftTo });
    for (const tl of touched) layoutTimelineTasks(tl);
    // A group change moves the bar into its group's section → renumber orders + re-layout that timeline.
    for (const tlId of regroup) { const tl = graph.getCell(tlId); if (tl) resequenceGanttOrders(tl); }
  } finally {
    endBatch();
    _applying = false;
  }
}

// ── Live structural ops (Phase 5c) — Add / Delete / Reorder ─────────────────
// Unlike the cell-value edits (which are drafted and committed on Save), these mutate the graph IMMEDIATELY,
// each as its own undo entry, then re-sync the bar draft + re-render. Safe during a session: scheduleRerender
// is inert while _editing, and onDiagramSchemaEdit early-returns while the table is _active, so neither races.

// Every timeline in the active Gantt tab, and the default target for "+ Add task" (the first one — a Gantt
// almost always has exactly one timeline; the flat table can't disambiguate more, so the first wins).
const ganttTimelines = () => graph.getElements().filter(e => e.get('type') === 'sf.GanttTimeline');

// Review L12: Alt+Up / Alt+Down on a row's handle moves the task one row, within its timeline. Next to a task of the
// same group it swaps places; at a group edge it crosses into the neighbouring group and lands at that group's edge
// (the drag's group adoption), so every row is reachable one step at a time.
function moveGanttRowByKey(barId, dir) {
  const rows = [...container.querySelectorAll('tbody tr[data-bar]')].map(tr => tr.dataset.bar);
  const i = rows.indexOf(barId), nbId = rows[i + dir];
  const bar = graph.getCell(barId), nb = nbId && graph.getCell(nbId);
  if (!bar || !nb) return;
  const sameGroup = (bar.get('groupId') || null) === (nb.get('groupId') || null);
  if (!reorderGanttBar(barId, nbId, dir > 0 ? sameGroup : !sameGroup)) return;
  const now = [...container.querySelectorAll('tbody tr[data-bar]')].map(tr => tr.dataset.bar);
  announce(`${bar.get('taskLabel') || 'Task'} moved to row ${now.indexOf(barId) + 1} of ${now.length}`);
}

// Re-sync the bar draft to the LIVE graph after a structural op: drop drafts for removed bars, snapshot any
// new bar (fresh orig === draft so it isn't falsely "changed"), and preserve every in-progress edit.
function syncGanttDraft() {
  if (!isGanttMode() || !_barDraft || !_barOrig) return;
  const bars = graph.getElements().filter(e => e.get('type') === 'sf.GanttTask');
  const live = new Set(bars.map(b => b.id));
  for (const id of [..._barDraft.keys()]) if (!live.has(id)) { _barDraft.delete(id); _barOrig.delete(id); }
  for (const bar of bars) {
    if (_barDraft.has(bar.id)) {
      // A structural op can mutate a DRAFTED prop on an existing bar (a cross-group drag-reorder sets groupId).
      // Reconcile the baseline to the live value; follow it in the draft too ONLY if the user hadn't already
      // edited that cell (so an in-progress Group pick isn't clobbered) — otherwise the select would show the
      // stale group and a re-pick of it would Save as a no-op.
      const o = _barOrig.get(bar.id), d = _barDraft.get(bar.id);
      const liveGid = bar.get('groupId') || null;
      if ((o.groupId ?? null) !== liveGid) {
        if ((d.groupId ?? null) === (o.groupId ?? null)) d.groupId = liveGid;
        o.groupId = liveGid;
      }
      continue;
    }
    const prog = bar.get('progress');
    const s = {
      taskLabel: bar.get('taskLabel') || bar.attr('label/text') || '',
      startDate: bar.get('startDate') || '', endDate: bar.get('endDate') || '',
      progress: (prog == null || prog === '') ? '' : Number(prog),
      assignee: bar.get('assignee') || '', groupId: bar.get('groupId') || null,
      _tlId: ganttTimelineFor(bar)?.id,
    };
    _barOrig.set(bar.id, { ...s });
    _barDraft.set(bar.id, { ...s });
  }
}


// ── Draft mutators (called from the in-cell controls) ───────────────────────

// Text / picklist input → write the draft prop, re-tint the cell in place, refresh the change tally.
function onFieldInput(el) {
  const d = _draft?.get(el.dataset.k);
  if (!d) return;
  d[el.dataset.prop] = el.value;
  const td = el.closest('td');
  if (td) {
    const o = _orig?.get(el.dataset.k);
    td.classList.toggle('df-tbl__cell--changed', !!o && (d[el.dataset.prop] ?? '') !== (o[el.dataset.prop] ?? ''));
  }
  updateRowRevert(el.closest('tr'));
  refreshChangeCount();
}

// Phase 5b: a Gantt cell input → write the bar draft (live, no re-render → caret preserved). Start/End/Duration
// are interdependent (Duration = End − Start; editing Duration rewrites End), so the sibling cell's value + tint
// are synced IN PLACE. Name / Progress / Assignee just update their own cell.
const sibHourly = (el) => el.dataset.hourly || el.closest('tr')?.querySelector('.df-tbl__input[data-hourly]');
function onBarInput(el) {
  const bk = el.dataset.bk, prop = el.dataset.bprop;
  const d = _barDraft?.get(bk), o = _barOrig?.get(bk);
  if (!d) return;
  const hourly = !!sibHourly(el);
  if (prop === 'duration') d.endDate = hourly
    ? addMinutesISO(d.startDate, Math.max(0, Math.round((Number(el.value) || 0) * 4)) * 15)   // hours, to the quarter
    : addDaysISO(d.startDate, Math.max(0, Math.round(Number(el.value) || 0)));
  else if (el.dataset.rel) {
    // A day number on a relative axis (1.30.0) writes the date: an End day is the bar's last day, its endDate the edge.
    const t = ganttAxisOf(graph.getCell(bk)), n = Math.round(Number(el.value));
    const iso = t && n >= 1 ? relativeDayISO(t, prop === 'endDate' ? n + 1 : n) : null;
    if (iso) d[prop] = iso;
  }
  else if (prop === 'progress') d.progress = el.value === '' ? '' : clampInt(el.value, 0, 100);
  else if (prop === 'groupId') d.groupId = el.value || null;   // '' = Ungrouped → null (matches the model)
  else d[prop] = el.value;

  const tr = el.closest('tr');
  const sib = (bp) => [...(tr?.querySelectorAll('.df-tbl__input[data-bprop]') || [])].find(x => x.dataset.bk === bk && x.dataset.bprop === bp);
  const retint = (input, p) => { const td = input?.closest('td'); if (td) td.classList.toggle('df-tbl__cell--changed', !!o && barColChanged(d, o, p)); };
  // Keep the interdependent sibling consistent (value + tint), without a re-render.
  if (prop === 'startDate' || prop === 'endDate') { const e = sib('duration'); if (e) { e.value = barDuration(d, hourly) ?? ''; retint(e, 'duration'); } }
  else if (prop === 'duration') {
    const e = sib('endDate');
    if (e) {
      const t = e.dataset.rel && ganttAxisOf(graph.getCell(bk));
      e.value = t ? (relativeEndDay(t, d.startDate, d.endDate) ?? '') : (d.endDate || '');
      retint(e, 'endDate');
    }
  }
  retint(el, prop);
  if (prop === 'startDate' || prop === 'endDate' || prop === 'duration') {
    const err = barSpanError(d);
    flagDateInput(sib('startDate'), err);
    flagDateInput(sib('endDate'), err);
  }
  updateRowRevert(tr);
  refreshChangeCount();
}

// Mapping-level (link) Mapping Type / Expression input → write the link draft, re-tint, refresh the tally.
function onLinkInput(el) {
  const d = _linkDraft?.get(el.dataset.link);
  if (!d) return;
  d[el.dataset.lprop] = el.value;
  const td = el.closest('td');
  if (td) {
    const o = _linkOrig?.get(el.dataset.link);
    td.classList.toggle('df-tbl__cell--changed', !!o && (d[el.dataset.lprop] ?? '') !== (o[el.dataset.lprop] ?? ''));
  }
  updateRowRevert(el.closest('tr'));
  refreshChangeCount();
}

// ── Per-row revert (#4) ─────────────────────────────────────────────────────
// A row's stable identity: its mapping link (mapped row) or its source field key (unmapped row).
const rowKeyOf = (r) => isGanttMode() ? String(r._barId || '') : r._mapped ? String(r._linkId || '') : draftKeyOf(r._srcObjId || '', r._srcFid || '');
const revertBtnHtml = (r) => `<button type="button" class="df-tbl__revert" data-row="${escHtml(rowKeyOf(r))}" title="Revert this row to its original values" aria-label="Revert row">${ICON_UNDO}</button>`;
// Live-toggle a row's revert button after a text/select edit (those don't re-render, to keep the caret):
// show it the moment the row becomes changed, drop it when it returns to pristine.
function updateRowRevert(tr) {
  const cell = tr?.querySelector('.df-tbl__revcol');
  if (!cell) return;
  const row = _lastRows.find(x => rowKeyOf(x) === cell.dataset.row);
  if (!row) return;
  const changed = rowChanged(row), has = !!cell.querySelector('.df-tbl__revert');
  if (changed && !has) {
    cell.innerHTML = revertBtnHtml(row);
    cell.querySelector('.df-tbl__revert').addEventListener('click', () => revertRow(row));
  } else if (!changed && has) {
    cell.innerHTML = '';
  }
}
const rowFieldKeys = (r) => {
  const keys = [];
  if (r._srcObjId && r._srcFid) keys.push(draftKeyOf(r._srcObjId, r._srcFid));
  if (r._tgtObjId && r._tgtFid) keys.push(draftKeyOf(r._tgtObjId, r._tgtFid));
  return keys;
};
// True when any of the row's field/link drafts differ from their snapshot.
function rowChanged(r) {
  if (isGanttMode()) { const d = r._barId && _barDraft?.get(r._barId); return !!d && barDirty(d, _barOrig?.get(r._barId)); }
  if (!_draft) return false;
  for (const k of rowFieldKeys(r)) { const d = _draft.get(k), o = _orig.get(k); if (d && o && fieldDirty(d, o)) return true; }
  if (r._linkId && _linkDraft) { const d = _linkDraft.get(r._linkId), o = _linkOrig.get(r._linkId); if (d && o && linkDirty(d, o)) return true; }
  return false;
}
// Reset just this row's field + link drafts back to their snapshots (a denormalised field reverts on
// every row it appears in — they share one draft entry), then re-render.
function revertRow(r) {
  if (isGanttMode()) {
    if (r._barId && _barDraft?.has(r._barId) && _barOrig?.has(r._barId)) _barDraft.set(r._barId, { ..._barOrig.get(r._barId) });
    render();
    return;
  }
  if (!_draft) return;
  for (const k of rowFieldKeys(r)) if (_draft.has(k) && _orig.has(k)) _draft.set(k, { ..._orig.get(k) });
  if (r._linkId && _linkDraft?.has(r._linkId) && _linkOrig?.has(r._linkId)) _linkDraft.set(r._linkId, { ..._linkOrig.get(r._linkId) });
  render();
}

// Key checkbox (pk/fk/fqk) — mutually exclusive, so checking one clears the others (a field has ONE
// keyType). A PK / FQK is inherently mandatory → auto-mark required (mirrors the diagram field editor).
function toggleKey(key, token) {
  const d = _draft?.get(key);
  if (!d) return;
  if (d.keyType === token) d.keyType = null;
  else { d.keyType = token; if (keyImpliesRequired(token)) d.required = true; }
}

// Nullable checkbox — the inverse of required. No-op for a PK / FQK (always mandatory; the box is locked).
function toggleNullable(key) {
  const d = _draft?.get(key);
  if (!d || keyImpliesRequired(d.keyType)) return;
  d.required = isNullable(d);   // was nullable → become required (not-nullable), and vice-versa
}

// Plain boolean checkbox (Deprecated) — flip the draft prop.
function toggleBool(key, prop) {
  const d = _draft?.get(key);
  if (d) d[prop] = !d[prop];
}

function refreshChangeCount() {
  const el = container?.querySelector('#tbl-note');
  if (!el) return;
  const n = pendingChangeCount();
  el.textContent = `${n} unsaved change${n === 1 ? '' : 's'}`;
  // Review L8: Save waits until every changed Start / End pair is valid.
  const save = isGanttMode() && container.querySelector('#tbl-edit-save');
  if (save) {
    const blocked = ganttDraftBlocked();
    save.disabled = blocked;
    if (blocked) save.title = SAVE_BLOCKED_TITLE; else save.removeAttribute('title');
  }
}

// ── Leave / dual-source guards ──────────────────────────────────────────────

// (#8) Tab-switch veto: with a session open, block the switch and prompt Save / Discard / Keep editing.
// `proceed` re-runs the original switch once the user resolves (Save or Discard closes the session first).
export function guardLeave(proceed) {
  if (!_editing) return true;     // nothing pending — allow the switch
  if (pendingChangeCount() === 0) { endEditSession(false); return true; }   // empty session — drop it silently, allow the switch
  if (_guardOpen) return false;   // already prompting — just block
  showEditGuard('leave', proceed);
  return false;
}

// (#9) A schema edit landed in the diagram view while a session is open elsewhere — surface the conflict.
function onDiagramSchemaEdit() {
  if (!_editing || _active || _applying || _guardOpen) return;
  if (pendingChangeCount() === 0) { endEditSession(false); return; }   // no table edits to protect — just drop the session
  showEditGuard('diagram', null);
}

// (#5) "Keep editing" in the diagram-edit guard: undo the change the user just made in the diagram view
// (it's the top history entry — recording isn't blocked, only undo execution) and keep the session open.
// Momentarily lift the undo lock, suppress the watcher during the revert, then re-lock.
function revertDiagramEdit() {
  setLocked(false);
  _applying = true;
  try { undo(); } finally { _applying = false; setLocked(true); }
}

// A graph swap (tab close/switch, session restore, import-replace) makes the draft meaningless — drop it
// silently so it can't zombie the undo lock or write into the wrong graph.
function abortSessionOnReset() {
  if (!_editing) return;
  _editing = false;
  _draft = null;
  _orig = null;
  _linkDraft = null;
  _linkOrig = null;
  setLocked(false);
}

// Shared Save / Discard overlay. `mode` 'leave' (tab switch) offers a third "Keep editing"; 'diagram'
// (dual-source) forces a resolution. `proceed` (leave mode) continues the blocked navigation afterwards.
function showEditGuard(mode, proceed) {
  if (_guardOpen) return;
  _guardOpen = true;
  const n = pendingChangeCount();
  const plural = n === 1 ? '' : 's';
  // Each button NAMES its target so it's unambiguous which changes it affects — important in 'diagram'
  // mode, where the user just edited the DIAGRAM. Discard/Save always act on the TABLE edits; the left
  // button is mode-specific: 'leave' aborts the tab switch ("Keep editing"); 'diagram' undoes the
  // just-made diagram change (#5) and returns to the table.
  const keepLabel = mode === 'diagram' ? 'Undo diagram change' : 'Keep editing';
  const { body, footer, close } = buildModal({
    title: 'Unsaved table edits',
    className: 'df-confirm-modal',
    zIndex: 10002,
    width: '520px',          // fit the explicit "… table edits" labels on one row
    showClose: false,
    dialogClass: 'df-confirm-modal__dialog',
    bodyClass: 'df-confirm-modal__body',
    footerClass: 'df-confirm-modal__footer',
    footerHtml: `<button type="button" class="df-modal__btn df-tbl-guard__keep" style="margin-right:auto">${escHtml(keepLabel)}</button>
      <button type="button" class="df-modal__btn df-modal__btn--danger df-tbl-guard__discard">Discard table edits</button>
      <button type="button" class="df-modal__btn df-modal__btn--primary df-tbl-guard__save">Save table edits</button>`,
    onClose: () => { _guardOpen = false; },
  });
  body.textContent = mode === 'diagram'
    ? `You have ${n} unsaved edit${plural} in the table, and you just changed the diagram too. Save or discard your table edits (the diagram change stays), or undo the diagram change to keep editing the table.`
    : `You have ${n} unsaved edit${plural} in the table. Save them to the diagram or discard them before leaving this tab.`;
  // Review S6-7: an invalid date blocks the table's own Save, but this Save went ahead and dropped those dates without
  // a word (applyGanttEdits writes a valid span only). It is off too until the dates are fixed.
  if (isGanttMode() && ganttDraftBlocked()) {
    body.textContent += ' Some dates are invalid, so Save is off until you fix the highlighted dates in the table.';
    const save = footer.querySelector('.df-tbl-guard__save');
    save.disabled = true;
    save.title = SAVE_BLOCKED_TITLE;
  }
  footer.querySelector('.df-tbl-guard__keep').addEventListener('click', () => {
    close();
    if (mode === 'diagram') { revertDiagramEdit(); _requestTableView?.(); }   // undo the diagram edit + go back to the table
  });
  footer.querySelector('.df-tbl-guard__discard').addEventListener('click', () => { close(); endEditSession(false); proceed?.(); });
  footer.querySelector('.df-tbl-guard__save').addEventListener('click', () => { close(); endEditSession(true); proceed?.(); });
}

function toggleSort(key) {
  if (_sortKey === key) {
    if (_sortDir === 'asc') _sortDir = 'desc';
    else { _sortKey = null; _sortDir = 'asc'; }   // asc → desc → unsorted
  } else {
    _sortKey = key; _sortDir = 'asc';
  }
  render();
}

// ── Relationships grid (model mode, 1.23.2) ─────────────────────────────────
function toggleRelSort(key) {
  if (_relSort.key === key) {
    if (_relSort.dir === 'asc') _relSort.dir = 'desc';
    else _relSort = { key: null, dir: 'asc' };   // asc → desc → unsorted, like toggleSort
  } else {
    _relSort = { key, dir: 'asc' };
  }
  render();
}

// In-place flip, never a re-render (flow-table's rule): a re-render would drop keyboard focus from the band
// mid-Enter, and the in-place flip composes with the filter for free - collapse hides the tbody wholesale
// while the per-row `hidden` underneath stays untouched.
// Same in-place flip for the primary grid; every band of a mapping-mode grid shares the one table, so the
// class toggles once on the table and aria-expanded is mirrored onto each band.
function togglePrimarySection(th) {
  _primaryCollapsed = !_primaryCollapsed;
  const table = th.closest('table');
  table.classList.toggle('df-tbl__table--collapsed', _primaryCollapsed);
  table.querySelectorAll('.df-tbl__sec[data-sec="primary"]').forEach(b => b.setAttribute('aria-expanded', String(!_primaryCollapsed)));
}

function toggleRelSection(th) {
  _relCollapsed = !_relCollapsed;
  th.closest('table').classList.toggle('df-tbl__table--collapsed', _relCollapsed);
  th.setAttribute('aria-expanded', String(!_relCollapsed));
}

// The band renders on EVERY model-mode paint, rows or none, and carries its insight on the band (one fact, one
// home - the flow rule): a collapsed zero section must still say what it holds. The insight is also stashed
// on the seccount span so filterRelGrid can restore it in place when the query clears.
// One "Show on the diagram" button: a link id, or an object id with the field to light. A row that names neither
// keeps an empty cell, so the column stays aligned.
// Row anchors for the properties panel's "Show in Table view" (showRowsInTable, properties/widgets.js): the object and field
// a row lists and, on a mapped row, its link and the target object, so a target object finds its rows too. The
// Relationships table's rows carry data-link already.
function rowAnchor(r) {
  const a = (k, v) => (v ? ` ${k}="${escHtml(String(v))}"` : '');
  return a('data-obj', r._srcObjId) + a('data-fid', r._srcFid) + (r._mapped ? a('data-tobj', r._tgtObjId) + a('data-link', r._linkId) : '');
}

function navBtnHtml({ link, obj, fid }) {
  const attrs = link ? `data-link="${escHtml(String(link))}"` : obj ? `data-obj="${escHtml(String(obj))}"${fid ? ` data-fid="${escHtml(String(fid))}"` : ''}` : '';
  // The tab type's own icon: the Flow table's ICON_DIAGRAM is the flow spine, which reads oddly beside an ERD.
  const icon = `<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">${diagramTypeIconMarkup(isModelMode() ? 'datamodel' : 'datamapping')}</svg>`;
  return attrs ? `<button type="button" class="df-tbl__navbtn" ${attrs} aria-label="Show on the diagram" title="Show on the diagram">${icon}</button>` : '';
}

function relTableHtml(rows, cols, { relationshipCount, objectLevelCount, fieldLevelCount }) {
  const relNav = !_editing;
  const insight = `${relationshipCount} relationship${relationshipCount === 1 ? '' : 's'} (${objectLevelCount} object-level, ${fieldLevelCount} field-level)`;
  const tier1 = `<tr class="df-tbl__sections">${relNav ? '<th rowspan="2" class="df-tbl__nav"></th>' : ''}<th colspan="${cols.length}" class="df-tbl__sec df-tbl__sec--rel" data-sec="relationships" role="button" tabindex="0" aria-expanded="${!_relCollapsed}" title="Collapse or expand this section">${SEC_CHEVRON}Relationships<span class="df-tbl__seccount" data-insight="${escHtml(insight)}"> · ${escHtml(insight)}</span></th></tr>`;
  const tier2 = `<tr class="df-tbl__cols">${cols.map(c => {
    const sorted = _relSort.key === c.key;
    const cls = (((c.sortable && !_editing) ? ' df-tbl__th--sortable' : '') + (sorted ? ' df-tbl__th--sorted' : '')).trim();
    const arrow = sorted ? `<span class="df-tbl__sort-ind">${_relSort.dir === 'desc' ? '▼' : '▲'}</span>` : '';
    const attr = (c.sortable && !_editing) ? ` data-relsort="${c.key}" role="button" tabindex="0"` : '';
    return `<th class="${cls}"${attr}>${escHtml(c.label)}${arrow}</th>`;
  }).join('')}</tr>`;
  const body = rows.length
    ? rows.map(r => `<tr data-link="${escHtml(String(r._linkId))}">${relNav ? `<td class="df-tbl__nav">${navBtnHtml({ link: r._linkId })}</td>` : ''}${cols.map(c => {
        const raw = String(r[c.key] ?? '');
        // A deprecated endpoint field strikes, as the schema grid strikes that field's own row.
        const strike = ((c.key === 'fromField' && r._fromDeprecated) || (c.key === 'toField' && r._toDeprecated)) ? ' class="df-tbl__strike"' : '';
        const val = (c.key === 'cardinality' && raw === '—') ? `<span class="df-tbl__placeholder">${escHtml(raw)}</span>` : escHtml(raw);
        return `<td${strike}>${val}</td>`;
      }).join('')}</tr>`).join('')
    : `<tr><td colspan="${cols.length + (relNav ? 1 : 0)}" class="df-tbl__empty">${isMappingMode()
        ? 'No object relationships yet - mapping connectors are the rows above. Draw a relationship between two objects (a header-to-header connector, not a mapping) and it lists here.'
        : 'No relationships yet - draw connectors between objects, or between their fields, on the canvas, then return here.'}</td></tr>`;
  return `<table class="df-tbl__table df-tbl__table--rel${_relCollapsed ? ' df-tbl__table--collapsed' : ''}" data-grid="relationships"><thead>${tier1}${tier2}</thead><tbody>${body}</tbody></table>`;
}

// The filter's visibility pass over the relationships grid - the same pure-DOM contract as applyFilter's
// schema pass (never a re-render), painting " · N of M" on the band while a query is active and the stashed
// insight otherwise. Called from applyFilter on both the empty-query and the matching branches.
function filterRelGrid(matcher) {
  const table = container?.querySelector('.df-tbl__table--rel');
  if (!table) { _relFilterMatches = null; return; }
  const tbody = table.querySelector('tbody');
  const count = table.querySelector('.df-tbl__seccount');
  const trs = [...tbody.querySelectorAll('tr:not(.df-tbl__nomatch)')];
  let nomatch = tbody.querySelector('.df-tbl__nomatch');
  if (!matcher || matcher.empty || matcher.invalid || !_lastRelRows.length) {
    trs.forEach(tr => { tr.hidden = false; });
    nomatch?.remove();
    if (count) count.textContent = ` · ${count.dataset.insight || ''}`;
    _relFilterMatches = null;
    return;
  }
  const cols = _lastRelCols || REL_COLUMNS;
  const matched = [];
  trs.forEach((tr, i) => {
    const row = _lastRelRows[i];
    const hit = !!row && rowMatchesFilter(row, cols, matcher);
    tr.hidden = !hit;
    if (hit && row) matched.push(row);
  });
  _relFilterMatches = matched;
  if (count) count.textContent = ` · ${matched.length} of ${_lastRelRows.length}`;
  if (!matched.length) {
    if (!nomatch) {
      nomatch = document.createElement('tr');
      nomatch.className = 'df-tbl__nomatch';
      nomatch.appendChild(Object.assign(document.createElement('td'), { className: 'df-tbl__empty df-tbl__nomatch-cell' }));
      tbody.appendChild(nomatch);
    }
    const td = nomatch.querySelector('td');
    td.colSpan = (cols.length || 1) + 1;   // + the nav column (the filter runs in read mode only)
    td.textContent = `No relationships match "${_filterQuery.trim()}".`;
  } else {
    nomatch?.remove();
  }
}

// Export-what-you-see for the relationships grid, in its own file (df_<tab>_relationships[_filtered].csv).
function exportRelCsv() {
  const filtered = !!_relFilterMatches;
  exportRowsCsv(_relFilterMatches || _lastRelRows, REL_COLUMNS, filtered ? 'relationships_filtered' : 'relationships');
}

// CSV export of a row set. A BOM keeps Excel honest about UTF-8; display-only em-dashes
// are stripped. The export uses the prefixed `csv` label (Source/Target …) since the flat
// file loses the colour-coded section headers that disambiguate the short on-screen labels.
function exportRowsCsv(rows, cols = COLUMNS, suffix = 'mapping') {
  const esc = v => {
    const s = String(v ?? '').trim();
    return csvCell(s === '—' ? '' : s);   // RFC-4180 quoting + the spreadsheet formula guard
  };
  const header = cols.map(c => esc(c.csv || c.label)).join(',');
  const lines = (rows || []).map(r => cols.map(c => esc(r[c.key])).join(','));
  downloadCsv('﻿' + [header, ...lines].join('\r\n'), suffix);
}

// Download a ready-made CSV string as df_<tab>_<suffix>.csv.
function downloadCsv(csv, suffix) {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  triggerDownload(url, `df_${sanitizeFilenamePart(getActiveTabName(), 'tab')}_${suffix}.csv`);
}

// In-view export button: "the visible rows", literally, in every mode. Model mode passes the
// RENDERED row order to buildObjectSchemaCsv (C7, 1.22.0) so the current column sort survives into
// the file - it used to rebuild in graph order, silently discarding the sort while mapping + gantt
// honoured it. Column set + values stay identical to the Save-menu export (which remains
// graph-ordered on purpose: it renders without the table open, so there is no visible order).
// An ACTIVE filter narrows the in-view exports too (export-what-you-see - the same written contract
// as the C7 sort and the Show-Unmapped toggle), and the `_filtered` filename suffix says so honestly.
// Columns are untouched: the CSV keeps the full declared column contract either way. The Save-menu
// exports (exportMappingCsv below, data-export.js) stay unfiltered - they rebuild from the graph
// without the table open, so there is no visible state to honour.
function exportCsv() {
  const filtered = !!_filterMatches;
  const rows = _filterMatches || _lastRows;
  const sfx = s => filtered ? `${s}_filtered` : s;
  if (isGanttMode()) exportRowsCsv(_lastRows, GANTT_COLUMNS, 'plan');   // gantt has no filter (edit surface)
  else if (isModelMode()) downloadCsv(buildObjectSchemaCsv(graph, rows.map(r => ({ objId: r._srcObjId, fid: r._srcFid })), { exact: filtered }), sfx('schema'));
  else exportRowsCsv(rows, COLUMNS, sfx('mapping'));
}

// Copy the VISIBLE table (current mode's columns + the rendered rows, in the current sort / Show-Unmapped /
// C2 column-suppression state) to the clipboard as a GitHub-Flavored-Markdown table - ready to paste into
// Confluence, Jira, Notion or a GitHub comment. Mirrors the on-screen columns, not the wider CSV set -
// but headers reuse the CSV's prefixed labels where they exist (M1, 1.22.0): the colour-coded sections
// that disambiguate the two on-screen "Object Name" columns do not survive a paste, so a mapping-mode
// paste needs "Source Object Name" / "Target Object Name" exactly like the flat CSV does.
function copyTableAsMarkdown() {
  const cols = _lastCols || schemaOf();
  const headers = cols.map((c) => c.csv || c.label);
  // Export-what-you-see: the active filter narrows the copied rows (see exportCsv), and the toast
  // carries the N-of-M so a partial paste can never masquerade as the whole table.
  const src = _filterMatches || _lastRows || [];
  const toastMsg = _filterMatches
    ? `Copied as Markdown (${src.length} of ${(_lastRows || []).length} rows, filtered) - paste into Confluence, Jira, Notion or GitHub ✓`
    : 'Copied as Markdown - paste into Confluence, Jira, Notion or GitHub ✓';
  const rows = src.map((r) => cols.map((c) => r[c.key]));
  const title = isGanttMode() ? 'Project Plan' : isModelMode() ? 'Field Schema' : 'Field Mapping';
  let md = toMarkdownTable(headers, rows, title);
  // Model mode: the Relationships grid follows as a second table - export-what-you-see applies to it too.
  if ((isModelMode() || isMappingMode()) && _lastRelRows.length) {
    const rc = _lastRelCols || REL_COLUMNS;
    const rsrc = _relFilterMatches || _lastRelRows;
    const rmd = toMarkdownTable(rc.map(c => c.csv || c.label), rsrc.map(r => rc.map(c => r[c.key])), 'Relationships');
    if (rmd) md = md ? `${md}\n\n${rmd}` : rmd;
  }
  if (!md) { showError('There is nothing to copy yet.'); return; }
  if (!navigator.clipboard?.writeText) { showError('Clipboard copy is not available in this browser.'); return; }
  navigator.clipboard.writeText(md)
    .then(() => showToast(toastMsg, 'success'))
    .catch(() => showError('Could not copy to the clipboard.'));
}

// Save → Export to CSV entry (Data Mapping): build the lineage rows fresh from the graph so
// it works whether or not the table view is open, using the default order + Show-Unmapped on.
export function exportMappingCsv() {
  if (!graph) return;
  exportRowsCsv(buildData(graph, { showUnmapped: _showUnmapped }).rows);
}

// Save → Export to CSV entry (Flow, 2026-09-24): the flow table's file built from the graph, table open or not.
export function exportFlowCsv() { exportFlowCsvFromGraph(); }
