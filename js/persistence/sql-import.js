// sql-import.js - the Load dialog's SQL route (1.29.0): a pasted, picked or dropped SQL query becomes a Data Mapping of
// its tables, columns and joins with the join Venn beside it (sql-convert.js).
import { looksLikeSql, readQueryLineage } from '../sql-lineage.js?v=1.29.2';
import { buildSqlDiagram } from './sql-convert.js?v=1.29.2';
import { loadJSONText } from './json-pipeline.js?v=1.29.2';
import { pctx } from './context.js?v=1.29.2';
import { showToast } from '../feedback.js?v=1.29.2';

export const looksLikeSqlText = (text) => looksLikeSql(text);

/** What a paste holds, for the Paste pane's detected line: { tables, joins, outputs } or { error }. */
export function describeSqlPayload(text) {
  const r = readQueryLineage(text);
  return r.error ? { error: r.error } : { tables: r.tables.length, joins: r.joins.length, outputs: r.outputs.length };
}

/** Import a query as a new Data Mapping tab. `name` (a dropped file's) names it when the query has no target. Returns
 *  true when a tab opened. */
export async function loadSqlQuery(text, name) {
  const r = buildSqlDiagram(text, { appVersion: pctx.appVersion, title: name || null });
  if (r.error) { showToast(r.error, 'error'); return false; }
  const ok = await loadJSONText(JSON.stringify(r.diagram), r.diagram.title);
  if (!ok) return false;
  const s = r.stats;
  const lines = [`${s.tables} table${s.tables === 1 ? '' : 's'}, ${s.columns} column${s.columns === 1 ? '' : 's'}, ${s.joins} join${s.joins === 1 ? '' : 's'}, `
    + `${s.outputs} result column${s.outputs === 1 ? '' : 's'}${s.venn === true ? ', and the join Venn' : ''}.`];
  if (s.venn !== true && s.tables > 1) lines.push(`No Venn: ${s.venn}`);
  lines.push(...s.notes);
  showToast(lines.join('\n'), 'success', { duration: lines.length > 1 ? 9000 : 5000, multiline: lines.length > 1 });
  return true;
}
