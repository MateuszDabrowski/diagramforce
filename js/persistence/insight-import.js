// insight-import.js - the Load dialog's DATA 360 CALCULATED INSIGHT route (1.29.0; owner, 2026-12-04: "go with CI
// lineage for 1.29"): an insight's GET, or the list of them, becomes the SQL route's Data Mapping of the insight's
// expression (sql-convert.js) - the objects it reads with their columns, each of the insight's columns traced to them,
// and the join Venn - with the insight as the result card, its columns typed Dimension or Measure. Measured on the
// Madrid SDO: all 9 insights parse; the columns left untraced are constants (`SUM(0) AS Rule12_Score__c`).
import { buildSqlDiagram } from './sql-convert.js?v=1.29.2';
import { splitJsonDocuments } from './latency-convert.js?v=1.29.2';
import { stripHttpPreamble } from './flow-xml.js?v=1.29.2';
import { loadJSONText } from './json-pipeline.js?v=1.29.2';
import { pctx } from './context.js?v=1.29.2';
import { showToast, buildModal } from '../feedback.js?v=1.29.2';
import { escHtml } from '../util.js?v=1.29.2';

const API = '/services/data/v65.0/ssot/calculated-insights';
/** The two GETs the Load card shows: every insight (one page of up to 200), or one by its API name. */
export const INSIGHT_COMMANDS = [
  { label: 'Every insight', command: `sf api request rest "${API}?batchSize=200&offset=0"` },
  { label: 'One insight', command: `sf api request rest "${API}/<ApiName__cio>"` },
];

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isInsight = (x) => isObj(x) && typeof x.expression === 'string' && /__cio$/i.test(String(x.apiName || ''));
/** The insights in a paste: the list response, single GETs, or both, one after another. Null when any document is
 *  something else - a paste of the five latency lists holds an insight list too, and belongs to that route. */
export function insightsIn(text) {
  let docs;
  try { docs = splitJsonDocuments(stripHttpPreamble(String(text || ''))); } catch { return null; }
  const out = [];
  for (const d of docs) {
    if (isObj(d?.collection) && Array.isArray(d.collection.items) && d.collection.items.length && d.collection.items.every(isInsight)) out.push(...d.collection.items);
    else if (isInsight(d)) out.push(d);
    else return null;
  }
  return out.length ? out : null;
}
export const looksLikeInsightJson = (text) => /"expression"\s*:/.test(String(text || '')) && /__cio"/i.test(String(text || '')) && !!insightsIn(text);

/** What a paste holds, for the Paste pane's detected line: { insights, label } or { error }. */
export function describeInsightPayload(text) {
  const all = insightsIn(text);
  if (!all) return { error: 'That is not a calculated insight response.' };
  const drawable = all.filter((x) => x.expression.trim());
  if (!drawable.length) return { error: 'None of these insights has a SQL expression to draw (an external one has none).' };
  return { insights: drawable.length, label: drawable.length === 1 ? (drawable[0].displayName || drawable[0].apiName) : null };
}

/** Ask which insight to draw. Resolves its API name, or null when the user cancels. */
function chooseInsight(list) {
  return new Promise((resolve) => {
    let picked = null;
    const sorted = [...list].sort((a, b) => String(a.displayName || a.apiName).localeCompare(String(b.displayName || b.apiName)));
    const row = (x, i) => `<label class="df-dmo-pick__row" data-find="${escHtml(`${x.displayName || ''} ${x.apiName}`.toLowerCase())}">
        <input type="radio" name="df-insight" value="${escHtml(x.apiName)}"${i === 0 ? ' checked' : ''}>
        <span class="df-dmo-pick__label">${escHtml(x.displayName || x.apiName)}</span>
        <span class="df-dmo-pick__api">${escHtml(x.apiName)}</span>
        <span class="df-dmo-pick__n">${(x.dimensions || []).length + (x.measures || []).length}</span>
      </label>`;
    const { body, footer, close } = buildModal({
      title: 'Import a calculated insight', className: 'df-objects-budget df-dmo-pick df-insight-pick', zIndex: 10010, width: '480px',
      bodyHtml: `<p class="df-objects-budget__intro">${list.length} insights. Pick the one to draw: the objects its SQL reads, and each of its columns traced to theirs.</p>`
        + '<div class="df-dmo-pick__tools"><input type="search" class="df-dmo-pick__filter" placeholder="Filter by name" aria-label="Filter insights"></div>'
        + `<div class="df-dmo-pick__list" role="radiogroup" aria-label="Insight to draw">${sorted.map(row).join('')}</div>`,
      footerHtml: '<button class="df-modal__btn df-objects-budget__cancel">Cancel</button>'
        + '<button class="df-modal__btn df-modal__btn--primary df-objects-budget__ok">Import</button>',
      onClose: () => resolve(picked),
    });
    body.querySelector('.df-dmo-pick__filter').addEventListener('input', (e) => {
      const q = e.target.value.trim().toLowerCase();
      body.querySelectorAll('.df-dmo-pick__row').forEach((r) => { r.hidden = !!q && !r.dataset.find.includes(q); });
    });
    footer.querySelector('.df-objects-budget__ok').addEventListener('click', () => { picked = body.querySelector('input[name="df-insight"]:checked')?.value || null; close(); });
    footer.querySelector('.df-objects-budget__cancel').addEventListener('click', () => close());
    body.querySelector('.df-dmo-pick__filter').focus();
  });
}

