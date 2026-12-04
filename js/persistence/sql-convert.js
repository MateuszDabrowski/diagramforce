// sql-convert.js - a pasted SQL query -> a Data Mapping with the query's join Venn beside it (1.29.0; owner,
// 2026-11-30: "the venn next to a data model diagram so that the data model shows fields, tables and joins, and venn
// shows how they impact the result"). Pure: js/sql-lineage.js reads the tables, columns, joins and result columns,
// js/sql-join.js the Venn's joins and WHERE; this lays them out.
//
// The layout is SQL Studio's lineage, which Diagramforce already opens (dev/tests/e2e/fixtures/
// sqlstudio-four-table-lineage.json): a "Sources" layer with one card per table, a "Query" layer with the result card,
// each join a grey line between the joined columns on their left edges (the app gives each join its own lane), each
// result column a mapping line from the columns it reads - Standard for a column copied, Formula with the expression for
// anything computed. The Venn sits right of the Query layer, its sets coloured as the cards' headers, so a table reads
// as the same thing in both. Without a schema, fields have no type and no key: the query does not say them.
import { readQueryLineage } from '../sql-lineage.js?v=1.29.2';
import { readJoinQuery, setLabel } from '../sql-join.js?v=1.29.2';
import { vennLayout, VENN_DEFAULT_SETS } from '../venn-model.js?v=1.29.2';

