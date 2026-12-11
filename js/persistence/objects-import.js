// objects-import.js - the Load dialog's Salesforce OBJECTS route (1.28.0): a FieldDefinition query result, pasted,
// picked in the File tab or dropped on the window, becomes a Data Model (ERD) diagram.
//
// The conversion is objects-convert.js, the same file the Claude plugin's CLI runs, so the app and the plugin draw the
// same ERD from the same query. What is this module's own: the one question the plugin leaves to Claude - WHICH
// fields - asked once, as three choices with their field counts (owner, 2026-11-29). `Account` alone returns 240
// fields on the demo org, so drawing everything unasked would make the first import the worst one.
//
// Data Cloud DMOs take the same route (1.28.0): one GET of `/ssot/metadata?entityType=DataModelObject` returns every DMO
// with its keys and relationships, so the dialog asks WHICH DMOs as well, and the rest is the same converter.
import { objectsConverter, fieldRowsFromQuery, looksLikeFieldDefinitionJson, fieldDefinitionQuery, looksLikeDmoMetadataJson,
  DMO_METADATA_PATH } from './objects-convert.js?v=1.30.1';
import * as palette from './diagram-palette.js?v=1.30.1';
import { semanticMetricList, buildMetricLineage } from './metric-lineage.js?v=1.30.1';
import { normaliseCategory } from './mapping-convert.js?v=1.30.1';
import { stripHttpPreamble } from './flow-xml.js?v=1.30.1';
import { loadJSONText } from './json-pipeline.js?v=1.30.1';
import { pctx } from './context.js?v=1.30.1';
import { showToast, buildModal } from '../feedback.js?v=1.30.1';
import { escHtml } from '../util.js?v=1.30.1';

const conv = objectsConverter({ ...palette, normaliseCategory });

/** The query the Load dialog's format card and the Help modal quote. */
export const OBJECTS_QUERY_EXAMPLE = fieldDefinitionQuery(['Account', 'Contact', 'Opportunity', 'Case']);

/** The GET the format card and the Help modal quote for DMOs. */
export const DMO_REQUEST_EXAMPLE = DMO_METADATA_PATH;

const isDmoText = (text) => looksLikeDmoMetadataJson(stripHttpPreamble(String(text || '')));

// ── Data 360 semantic model (1.30.0) ─────────────────────────────────────────────────────────────────────────────
// `GET /ssot/semantic/models/<apiName>` becomes a data model of the model's objects (dimensions and measures as
// fields), its logical views and its joins, through the DMO picker and the ERD drawer (objects-convert.js reads it).
const SEMANTIC_API = '/services/data/v65.0/ssot/semantic/models';
/** The two GETs the Load card shows: the models (for their API names), then one model. */
export const SEMANTIC_COMMANDS = [
  { label: 'The models', command: `sf api request rest "${SEMANTIC_API}"` },
  { label: 'One model', command: `sf api request rest "${SEMANTIC_API}/<ApiName>"` },
];
const isSemanticDoc = (doc) => !!doc && typeof doc === 'object' && Array.isArray(doc.semanticDataObjects) && Array.isArray(doc.semanticRelationships);
const isModelList = (doc) => !!doc && Array.isArray(doc.items) && doc.items.length > 0 && doc.items.every((m) => m && m.apiName && 'dataspace' in m)
  && /\/ssot\/semantic\/models/.test(String(doc.currentPageUrl || ''));
const readSemantic = (text) => { try { return readDoc(text); } catch { return null; } };
/** A semantic model GET, or the list of models (which Load names, so the user knows which GET draws). */
export const looksLikeSemanticModelJson = (text) => /"semantic(DataObjects|Relationships)"|\/ssot\/semantic\/models/.test(String(text || ''))
  && (isSemanticDoc(readSemantic(text)) || isModelList(readSemantic(text)));
/** What a paste holds, for the Paste pane's detected line: { objects, views, joins, label } or { error }. */
export function describeSemanticPayload(text) {
  const doc = readSemantic(text);
  if (isModelList(doc)) {
    const names = doc.items.map((m) => m.apiName);
    return { error: `That lists ${names.length} semantic model${names.length === 1 ? '' : 's'} (${names.slice(0, 3).join(', ')}${names.length > 3 ? ', ...' : ''}). `
      + 'Paste one model\'s GET: /ssot/semantic/models/<ApiName>.' };
  }
  if (!isSemanticDoc(doc)) return { error: 'That is not a semantic model response.' };
  const d = describeDmos(text);
  if (!d) return { error: 'This semantic model has no objects to draw.' };
  return { objects: d.objects - d.views, views: d.views, joins: d.relationships, metrics: semanticMetricList(doc).length, label: d.model };
}

