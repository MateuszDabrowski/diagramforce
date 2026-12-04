// sql-lineage.js - read a SQL query as a lineage: its tables with the columns it reads, the joins between those columns,
// and the result columns with where each comes from (1.29.0; owner, 2026-11-30: "a pair of diagrams - the venn next to
// a data model diagram so that the data model shows fields, tables and joins, and venn shows how they impact the
// result"). Pure, zero-dep: no DOM, unit-tested in dev/tests/sql-lineage.test.js. js/persistence/sql-convert.js draws it.
//
// The shape is SQL Studio's lineage, which it sends to Diagramforce as a Data Mapping - without SQL Studio's schema:
// a card lists only the columns the query NAMES, with no types, and a column with no table name in a query of several
// tables cannot be placed (a note says so). It reads the outer query only; subqueries and CTEs are skipped, as in
// js/sql-join.js, whose tokeniser and FROM reader it shares.
import { tokenize, readFrom, isWord, isOp, skipParens, splitTop, CLAUSE_END } from './sql-join.js?v=1.29.2';

// Words that are never a column: keywords, types (CAST(x AS INT)) and the dateparts of DATEADD / DATEDIFF / DATEPART,
// which read as bare words inside a call.
const NOT_COLUMN = new Set(['SELECT', 'FROM', 'WHERE', 'AND', 'OR', 'NOT', 'NULL', 'IS', 'IN', 'LIKE', 'ILIKE', 'BETWEEN', 'CASE',
  'WHEN', 'THEN', 'ELSE', 'END', 'AS', 'ON', 'DISTINCT', 'TOP', 'PERCENT', 'WITH', 'TIES', 'ASC', 'DESC', 'BY', 'GROUP', 'ORDER',
  'HAVING', 'UNION', 'ALL', 'EXISTS', 'ANY', 'SOME', 'OVER', 'PARTITION', 'ROWS', 'RANGE', 'PRECEDING', 'FOLLOWING', 'CURRENT',
  'ROW', 'UNBOUNDED', 'TRUE', 'FALSE', 'COLLATE', 'ESCAPE', 'INTERVAL', 'INTO', 'INSERT', 'VALUES', 'FILTER', 'WITHIN', 'USING']);
const TYPE_WORDS = new Set(['INT', 'INTEGER', 'BIGINT', 'SMALLINT', 'TINYINT', 'DECIMAL', 'NUMERIC', 'FLOAT', 'REAL', 'MONEY', 'BIT',
  'CHAR', 'VARCHAR', 'NCHAR', 'NVARCHAR', 'TEXT', 'DATE', 'DATETIME', 'DATETIME2', 'TIME', 'TIMESTAMP', 'BOOLEAN', 'STRING', 'DOUBLE']);
const DATEPARTS = new Set(['YEAR', 'QUARTER', 'MONTH', 'DAYOFYEAR', 'DAY', 'WEEK', 'WEEKDAY', 'HOUR', 'MINUTE', 'SECOND',
  'MILLISECOND', 'YY', 'YYYY', 'QQ', 'Q', 'MM', 'M', 'DY', 'Y', 'DD', 'D', 'WK', 'WW', 'DW', 'W', 'HH', 'MI', 'N', 'SS', 'S', 'MS']);
const QUERY_END = new Set(['UNION', 'EXCEPT', 'INTERSECT']);
const isNameTok = (t) => t && (t.t === 'word' || t.t === 'name');
const nameOf = (t) => (t.t === 'str' ? t.v.slice(1, -1).replace(/''/g, "'") : String(t.v));

/** Whether pasted text is a SQL query this reads: after any leading comments, SELECT, WITH or INSERT, and a FROM. */
export function looksLikeSql(text) {
  const t = String(text || '').replace(/^(\s|--[^\n]*\n?|\/\*[\s\S]*?\*\/)*/, '');
  return /^(SELECT|WITH|INSERT)\b/i.test(t) && /\bFROM\b/i.test(t);
}

/**
 * Read `sql` as a lineage: { tables: [{ name, alias, columns: [name] }], joins: [{ from: [table, column], to: [table,
 * column] }], outputs: [{ name, expr, kind: 'column' | 'expression' | 'star', inputs: [[table, column]] }], target, notes }
 * - tables by index in FROM order, columns in the order the query first names them (its result columns first) - or
 * { error } in plain words.
 */