const CARD_W = 260, ZONE_PAD = 48, ZONE_W = CARD_W + 2 * ZONE_PAD, LANE_PITCH = ZONE_W + 200;
const HEADER_H = 32, ROW_H = 22, CARD_PAD = 18, CARD_GAP = 36;
const SOURCE_COLOR = '#1D73C9', QUERY_COLOR = '#A06F03', EXTRA_COLOR = '#74797F', JOIN_COLOR = '#74797F';
const VENN_GAP = 120;
const rgba05 = (hex) => { const n = parseInt(hex.slice(1), 16); return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},0.05)`; };
const STUB = 'M 0 0 L -12 0';   // a join's ends: plain, as no key settles its cardinality without the schema

const field = (name, fid) => ({ label: name, apiName: name, type: '', keyType: null, length: null, required: false, deprecated: false, fid });

/**
 * SQL text -> { diagram, stats } or { error }. `title` names the tab and the result card when the query has no INSERT
 * or INTO target. stats: { tables, columns, joins, outputs, venn: true | <why not> , notes }.
 */
export function buildSqlDiagram(sql, { appVersion = '', title = null } = {}) {
  const lin = readQueryLineage(sql);
  if (lin.error) return { error: lin.error };
  const venn = lin.tables.length >= 2 ? readJoinQuery(sql) : { error: 'The query reads one table, so there is no join to draw.' };
  // A table's card takes its Venn set's colour; one the Venn leaves out (past four) is grey.
  const kept = venn.error ? [] : (venn.kept || venn.tables.map((_, k) => k));
  const colorOf = (k) => (kept.includes(k) ? VENN_DEFAULT_SETS[kept.indexOf(k)].color : kept.length ? EXTRA_COLOR : SOURCE_COLOR);
  const name = lin.target || title || 'SQL query';
  const cells = [];

  // Sources: one card per table, its columns in the order the query names them.
  const fidOf = lin.tables.map(() => new Map());
  const cardIds = [];
  let y = ZONE_PAD;
  lin.tables.forEach((t, k) => {
    const id = `obj-${k + 1}`;
    cardIds.push(id);
    const fields = t.columns.map((c, i) => { const fid = `t${k + 1}f${i + 1}`; fidOf[k].set(c.toLowerCase(), fid); return field(c, fid); });
    const h = HEADER_H + Math.max(1, fields.length) * ROW_H + CARD_PAD;
    cells.push({
      id, type: 'sf.DataObject', position: { x: ZONE_PAD, y }, size: { width: CARD_W, height: h }, z: 2000,
      objectName: t.name, headerColor: colorOf(k), attrs: { headerLabel: { text: t.name }, header: { fill: colorOf(k) }, headerCover: { fill: colorOf(k) } },
      fields, showLabels: false, showFieldLengths: false, keyFieldsOnly: false, parent: 'zone-sources',
    });
    y += h + CARD_GAP;
  });
  cells.unshift({
    id: 'zone-sources', type: 'sf.Zone', position: { x: 0, y: 0 }, size: { width: ZONE_W, height: y - CARD_GAP + ZONE_PAD }, z: 0,
    embeds: cardIds, attrs: { body: { fill: rgba05(SOURCE_COLOR), stroke: SOURCE_COLOR }, label: { text: 'Sources', fill: SOURCE_COLOR } },
  });

  // Query: the result card, one row per result column.
  const outFields = lin.outputs.map((o, i) => field(o.name, `q${i + 1}`));
  const qh = HEADER_H + Math.max(1, outFields.length) * ROW_H + CARD_PAD;
  cells.push({
    id: 'zone-query', type: 'sf.Zone', position: { x: LANE_PITCH, y: 0 }, size: { width: ZONE_W, height: qh + 2 * ZONE_PAD }, z: 0,
    embeds: ['obj-query'], attrs: { body: { fill: rgba05(QUERY_COLOR), stroke: QUERY_COLOR }, label: { text: 'Query', fill: QUERY_COLOR } },
  });
  cells.push({
    id: 'obj-query', type: 'sf.DataObject', position: { x: LANE_PITCH + ZONE_PAD, y: ZONE_PAD }, size: { width: CARD_W, height: qh }, z: 2000,
    objectName: name, headerColor: QUERY_COLOR, attrs: { headerLabel: { text: name }, header: { fill: QUERY_COLOR }, headerCover: { fill: QUERY_COLOR } },
    fields: outFields, showLabels: false, showFieldLengths: false, keyFieldsOnly: false, parent: 'zone-query',
    // 1.29.1 (owner, 2026-12-04): the whole query, kept with the card it produced - its panel shows it, monospace.
    query: String(sql).trim(),
  });

  // Mapping lines: a copied column is Standard; anything computed is a Formula carrying its expression, one line from
  // each column it reads.
  let mappings = 0;
  lin.outputs.forEach((o, i) => {
    for (const [t, c] of o.inputs) {
      const fid = t >= 0 ? fidOf[t].get(c.toLowerCase()) : null;
      if (!fid) continue;
      cells.push({
        id: `map-${++mappings}`, type: 'standard.Link', z: 3000,
        source: { id: cardIds[t], port: `field-right-${fid}` }, target: { id: 'obj-query', port: `field-left-q${i + 1}` },
        linkKind: 'mapping', mappingType: o.kind === 'column' ? 'Standard' : 'Formula',
        ...(o.kind === 'column' ? {} : { expressionRule: o.expr }),
      });
    }
  });

  // Joins: grey, between the joined columns' left edges (no linkKind: a relationship, not a mapping).
  lin.joins.forEach((j, i) => {
    const a = fidOf[j.from[0]].get(j.from[1].toLowerCase()), b = fidOf[j.to[0]].get(j.to[1].toLowerCase());
    if (!a || !b) return;
    cells.push({
      id: `rel-${i + 1}`, type: 'standard.Link', z: 3000,
      source: { id: cardIds[j.from[0]], port: `field-left-${a}` }, target: { id: cardIds[j.to[0]], port: `field-left-${b}` },
      router: { name: 'sfManhattan' }, connector: { name: 'rounded', args: { radius: 8 } },
      attrs: { line: { stroke: JOIN_COLOR, strokeWidth: 2,
        sourceMarker: { type: 'path', d: STUB, fill: 'none', stroke: JOIN_COLOR, 'stroke-width': 2 },
        targetMarker: { type: 'path', d: STUB, fill: 'none', stroke: JOIN_COLOR, 'stroke-width': 2 } } },
    });
  });

  // The Venn: which rows the joins and the WHERE return, right of the Query layer, its sets in the cards' colours.
  if (!venn.error) {
    const sets = venn.tables.map((t, k) => ({ label: setLabel(t.name), color: VENN_DEFAULT_SETS[k].color }));
    const w = sets.length >= 4 ? 480 : 360;
    const base = sets.length >= 4 ? 340 : 260;
    // 1.29.1: the caption under the sets prints the query's FROM, joins and WHERE, so the Venn says what it draws.
    const props = { vennMode: 'join', sets, joins: venn.joins, joinOn: venn.joinOn, where: venn.where, caption: venn.caption };
    const extra = vennLayout({ mode: 'join', n: sets.length, w, h: base, joins: venn.joins, joinOn: venn.joinOn, where: venn.where, fontSize: 14, labels: sets.map((s) => s.label), caption: venn.caption });
    cells.push({ id: 'venn', type: 'df.Venn', position: { x: 2 * LANE_PITCH - 200 + VENN_GAP, y: 0 }, size: { width: w, height: base + extra.legend.height + extra.caption.height }, z: 2000, ...props });
  }

  const notes = [...lin.notes, ...(venn.error ? [] : venn.notes)];
  return {
    diagram: { version: 1, appVersion, title: name, diagramType: 'datamapping', graph: { cells } },
    stats: {
      tables: lin.tables.length, columns: lin.tables.reduce((n, t) => n + t.columns.length, 0), joins: lin.joins.length,
      outputs: lin.outputs.length, mappings, venn: venn.error ? venn.error : true, notes: [...new Set(notes)],
    },
  };
}