/** Ask what to draw from a model with metrics: its objects and joins, or its metrics' lineage. Resolves 'model',
 *  'metrics', or null when the user cancels. */
function chooseSemanticView(model, counts) {
  return new Promise((resolve) => {
    let picked = null;
    const option = (value, label, hint, checked) => `<label class="df-objects-budget__opt">
        <input type="radio" name="df-semantic-view" value="${value}"${checked ? ' checked' : ''}>
        <span class="df-objects-budget__text"><span class="df-objects-budget__label">${label}</span><span class="df-objects-budget__hint">${hint}</span></span>
      </label>`;
    const { body, footer, close } = buildModal({
      title: 'Import a semantic model', className: 'df-objects-budget df-semantic-view', zIndex: 10010, width: '480px',
      bodyHtml: `<p class="df-objects-budget__intro">${escHtml(model)}. What should the diagram show?</p>`
        + '<div class="df-objects-budget__opts" role="radiogroup" aria-label="What to draw">'
        + option('model', 'Objects and joins', `A Data Model: ${counts.objects} object${counts.objects === 1 ? '' : 's'} with their dimensions and measures, and ${counts.joins} join${counts.joins === 1 ? '' : 's'}. Load asks which objects.`, true)
        + option('metrics', 'Metrics', `A Data Mapping: each metric traced through its calculated fields to the object fields they read, with every formula and filter. ${counts.metrics} metric${counts.metrics === 1 ? '' : 's'}; Load asks which.`, false)
        + '</div>',
      footerHtml: '<button class="df-modal__btn df-objects-budget__cancel">Cancel</button>'
        + '<button class="df-modal__btn df-modal__btn--primary df-objects-budget__ok">Next</button>',
      onClose: () => resolve(picked),
    });
    footer.querySelector('.df-objects-budget__ok').addEventListener('click', () => { picked = body.querySelector('input[name="df-semantic-view"]:checked')?.value || 'model'; close(); });
    footer.querySelector('.df-objects-budget__cancel').addEventListener('click', () => close());
    body.querySelector('input[value="model"]')?.focus();
  });
}

/** Ask which metrics. Resolves their API names, or null when the user cancels. A dozen or fewer start ticked. */
function chooseMetrics(model, list) {
  return new Promise((resolve) => {
    let picked = null;
    const preset = list.length <= 12;
    const sorted = [...list].sort((a, b) => a.label.localeCompare(b.label));
    const row = (x) => `<label class="df-dmo-pick__row" data-name="${escHtml(x.apiName)}" data-find="${escHtml(`${x.label} ${x.apiName}`.toLowerCase())}">
        <input type="checkbox" value="${escHtml(x.apiName)}"${preset ? ' checked' : ''}>
        <span class="df-dmo-pick__label">${escHtml(x.label)}</span>
        <span class="df-dmo-pick__api">${escHtml(x.apiName)}</span>
        <span class="df-dmo-pick__n" title="Calculated fields deep">${x.steps}</span>
      </label>`;
    const { body, footer, close } = buildModal({
      title: 'Trace semantic model metrics', className: 'df-objects-budget df-dmo-pick df-metric-pick', zIndex: 10010, width: '520px',
      bodyHtml: `<p class="df-objects-budget__intro">${escHtml(model)}: ${list.length} metric${list.length === 1 ? '' : 's'}. Pick the ones to trace; metrics that share calculated fields draw them once.</p>`
        + '<div class="df-dmo-pick__tools"><input type="search" class="df-dmo-pick__filter" placeholder="Filter by name" aria-label="Filter metrics"></div>'
        + `<div class="df-dmo-pick__list" role="group" aria-label="Metrics to trace">${sorted.map(row).join('')}</div>`
        + '<p class="df-dmo-pick__picked" aria-live="polite"></p>',
      footerHtml: '<button class="df-modal__btn df-objects-budget__cancel">Cancel</button>'
        + '<button class="df-modal__btn df-modal__btn--primary df-objects-budget__ok">Import</button>',
      onClose: () => resolve(picked),
    });
    const ok = footer.querySelector('.df-objects-budget__ok');
    const boxes = [...body.querySelectorAll('.df-dmo-pick__row input')];
    const names = () => boxes.filter((b) => b.checked).map((b) => b.value);
    const sync = () => {
      const n = names().length;
      ok.disabled = !n;
      body.querySelector('.df-dmo-pick__picked').textContent = n ? `${n} picked` : 'Tick at least one metric, or filter and tick.';
    };
    boxes.forEach((b) => b.addEventListener('change', sync));
    body.querySelector('.df-dmo-pick__filter').addEventListener('input', (e) => {
      const q = e.target.value.trim().toLowerCase();
      body.querySelectorAll('.df-dmo-pick__row').forEach((r) => { r.hidden = !!q && !r.dataset.find.includes(q); });
    });
    ok.addEventListener('click', () => { picked = names(); close(); });
    footer.querySelector('.df-objects-budget__cancel').addEventListener('click', () => close());
    sync();
    body.querySelector('.df-dmo-pick__filter').focus();
  });
}