export function readQueryLineage(sql) {
  const text = String(sql ?? '');
  const toks = tokenize(text);
  if (!toks.length) return { error: 'Paste a query that starts with SELECT, WITH or INSERT.' };
  const read = readFrom(toks);
  if (read.error === 'nofrom') return { error: 'No FROM found. Paste the whole query, from SELECT to its joins.' };
  if (read.error === 'group') return { error: 'The FROM nests joins in parentheses: the import reads a chain of joins, one after another.' };
  if (read.error === 'apply') return { error: 'An APPLY runs a query for each row: the import reads joins only.' };
  if (read.error) return { error: read.error === 'nojoin' ? `Expected JOIN after "${read.word}".` : 'The FROM has no table to read.' };
  const notes = [];
  const { tables: refs, kinds, ons } = read;

  // The outer SELECT: the last depth-0 SELECT before the FROM (a CTE's sits deeper; INSERT ... SELECT has one).
  let select = -1, depth = 0, target = null;
  for (let i = 0; i < read.from; i++) {
    const t = toks[i];
    if (isOp(t, '(')) depth++;
    else if (isOp(t, ')')) depth--;
    else if (depth === 0 && isWord(t, 'SELECT')) select = i;
    // INSERT [INTO] target ... SELECT, or SELECT ... INTO target FROM: the result's name.
    else if (depth === 0 && isWord(t, 'INTO') && isNameTok(toks[i + 1])) {
      let k = i + 1;
      while (isOp(toks[k + 1], '.') && isNameTok(toks[k + 2])) k += 2;
      target = String(toks[k].v);
    } else if (depth === 0 && isWord(t, 'INSERT') && isNameTok(toks[i + 1]) && !isWord(toks[i + 1], 'INTO')) target = String(toks[i + 1].v);
  }
  if (select < 0) return { error: 'No SELECT found before the FROM.' };
  // The select list ends at a depth-0 INTO (SELECT ... INTO t FROM) or at the FROM.
  let listEnd = read.from;
  depth = 0;
  for (let i = select + 1; i < read.from; i++) {
    if (isOp(toks[i], '(')) depth++;
    else if (isOp(toks[i], ')')) depth--;
    else if (depth === 0 && isWord(toks[i], 'INTO')) { listEnd = i; break; }
  }
  let listStart = select + 1;
  while (isWord(toks[listStart], 'DISTINCT', 'ALL')) listStart++;
  if (isWord(toks[listStart], 'TOP')) {
    listStart++;
    listStart = isOp(toks[listStart], '(') ? skipParens(toks, listStart) : listStart + 1;
    while (isWord(toks[listStart], 'PERCENT', 'WITH', 'TIES')) listStart++;
  }

  const byRef = new Map();
  refs.forEach((t, k) => { for (const key of [t.alias, t.name]) if (key && !byRef.has(key.toLowerCase())) byRef.set(key.toLowerCase(), k); });
  const single = refs.length === 1 ? 0 : -1;
  const columns = refs.map(() => []);
  const seen = refs.map(() => new Set());
  let unplaced = 0;
  const unplacedNames = new Set();
  const note = (table, column) => {
    if (table < 0) { if (!unplacedNames.has(column.toLowerCase())) { unplacedNames.add(column.toLowerCase()); unplaced++; } return; }
    const key = column.toLowerCase();
    if (!seen[table].has(key)) { seen[table].add(key); columns[table].push(column); }
  };
  /** The columns toks[s, e) reads, as [table, column] in order: `q.col` by its qualifier, a bare word by the one table a
   *  single-table query has (-1 otherwise). Subqueries are skipped; a call's name, keywords, types and dateparts are
   *  no column. `skip` holds token indexes that are not columns (an output's alias). */
  const refsIn = (s, e, skip = null) => {
    const out = [];
    let calls = 0;
    const callStack = [];
    for (let i = s; i < e; i++) {
      const t = toks[i];
      if (isOp(t, '(')) {
        if (isWord(toks[i + 1], 'SELECT', 'WITH')) { i = skipParens(toks, i) - 1; continue; }
        const isCall = i > s && toks[i - 1].t === 'word' && !NOT_COLUMN.has(toks[i - 1].up);
        callStack.push(isCall); if (isCall) calls++;
        continue;
      }
      if (isOp(t, ')')) { if (callStack.pop()) calls--; continue; }
      if (skip?.has(i)) continue;
      if (isNameTok(t) && isOp(toks[i + 1], '.') && isNameTok(toks[i + 2]) && !(i > 0 && isOp(toks[i - 1], '.'))) {
        // q.col, or schema.q.col: the qualifier is the part before the column.
        let k = i;
        while (isOp(toks[k + 3], '.') && isNameTok(toks[k + 4])) k += 2;
        if (isOp(toks[k + 3], '(')) { i = k + 2; continue; }   // a schema-qualified call: dbo.fn(...)
        const table = byRef.get(String(toks[k].v).toLowerCase());
        out.push([table ?? -1, String(toks[k + 2].v)]);
        i = k + 2;
        continue;
      }
      if (isOp(toks[i + 1], '.') && isOp(toks[i + 2], '*')) { i += 2; continue; }   // x.*
      const bare = (t.t === 'name' || (t.t === 'word' && !NOT_COLUMN.has(t.up) && !TYPE_WORDS.has(t.up) && !t.v.startsWith('@')
        && !(calls && DATEPARTS.has(t.up)) && toks[i + 1]?.t !== 'str'))
        && !isOp(toks[i + 1], '(') && !isOp(toks[i + 1], '.') && !(i > 0 && isOp(toks[i - 1], '.'));
      if (bare) out.push([single, String(t.v)]);
    }
    return out;
  };
  const textOf = (s, e) => text.slice(toks[s].at, toks[e - 1].end).replace(/\s+/g, ' ').trim();

  // The result columns: the select list split at its top-level commas.
  const outputs = [];
  const items = [];
  depth = 0;
  let from = listStart;
  for (let i = listStart; i < listEnd; i++) {
    if (isOp(toks[i], '(')) depth++;
    else if (isOp(toks[i], ')')) depth--;
    else if (depth === 0 && isOp(toks[i], ',')) { items.push([from, i]); from = i + 1; }
  }
  if (listEnd > from) items.push([from, listEnd]);
  for (const [a, b] of items) {
    if (b - a === 1 && isOp(toks[a], '*')) { outputs.push({ name: '*', expr: '*', kind: 'star', inputs: [] }); continue; }
    if (b - a === 3 && isOp(toks[a + 1], '.') && isOp(toks[a + 2], '*')) { outputs.push({ name: `${toks[a].v}.*`, expr: `${toks[a].v}.*`, kind: 'star', inputs: [] }); continue; }
    let alias = null, s = a, e = b;
    const skip = new Set();
    if (b - a > 2 && isNameTok(toks[a]) && isOp(toks[a + 1], '=') && !isOp(toks[a + 2], '=')) { alias = nameOf(toks[a]); s = a + 2; }   // T-SQL: alias = expr
    else if (b - a > 2 && isWord(toks[b - 2], 'AS')) { alias = nameOf(toks[b - 1]); e = b - 2; }
    else if (b - a >= 2 && (isNameTok(toks[b - 1]) || toks[b - 1].t === 'str') && !(toks[b - 1].t === 'word' && NOT_COLUMN.has(toks[b - 1].up))
      && !isOp(toks[b - 2], '.') && (toks[b - 2].t !== 'op' || isOp(toks[b - 2], ')'))) { alias = nameOf(toks[b - 1]); e = b - 1; }
    const inputs = refsIn(s, e, skip);
    const plain = (e - s === 1 && isNameTok(toks[s])) || (e - s === 3 && isNameTok(toks[s]) && isOp(toks[s + 1], '.') && isNameTok(toks[s + 2]));
    const expr = textOf(s, e);
    const name = alias || (plain ? String(toks[e - 1].v) : (expr.length > 40 ? `${expr.slice(0, 37)}...` : expr));
    const uniq = [];
    for (const r of inputs) if (!uniq.some((u) => u[0] === r[0] && u[1].toLowerCase() === r[1].toLowerCase())) uniq.push(r);
    outputs.push({ name, expr, kind: plain ? 'column' : 'expression', inputs: uniq });
  }
  if (outputs.some((o) => o.kind === 'star')) notes.push('SELECT * returns every column of its tables, which only their schema lists: the cards show the columns the query names.');

  // Every column the outer query reads, in order: the select list, each ON, then the WHERE, GROUP BY, HAVING and ORDER
  // BY up to the end of the query (a UNION's next query is another query).
  for (const o of outputs) for (const [t, c] of o.inputs) note(t, c);
  for (const on of ons) if (on) for (const [t, c] of refsIn(on.s, on.e)) note(t, c);
  let end = read.end;
  depth = 0;
  while (end < toks.length) {
    const t = toks[end];
    if (isOp(t, '(')) depth++;
    else if (isOp(t, ')')) { if (depth === 0) break; depth--; }
    else if (depth === 0 && (isOp(t, ';') || (t.t === 'word' && QUERY_END.has(t.up)))) break;
    end++;
  }
  // A bare word that names a result column (ORDER BY Opens) is that column, not one of a table.
  const outNames = new Set(outputs.map((o) => o.name.toLowerCase()));
  for (const [t, c] of refsIn(read.end, end)) if (!(t < 0 && outNames.has(c.toLowerCase()))) note(t, c);
  if (unplaced) {
    notes.push(unplaced === 1 ? '1 column has no table name, so it is not on a card: write it as alias.column to place it.'
      : `${unplaced} columns have no table name, so they are not on a card: write them as alias.column to place them.`);
  }

  // The joins: each ON's equalities between columns of two tables (and a comma join's, in the WHERE), one per pair.
  const joins = [];
  const equalities = (s, e) => {
    const { parts, ops } = splitTop(toks, s, e);
    if (ops.some((o) => o === 'OR')) return;   // an OR joins on one pair or another: no column pair holds for every row
    for (const p of parts) {
      let ps = p.s, pe = p.e;
      while (isOp(toks[ps], '(') && skipParens(toks, ps) === pe) { ps++; pe--; }
      if (ps !== p.s) { equalities(ps, pe); continue; }
      let eq = -1;
      for (let i = ps; i < pe; i++) if (isOp(toks[i], '=') && !isOp(toks[i - 1], '<') && !isOp(toks[i - 1], '>') && !isOp(toks[i - 1], '!')) { eq = i; break; }
      if (eq < 0) continue;
      const l = refsIn(ps, eq), r = refsIn(eq + 1, pe);
      if (l.length !== 1 || r.length !== 1 || l[0][0] < 0 || r[0][0] < 0 || l[0][0] === r[0][0]) continue;
      const [x, y] = l[0][0] < r[0][0] ? [l[0], r[0]] : [r[0], l[0]];
      if (!joins.some((j) => j.from[0] === x[0] && j.to[0] === y[0] && j.from[1].toLowerCase() === x[1].toLowerCase() && j.to[1].toLowerCase() === y[1].toLowerCase())) {
        joins.push({ from: x, to: y });
      }
    }
  };
  for (const on of ons) if (on) equalities(on.s, on.e);
  if (kinds.includes('comma') && isWord(toks[read.end], 'WHERE')) {
    let we = read.end + 1;
    depth = 0;
    while (we < end) {
      const t = toks[we];
      if (isOp(t, '(')) depth++; else if (isOp(t, ')')) depth--;
      else if (depth === 0 && t.t === 'word' && CLAUSE_END.has(t.up)) break;
      we++;
    }
    equalities(read.end + 1, we);
  }

  // Names as written, without schema prefixes; a table joined to itself is told apart by its alias (as in sql-join.js).
  const counts = new Map();
  for (const t of refs) counts.set(t.name.toLowerCase(), (counts.get(t.name.toLowerCase()) || 0) + 1);
  const tables = refs.map((t, k) => ({ name: counts.get(t.name.toLowerCase()) > 1 && t.alias ? `${t.name} (${t.alias})` : t.name, alias: t.alias, columns: columns[k] }));
  return { tables, joins, outputs, target, notes };
}