/** The SQL route's diagram, made the insight's: the result card is the insight (its display name, its API name as the
 *  object), its columns typed Dimension or Measure and labelled with their display names, in a "Calculated insight"
 *  layer. Returns { diagram, stats } or { error }. */
// The API returns an expression HTML-escaped (the Madrid SDO's DailyPersonalizationRequests: `= &#39;&#39;`), which the
// parser read but the mapping lines' formulas would show as written.
const ENTITY = Object.assign(Object.create(null), { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" });
export const unescapeSql = (s) => String(s || '').replace(/&(#\d+|#x[0-9a-f]+|amp|lt|gt|quot|apos);/gi, (m, e) => {
  if (e[0] !== '#') return ENTITY[e.toLowerCase()] ?? m;
  const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return Number.isFinite(n) ? String.fromCodePoint(n) : m;
});

export function buildInsightDiagram(ci, { appVersion = '' } = {}) {
  const r = buildSqlDiagram(unescapeSql(ci.expression), { appVersion, title: ci.displayName || ci.apiName });
  if (r.error) return r;
  const role = new Map();
  for (const d of ci.dimensions || []) role.set(String(d.apiName || '').toLowerCase(), { type: 'Dimension', label: d.displayName });
  for (const m of ci.measures || []) role.set(String(m.apiName || '').toLowerCase(), { type: 'Measure', label: m.displayName });
  const card = r.diagram.graph.cells.find((c) => c.id === 'obj-query');
  const zone = r.diagram.graph.cells.find((c) => c.id === 'zone-query');
  let typed = 0;
  if (card) {
    card.objectName = ci.apiName;
    card.fields = card.fields.map((f) => {
      const x = role.get(String(f.apiName).toLowerCase());
      if (!x) return f;
      typed++;
      return { ...f, type: x.type, label: x.label || f.label };
    });
  }
  if (zone) zone.attrs.label.text = 'Calculated insight';
  return { diagram: { ...r.diagram, title: ci.displayName || ci.apiName }, stats: { ...r.stats, typed } };
}

/** Import an insight as a new Data Mapping tab. `only` (an API name) skips the picker. Returns true when a tab opened. */
export async function loadInsightLineage(text, name, { only } = {}) {
  const all = (insightsIn(text) || []).filter((x) => x.expression.trim());
  if (!all.length) { showToast(describeInsightPayload(text).error || 'That is not a calculated insight response.', 'error'); return false; }
  const api = only || (all.length === 1 ? all[0].apiName : await chooseInsight(all));
  if (!api) return false;
  const ci = all.find((x) => x.apiName === api);
  if (!ci) { showToast(`No insight ${api} in the paste.`, 'error'); return false; }
  const r = buildInsightDiagram(ci, { appVersion: pctx.appVersion });
  if (r.error) { showToast(`${ci.displayName || ci.apiName}: ${r.error}`, 'error'); return false; }
  const ok = await loadJSONText(JSON.stringify(r.diagram), r.diagram.title);
  if (!ok) return false;
  const s = r.stats;
  const untraced = s.outputs - s.mappings;
  const lines = [`${s.tables} object${s.tables === 1 ? '' : 's'} read, ${s.outputs} insight column${s.outputs === 1 ? '' : 's'} (${s.typed} typed as dimensions or measures)${s.venn === true ? ', and the join Venn' : ''}.`];
  if (untraced > 0) lines.push(`${untraced} column${untraced === 1 ? ' has' : 's have'} no line: computed from constants or from nothing the query reads.`);
  lines.push(...s.notes);
  showToast(lines.join('\n'), 'success', { duration: lines.length > 1 ? 9000 : 5000, multiline: lines.length > 1 });
  return true;
}