/** Draw the picked metrics' lineage as a new Data Mapping tab. Returns true when a tab opened. */
async function loadMetricLineage(doc, name, { metrics } = {}) {
  const list = semanticMetricList(doc);
  const model = doc.label || doc.apiName || 'Semantic model';
  const pick = Array.isArray(metrics) && metrics.length ? metrics : await chooseMetrics(model, list);
  if (!pick || !pick.length) return false;
  const r = buildMetricLineage(doc, { metrics: pick, appVersion: pctx.appVersion, title: name || `${model} metrics` });
  if (r.error) { showToast(r.error, 'error'); return false; }
  const ok = await loadJSONText(JSON.stringify(r.diagram), r.diagram.title);
  if (!ok) return false;
  const s = r.stats;
  const n = (k, one, many) => `${s[k]} ${s[k] === 1 ? one : many}`;
  const lines = [`${n('metrics', 'metric', 'metrics')}, ${n('calcs', 'calculated field', 'calculated fields')}${s.steps > 1 ? ` in ${s.steps} steps` : ''}, `
    + `${n('fields', 'object field', 'object fields')} from ${n('objects', 'object', 'objects')}.`];
  if (s.unread) lines.push(`${n('unread', 'calculated field reads', 'calculated fields read')} nothing the model names: a constant with no filter.`);
  showToast(lines.join('\n'), 'success', { duration: lines.length > 1 ? 9000 : 5000, multiline: lines.length > 1 });
  return true;
}
/** Import a semantic model as a new Data Model tab: asks which objects and fields unless `only` and `budget` are
 *  given. Returns true when a tab opened. */
export async function loadSemanticModel(text, name, opts = {}) {
  const r = describeSemanticPayload(text);
  if (r.error) { showToast(r.error, 'error'); return false; }
  // A model with metrics (1.30.0) can draw them instead: their lineage through the calculated fields.
  const view = opts.view || (r.metrics ? await chooseSemanticView(r.label, r) : 'model');
  if (!view) return false;
  if (view === 'metrics') return loadMetricLineage(readSemantic(text), name, opts);
  return loadDmos(text, name, opts);
}

/** A FieldDefinition query result (the sf CLI's `--json` output, a REST /query response or a bare array of records),
 *  or a Data Cloud `/ssot/metadata` response for DMOs. */
export const looksLikeObjectsQueryJson = (text) => looksLikeFieldDefinitionJson(stripHttpPreamble(String(text || '')))
  || isDmoText(text);

const readDoc = (text) => JSON.parse(stripHttpPreamble(String(text || '')));
const readRows = (text) => fieldRowsFromQuery(readDoc(text));

/** The three answers to "which fields", in the order the dialog lists them. `top` is the plugin's own default. */
export const FIELD_BUDGETS = [
  { id: 'keys', label: 'Keys only', opts: { linkedKeysOnly: true },
    hint: 'Each object\'s Id and the lookups between the objects you named.' },
  { id: 'top', label: `Top ${conv.RECOMMENDED_MAX_FIELDS} per object`, opts: { maxFields: conv.RECOMMENDED_MAX_FIELDS },
    hint: 'Keys and lookups between these objects first, then the fields a page layout shows first.' },
  { id: 'all', label: 'All fields', opts: {},
    hint: 'Every field the query returned. Large objects make long cards.' },
];
const budgetById = (id) => FIELD_BUDGETS.find((b) => b.id === id) || null;

/** What a paste holds, and what each budget would draw from it - for the Paste pane's detected line and the dialog.
 *  Null when the text is not a readable FieldDefinition result. */
export function describeObjectsQuery(text) {
  if (isDmoText(text)) return describeDmos(text);
  try {
    const { rows, partial } = readRows(text);
    const counts = Object.fromEntries(FIELD_BUDGETS.map((b) => [b.id, conv.buildSelection({ fieldRows: rows }, b.opts).stats]));
    return { objects: counts.all.objects, fields: counts.all.fields, relationships: counts.all.relationships, counts, partial };
  } catch { return null; }
}

/** Ask which fields to draw. Resolves a FIELD_BUDGETS id, or null when the user cancels. */
export function chooseObjectFields(desc) {
  return new Promise((resolve) => {
    let picked = null;
    const option = (b) => {
      const s = desc.counts[b.id];
      const lost = s.lostToPruning ? `, ${s.lostToPruning} relationship${s.lostToPruning === 1 ? '' : 's'} fewer` : '';
      return `<label class="df-objects-budget__opt">
          <input type="radio" name="df-objects-budget" value="${b.id}"${b.id === 'top' ? ' checked' : ''}>
          <span class="df-objects-budget__text">
            <span class="df-objects-budget__label">${escHtml(b.label)} <span class="df-objects-budget__count">${s.fields} fields${escHtml(lost)}</span></span>
            <span class="df-objects-budget__hint">${escHtml(b.hint)}</span>
          </span>
        </label>`;
    };
    const { body, footer, close } = buildModal({
      title: 'Import Salesforce objects',
      className: 'df-objects-budget',
      // Above the Load manager it can open from (its own modal z-index), below toasts.
      zIndex: 10010,
      width: '460px',
      bodyHtml: `<p class="df-objects-budget__intro">${desc.objects} object${desc.objects === 1 ? '' : 's'}, ${desc.fields} fields, `
        + `${desc.relationships} relationship${desc.relationships === 1 ? '' : 's'} between them. Which fields should the cards show?</p>`
        + `<div class="df-objects-budget__opts" role="radiogroup" aria-label="Fields to import">${FIELD_BUDGETS.map(option).join('')}</div>`
        + '<p class="df-objects-budget__note">You can add or remove fields on any card afterwards with Edit Fields.</p>',
      footerHtml: '<button class="df-modal__btn df-objects-budget__cancel">Cancel</button>'
        + '<button class="df-modal__btn df-modal__btn--primary df-objects-budget__ok">Import</button>',
      onClose: () => resolve(picked),
    });
    footer.querySelector('.df-objects-budget__ok').addEventListener('click', () => {
      picked = body.querySelector('input[name="df-objects-budget"]:checked')?.value || 'top';
      close();
    });
    footer.querySelector('.df-objects-budget__cancel').addEventListener('click', () => close());
    body.querySelector('input[value="top"]')?.focus();
  });
}

// ── Data Cloud DMOs ────────────────────────────────────────────────────────────────────────────────────────────────

/** Category order in the picker: the two the cards colour, then the rest as the org names them. */
const CATEGORY_ORDER = ['Profile', 'Engagement', 'Objects'];
const categoryLabel = (c) => {
  const s = String(c || '').trim().replace(/_/g, ' ');
  if (!s || /^unassigned$/i.test(s)) return 'Other';
  return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
};

/** A DMO response for the detected line and the picker: every DMO with its label, category and field count, and which
 *  DMOs a many-to-one relationship joins (for Add related). Null when unreadable. */
function describeDmos(text) {
  try {
    const doc = readDoc(text);
    const semantic = isSemanticDoc(doc);
    const dmos = conv.dmoList(doc).map((o) => ({ name: o.name, label: o.label || o.name, category: o.group || categoryLabel(o.category),
      fields: (o.fields || []).length }));
    if (!dmos.length) return null;
    const links = new Map(dmos.map((d) => [d.name, new Set()]));
    let relationships = 0;
    for (const r of conv.dmoRelationships(doc)) {
      // Every relationship draws since 1.30.0 (one-to-one and many-to-many have their own ends), so each counts and Add
      // related follows it.
      relationships++;
      const a = r.sourceObject.name, b = r.targetObject.name;
      if (a !== b && links.has(a) && links.has(b)) { links.get(a).add(b); links.get(b).add(a); }
    }
    // A semantic model's joins are counted as the model defines them: a join on two columns draws two lines (180 of
    // the 238 in the demo org's Marketing Intelligence model), and "418 joins" would overstate it.
    if (semantic) relationships = doc.semanticRelationships.filter((r) => r && r.isEnabled !== false).length;
    return { source: semantic ? 'semantic' : 'dmo', doc, dmos, links, objects: dmos.length, fields: dmos.reduce((n, d) => n + d.fields, 0), relationships,
      ...(semantic ? { model: doc.label || doc.apiName || 'Semantic model', views: dmos.filter((d) => d.category === 'Logical views').length } : {}) };
  } catch { return null; }
}

/** Ask which DMOs and which fields. Resolves `{ names, budget }`, or null when the user cancels. A response of a dozen
 *  DMOs or fewer starts all ticked (someone narrowed it already); a whole org's starts empty. */
export function chooseDmos(desc) {
  return new Promise((resolve) => {
    let picked = null;
    const preset = desc.dmos.length <= 12;
    const order = (c) => (CATEGORY_ORDER.includes(c) ? CATEGORY_ORDER.indexOf(c) : CATEGORY_ORDER.length);
    const cats = [...new Set(desc.dmos.map((d) => d.category))]
      .sort((a, b) => order(a) - order(b) || a.localeCompare(b));
    const row = (d) => `<label class="df-dmo-pick__row" data-name="${escHtml(d.name)}" data-find="${escHtml(`${d.label} ${d.name}`.toLowerCase())}">
        <input type="checkbox" value="${escHtml(d.name)}"${preset ? ' checked' : ''}>
        <span class="df-dmo-pick__label">${escHtml(d.label)}</span>
        <span class="df-dmo-pick__api">${escHtml(d.name)}</span>
        <span class="df-dmo-pick__n">${d.fields}</span>
      </label>`;
    const group = (c) => `<div class="df-dmo-pick__group"><div class="df-dmo-pick__cat">${escHtml(c)}</div>`
      + desc.dmos.filter((d) => d.category === c).sort((a, b) => a.label.localeCompare(b.label)).map(row).join('') + '</div>';
    const option = (b) => `<label class="df-objects-budget__opt" title="${escHtml(b.hint)}">
          <input type="radio" name="df-dmo-budget" value="${b.id}"${b.id === 'top' ? ' checked' : ''}>
          <span class="df-objects-budget__text">
            <span class="df-objects-budget__label">${escHtml(b.label)} <span class="df-objects-budget__count" data-count="${b.id}"></span></span>
            <span class="df-objects-budget__hint">${escHtml(b.hint)}</span>
          </span>
        </label>`;
    // A semantic model (1.30.0) is the same picker over the model's objects and logical views, and its joins.
    const sem = desc.source === 'semantic';
    const noun = sem ? 'object' : 'DMO';
    const objectCount = sem ? desc.objects - desc.views : desc.objects;
    const intro = sem
      ? `${escHtml(desc.model)}: ${objectCount} object${objectCount === 1 ? '' : 's'}${desc.views ? `, ${desc.views} logical view${desc.views === 1 ? '' : 's'}` : ''}, `
        + `${desc.relationships} join${desc.relationships === 1 ? '' : 's'}. Pick what to draw.`
      : `${desc.objects} DMO${desc.objects === 1 ? '' : 's'}, ${desc.fields} fields, ${desc.relationships} relationship${desc.relationships === 1 ? '' : 's'}. Pick the DMOs to draw.`;
    const { body, footer, close } = buildModal({
      title: sem ? 'Import a semantic model' : 'Import Data 360 DMOs',
      className: 'df-objects-budget df-dmo-pick',
      zIndex: 10010,
      width: '540px',
      bodyHtml: `<p class="df-objects-budget__intro">${intro}</p>`
        + `<div class="df-dmo-pick__tools"><input type="search" class="df-dmo-pick__filter" placeholder="Filter by name" aria-label="Filter ${noun}s">`
        + `<button type="button" class="df-modal__btn df-dmo-pick__related" title="Tick every ${noun} a ${sem ? 'join' : 'relationship'} joins to a ticked one">Add related</button></div>`
        + `<div class="df-dmo-pick__list" role="group" aria-label="${sem ? 'Objects' : 'DMOs'} to draw">${cats.map(group).join('')}</div>`
        + '<p class="df-dmo-pick__picked" aria-live="polite"></p>'
        + `<div class="df-objects-budget__opts" role="radiogroup" aria-label="Fields to import">${FIELD_BUDGETS.map(option).join('')}</div>`,
      footerHtml: '<button class="df-modal__btn df-objects-budget__cancel">Cancel</button>'
        + '<button class="df-modal__btn df-modal__btn--primary df-objects-budget__ok">Import</button>',
      onClose: () => resolve(picked),
    });
    const ok = footer.querySelector('.df-objects-budget__ok');
    const related = body.querySelector('.df-dmo-pick__related');
    const boxes = [...body.querySelectorAll('.df-dmo-pick__row input')];
    const names = () => boxes.filter((b) => b.checked).map((b) => b.value);
    const sync = () => {
      const now = names();
      ok.disabled = !now.length;
      related.disabled = !now.some((n) => [...(desc.links.get(n) || [])].some((m) => !now.includes(m)));
      body.querySelector('.df-dmo-pick__picked').textContent = now.length
        ? `${now.length} picked` : `Tick at least one ${noun}, or filter and tick, then Add related for its neighbours.`;
      for (const b of FIELD_BUDGETS) {
        const el = body.querySelector(`[data-count="${b.id}"]`);
        if (!now.length) { el.textContent = ''; continue; }
        const st = conv.buildSelection(desc.doc, { only: now, ...b.opts }).stats;
        el.textContent = `${st.fields} fields, ${st.relationships} ${sem ? 'join line' : 'relationship'}${st.relationships === 1 ? '' : 's'}`;
      }
    };
    boxes.forEach((b) => b.addEventListener('change', sync));
    body.querySelector('.df-dmo-pick__filter').addEventListener('input', (e) => {
      const q = e.target.value.trim().toLowerCase();
      body.querySelectorAll('.df-dmo-pick__row').forEach((r) => { r.hidden = !!q && !r.dataset.find.includes(q); });
      body.querySelectorAll('.df-dmo-pick__group').forEach((g) => { g.hidden = !g.querySelector('.df-dmo-pick__row:not([hidden])'); });
    });
    related.addEventListener('click', () => {
      const now = new Set(names());
      for (const n of [...now]) for (const m of desc.links.get(n) || []) now.add(m);
      boxes.forEach((b) => { b.checked = now.has(b.value); });
      sync();
    });
    ok.addEventListener('click', () => {
      picked = { names: names(), budget: body.querySelector('input[name="df-dmo-budget"]:checked')?.value || 'top' };
      close();
    });
    footer.querySelector('.df-objects-budget__cancel').addEventListener('click', () => close());
    sync();
    body.querySelector('.df-dmo-pick__filter').focus();
  });
}

/** A short tab title from the object names when the import has no file name: "Account, Contact, Case" or "Account,
 *  Contact, Case +3". */
function titleFor(objects) {
  const names = objects.map((o) => o.label || o.name);
  return names.length <= 3 ? names.join(', ') : `${names.slice(0, 3).join(', ')} +${names.length - 3}`;
}

/**
 * Import a FieldDefinition query result as a new Data Model tab. Asks which fields unless `budget` is given (tests,
 * and any caller that already knows). Returns true when a tab opened.
 */
export async function loadObjectsSource(text, name, { budget, only } = {}) {
  if (isDmoText(text)) return loadDmos(text, name, { budget, only });
  let rows, partial;
  try { ({ rows, partial } = readRows(text)); }
  catch (e) { showToast(e.message || 'Could not read that FieldDefinition query result.', 'error'); return false; }
  const desc = describeObjectsQuery(text);
  if (!desc) { showToast('Could not read that FieldDefinition query result.', 'error'); return false; }
  const choice = budgetById(budget) || budgetById(await chooseObjectFields(desc));
  if (!choice) return false;
  let diagram, sel;
  try {
    sel = conv.buildSelection({ fieldRows: rows }, choice.opts);
    sel.selection.title = name || titleFor(sel.selection.objects);
    ({ diagram } = conv.buildDiagram(sel.selection, pctx.appVersion));
  } catch (e) { showToast(e.message || 'Could not draw those objects.', 'error'); return false; }
  const ok = await loadJSONText(JSON.stringify(diagram), diagram.title);
  if (!ok) return false;
  // Say what the query could not connect, rather than letting a missing line read as "no relationship". A lookup to
  // an object the query did not name is the normal case (every standard object looks up to User, RecordType and
  // more: 70 of them on four demo org objects), so it is a note on a success. Relationships the field choice left
  // out and a page of a longer result make the picture incomplete, so those turn the toast amber.
  const s = sel.stats;
  const gaps = [
    s.lostToPruning && `${s.lostToPruning} relationship${s.lostToPruning === 1 ? '' : 's'} left out with the fields not imported.`,
    partial && `The paste is one page of a longer result: ${partial.received} of ${partial.total ?? 'more'} fields. `
      + 'sf data query --json fetches every page.',
  ].filter(Boolean);
  const notes = [
    ...gaps,
    s.droppedRels && `${s.droppedRels} lookup${s.droppedRels === 1 ? ' points' : 's point'} to objects outside the query. `
      + 'Name them in its IN list to draw those too.',
  ].filter(Boolean);
  showToast(`${s.objects} object${s.objects === 1 ? '' : 's'}, ${s.fields} fields, ${s.relationships} relationship${s.relationships === 1 ? '' : 's'}.`
    + (notes.length ? `\n${notes.join('\n')}` : ''),
  gaps.length ? 'warning' : 'success', { duration: gaps.length ? 12000 : 8000, multiline: notes.length > 0 });
  return true;
}

/** The DMO half of loadObjectsSource: asks which DMOs and fields unless `only` and `budget` are given. */
async function loadDmos(text, name, { budget, only } = {}) {
  const desc = describeDmos(text);
  if (!desc) { showToast('Could not read that Data 360 metadata response.', 'error'); return false; }
  const sem = desc.source === 'semantic';
  const given = Array.isArray(only) && only.length && budgetById(budget) ? { names: only, budget } : null;
  const pick = given || await chooseDmos(desc);
  if (!pick || !pick.names.length) return false;
  const choice = budgetById(pick.budget) || budgetById('top');
  let diagram, sel;
  try {
    sel = conv.buildSelection(desc.doc, { only: pick.names, ...choice.opts });
    sel.selection.title = name || (sem ? desc.model : titleFor(sel.selection.objects));
    ({ diagram } = conv.buildDiagram(sel.selection, pctx.appVersion));
  } catch (e) { showToast(e.message || `Could not draw those ${sem ? 'objects' : 'DMOs'}.`, 'error'); return false; }
  const ok = await loadJSONText(JSON.stringify(diagram), diagram.title);
  if (!ok) return false;
  // As for objects: a relationship to a DMO not picked is a note, one the field choice dropped turns the toast amber.
  const s = sel.stats;
  const gaps = [s.lostToPruning && `${s.lostToPruning} relationship${s.lostToPruning === 1 ? '' : 's'} left out with the fields not imported.`]
    .filter(Boolean);
  const noun = sem ? ['object', 'objects', 'join line'] : ['DMO', 'DMOs', 'relationship'];
  const notes = [...gaps,
    s.droppedRels && (sem
      ? `${s.droppedRels} join line${s.droppedRels === 1 ? ' leads' : 's lead'} to objects you did not pick. `
      : `${s.droppedRels} relationship${s.droppedRels === 1 ? ' joins a DMO' : 's join DMOs'} you did not pick. `)
      + 'Add related in the picker draws those too.'].filter(Boolean);
  showToast(`${s.objects} ${s.objects === 1 ? noun[0] : noun[1]}, ${s.fields} fields, ${s.relationships} ${noun[2]}${s.relationships === 1 ? '' : 's'}.`
    + (notes.length ? `\n${notes.join('\n')}` : ''),
  gaps.length ? 'warning' : 'success', { duration: gaps.length ? 12000 : 8000, multiline: notes.length > 0 });
  return true;
}
