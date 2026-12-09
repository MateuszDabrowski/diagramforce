// sql-join.js - read a SQL query's tables, joins and WHERE for a join Venn (1.29.0; owner, 2026-11-08: "a join Venn
// from a pasted SQL query", built 2026-11-30; SQL Studio parity the same day: four tables, and what the WHERE removes
// or filters). Pure, zero-dep: no DOM, unit-tested in dev/tests/sql-join.test.js.
//
// It reads only what a Venn can draw: the OUTER query's FROM table and the tables it joins, in order, with each join's
// type; the earlier tables each join's ON needs a row of (`joinOn`); and the WHERE as conditions over tables - which
// need a row of a table, which need none (`b.Key IS NULL`), and which it cannot read (js/venn-model.js joinStates draws
// them). The rules are SQL Studio's Venn (vennCombinations, vennAnalyse) without its schema: a comparison on a column
// is never true for NULL, so it needs a row of the column's table; `x.k IS NULL` needs no row of x where k is a column
// an ON compares (a matched row always has it) or reads as a key. It is a reader, not a SQL parser: it tokenises
// (strings, quoted names and comments stay whole), tracks parentheses, and never looks inside a subquery or a CTE
// except to skip it.

export const CLAUSE_END = new Set(['WHERE', 'GROUP', 'ORDER', 'HAVING', 'LIMIT', 'OFFSET', 'FETCH', 'UNION', 'EXCEPT',
  'INTERSECT', 'QUALIFY', 'WINDOW', 'FOR', 'RETURNING']);
const JOIN_WORDS = new Set(['JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'CROSS', 'NATURAL', 'OUTER', 'STRAIGHT_JOIN']);
const NOT_ALIAS = new Set([...CLAUSE_END, ...JOIN_WORDS, 'ON', 'USING', 'AS', 'SELECT', 'FROM', 'AND', 'OR']);

/** Tokens: { t: 'word' | 'name' | 'str' | 'num' | 'op', v, up?, at, end } (`at` / `end` the offsets in the text). Quoted
 *  names ("x", `x`, [x]) are names. */
export function tokenize(sql) {
  const s = String(sql ?? '');
  const out = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '-' && s[i + 1] === '-') { while (i < s.length && s[i] !== '\n') i++; continue; }
    if (c === '/' && s[i + 1] === '*') { const e = s.indexOf('*/', i + 2); i = e < 0 ? s.length : e + 2; continue; }
    if (c === "'") {
      let j = i + 1;
      while (j < s.length && !(s[j] === "'" && s[j + 1] !== "'")) j += s[j] === "'" ? 2 : 1;
      out.push({ t: 'str', v: s.slice(i, j + 1), at: i, end: j + 1 }); i = j + 1; continue;
    }
    if (c === '"' || c === '`' || c === '[') {
      const close = c === '[' ? ']' : c;
      const e = s.indexOf(close, i + 1);
      const v = s.slice(i + 1, e < 0 ? s.length : e);
      out.push({ t: 'name', v, at: i, end: e < 0 ? s.length : e + 1 }); i = e < 0 ? s.length : e + 1; continue;
    }
    const w = /^[A-Za-z_$#@][\w$#@]*/.exec(s.slice(i));
    if (w) { out.push({ t: 'word', v: w[0], up: w[0].toUpperCase(), at: i, end: i + w[0].length }); i += w[0].length; continue; }
    const n = /^\d[\d.]*/.exec(s.slice(i));
    if (n) { out.push({ t: 'num', v: n[0], at: i, end: i + n[0].length }); i += n[0].length; continue; }
    out.push({ t: 'op', v: c, at: i, end: i + 1 }); i++;
  }
  return out;
}

export const isWord = (tok, ...ups) => tok?.t === 'word' && ups.includes(tok.up);
const isName = (tok) => tok?.t === 'name' || (tok?.t === 'word' && !NOT_ALIAS.has(tok.up));

/** Skip a balanced ( ... ) starting at `i` (a '(' token); returns the index after the matching ')'. */
export function skipParens(toks, i) {
  let depth = 0;
  for (; i < toks.length; i++) {
    if (toks[i].v === '(' && toks[i].t === 'op') depth++;
    else if (toks[i].v === ')' && toks[i].t === 'op') { depth--; if (depth === 0) return i + 1; }
  }
  return toks.length;
}

/** A table reference at `i`: a dotted name or a parenthesised subquery, then an optional [AS] alias. */
function readTableRef(toks, i) {
  let name = null, subquery = false;
  if (toks[i]?.v === '(' && toks[i].t === 'op') { i = skipParens(toks, i); subquery = true; }
  else if (isName(toks[i])) {
    const parts = [toks[i].v]; i++;
    while (toks[i]?.v === '.' && (toks[i + 1]?.t === 'name' || toks[i + 1]?.t === 'word')) { parts.push(toks[i + 1].v); i += 2; }
    name = parts[parts.length - 1];
    // A table function call (`FROM unnest(...)`): skip its arguments, keep its name.
    if (toks[i]?.v === '(' && toks[i].t === 'op') i = skipParens(toks, i);
  } else return null;
  let alias = null;
  if (isWord(toks[i], 'AS')) i++;
  if (isName(toks[i])) { alias = toks[i].v; i++; }
  return { ref: { name: name || alias || 'subquery', alias, subquery }, i };
}

// Calls and words whose result is not NULL for a NULL column, so a condition through them can hold in a row with no row
// of the column's table: the Venn cannot tell what such a condition keeps (SQL Studio: nullPassingColumns' complement).
const NULL_SAFE = new Set(['ISNULL', 'COALESCE', 'IFNULL', 'NVL', 'NVL2', 'CONCAT', 'CONCAT_WS', 'IIF', 'CASE', 'EXISTS', 'DECODE']);
const COND_WORDS = new Set(['AND', 'OR', 'NOT', 'IS', 'NULL', 'IN', 'LIKE', 'ILIKE', 'BETWEEN', 'TRUE', 'FALSE', 'CASE', 'WHEN',
  'THEN', 'ELSE', 'END', 'ESCAPE', 'COLLATE', 'AS', 'ANY', 'ALL', 'SOME', 'EXISTS', 'SELECT', 'DISTINCT']);
// A column read as a key, which a row of its table always has: `b.Id IS NULL` then means no row of b, the anti-join.
const KEY_NAME = /(^id$|id$|_id$|key$)/i;
const MAX_ALTERNATIVES = 64;   // SQL Studio's VENN_MAX_ALTERNATIVES: past it, a condition is read as able to be true
const MAX_TABLES = 4;          // four ellipses are the most that give every combination of tables an area
const LETTERS = ['A', 'B', 'C', 'D'];
const lettersOf = (mask) => LETTERS.filter((_, i) => mask & (1 << i)).join('');
export const isOp = (tok, v) => tok?.t === 'op' && tok.v === v;

/** The parts of toks[s, e) joined by AND or OR at its own level - not inside parentheses or a CASE, and not the AND of
 *  a BETWEEN - with the words between them. */
export function splitTop(toks, s, e) {
  const parts = [], ops = [];
  let depth = 0, cases = 0, between = false, from = s;
  for (let i = s; i < e; i++) {
    const t = toks[i];
    if (isOp(t, '(')) depth++;
    else if (isOp(t, ')')) depth--;
    else if (depth === 0 && t.t === 'word') {
      if (t.up === 'CASE') cases++;
      else if (t.up === 'END' && cases) cases--;
      else if (!cases && t.up === 'BETWEEN') between = true;
      else if (!cases && (t.up === 'AND' || t.up === 'OR')) {
        if (t.up === 'AND' && between) { between = false; continue; }
        parts.push({ s: from, e: i }); ops.push(t.up); from = i + 1;
      }
    }
  }
  parts.push({ s: from, e });
  return { parts: parts.filter((p) => p.e > p.s), ops };
}

/** A reader of conditions over the FROM's tables. `byRef` maps an alias or table name (lower case) to its index. */
function conditionReader(toks, byRef, keyColumns) {
  const notes = new Set();
  /** The column at i - a qualifier, a dot, a name, and no dot or ( after it (that would be a deeper name or a call) -
   *  as { table (index, or -1 for a qualifier that is no table of the FROM), column, next }, or null. */
  const columnAt = (i) => {
    const q = toks[i], d = toks[i + 1], c = toks[i + 2];
    if (!(q && (q.t === 'word' || q.t === 'name') && isOp(d, '.') && c && (c.t === 'word' || c.t === 'name'))) return null;
    if (isOp(toks[i + 3], '.') || isOp(toks[i + 3], '(')) return null;
    if (i > 0 && isOp(toks[i - 1], '.')) return null;   // the end of schema.table.column is read from `table`
    const table = byRef.get(String(q.v).toLowerCase());
    return { table: table ?? -1, column: String(c.v), next: i + 3 };
  };
  /** What toks[s, e) reads: the mask of its tables' columns, whether it reads a column with no table (`bare`), and
   *  whether it goes through something that is not NULL for a NULL column (`safe`). Subqueries are skipped. */
  const scan = (s, e) => {
    let mask = 0, bare = false, safe = false;
    const calls = [];
    for (let i = s; i < e; i++) {
      const t = toks[i];
      if (isOp(t, '(')) {
        if (toks[i + 1]?.t === 'word' && (toks[i + 1].up === 'SELECT' || toks[i + 1].up === 'WITH')) { i = skipParens(toks, i) - 1; continue; }
        calls.push(i > s && toks[i - 1].t === 'word' && !COND_WORDS.has(toks[i - 1].up));
        continue;
      }
      if (isOp(t, ')')) { calls.pop(); continue; }
      if (t.t === 'word' && NULL_SAFE.has(t.up)) safe = true;
      const col = columnAt(i);
      if (col) {
        if (col.table >= 0) mask |= 1 << col.table; else bare = true;
        i = col.next - 1;
        continue;
      }
      // A bare word: a column with no table, unless it is a call's name, a keyword, a variable, or inside a call (a
      // datepart such as DATEADD(day, ...)), or the N of N'text'.
      if (t.t === 'word' && !COND_WORDS.has(t.up) && !t.v.startsWith('@') && !isOp(toks[i + 1], '(') && !isOp(toks[i + 1], '.')
        && !(i > 0 && isOp(toks[i - 1], '.')) && toks[i + 1]?.t !== 'str' && !calls.some(Boolean)) bare = true;
      if (t.t === 'name' && !isOp(toks[i + 1], '.') && !(i > 0 && isOp(toks[i - 1], '.'))) bare = true;
    }
    return { mask, bare, safe };
  };
  const always = () => ({ needs: 0, without: 0 });
  /** One part, with no AND or OR of its own level: { alts, unread, reads }. */
  const readPart = (s, e) => {
    if (isOp(toks[s], '(') && skipParens(toks, s) === e && !(toks[s + 1]?.t === 'word' && ['SELECT', 'WITH'].includes(toks[s + 1].up))) {
      return readSpan(s + 1, e - 1);
    }
    const r = scan(s, e);
    const col = columnAt(s);
    // x.k IS NULL: no row of x, where a row of x always has k - a column an ON compares, or one named as a key.
    if (col && col.table >= 0 && col.next === e - 2 && isWord(toks[e - 2], 'IS') && isWord(toks[e - 1], 'NULL')) {
      const key = keyColumns.has(`${col.table}.${col.column.toLowerCase()}`);
      if (key || KEY_NAME.test(col.column)) {
        if (!key) notes.add(`${col.column} IS NULL reads as no row of its table: ${col.column} reads as a key, which every row has.`);
        return { alts: [{ needs: 0, without: 1 << col.table }], unread: false, reads: 1 << col.table };
      }
      return { alts: [always()], unread: true, reads: r.mask };
    }
    // Any other IS NULL, or a call that is not NULL for NULL, can hold with no row of the table.
    let isNull = false;
    for (let i = s; i + 1 < e; i++) if (isWord(toks[i], 'IS') && isWord(toks[i + 1], 'NULL')) isNull = true;
    if (isNull || r.safe || (!r.mask && r.bare)) return { alts: [always()], unread: true, reads: r.mask };
    if (r.bare) notes.add('A condition reads a column with no table name: the Venn reads it by the columns that have one.');
    return { alts: [{ needs: r.mask, without: 0 }], unread: false, reads: r.mask };
  };
  /** A condition: the alternatives it is true in - the groups joined by AND between its ORs, through its parentheses
   *  (SQL Studio's vennAlternatives) - each { needs, without } as masks. A part it cannot read is read as able to be
   *  true, and `unread` says one was. */
  function readSpan(s, e) {
    const { parts, ops } = splitTop(toks, s, e);
    const groups = [[]];
    parts.forEach((p, i) => { if (i > 0 && ops[i - 1] === 'OR') groups.push([]); groups[groups.length - 1].push(p); });
    const alts = [];
    let unread = false, reads = 0;
    for (const group of groups) {
      let product = [always()];
      for (const p of group) {
        const r = readPart(p.s, p.e);
        unread = unread || r.unread;
        reads |= r.reads;
        if (product.length * r.alts.length > MAX_ALTERNATIVES) { unread = true; continue; }
        product = product.flatMap((a) => r.alts.map((b) => ({ needs: a.needs | b.needs, without: a.without | b.without })));
      }
      alts.push(...product);
    }
    if (alts.length > MAX_ALTERNATIVES) return { alts: [always()], unread: true, reads };
    const seen = new Set();
    return { alts: alts.filter((a) => { const k = `${a.needs}/${a.without}`; if (seen.has(k)) return false; seen.add(k); return true; }), unread, reads };
  }
  return { readSpan, scan, columnAt, notes };
}

/**
 * The OUTER query's FROM (the first FROM at parenthesis depth 0: a CTE's or a subquery's sits deeper): its tables in
 * order, each later one's join kind ('inner' | 'left' | 'right' | 'full' | 'cross' | 'comma') and ON span ({ s, e }
 * token indexes, or null), `clauses` each join's whole condition with its keyword (ON ... or USING (...), { s, e }, or
 * null: the join caption prints it), `starts` each table's first token (its JOIN or comma for a later one), `from` the
 * FROM's index and `end` the index after the FROM clause. Or { error } with a code
 * - 'nofrom', 'notable', 'group' (a join in parentheses), 'apply', 'joinnotable', 'nojoin' (with the `word`) - that
 * each caller words for itself. Shared by the join Venn (readJoinQuery) and the SQL lineage (sql-lineage.js).
 */
export function readFrom(toks) {
  let depth = 0, from = -1;
  for (let i = 0; i < toks.length; i++) {
    const tk = toks[i];
    if (isOp(tk, '(')) depth++;
    else if (isOp(tk, ')')) depth--;
    else if (depth === 0 && isWord(tk, 'FROM')) { from = i; break; }
  }
  if (from < 0) return { error: 'nofrom' };
  const tables = [], kinds = [], ons = [], clauses = [], starts = [from + 1];
  const isGroup = (i) => isOp(toks[i], '(') && !(toks[i + 1]?.t === 'word' && ['SELECT', 'WITH'].includes(toks[i + 1].up));
  let i = from + 1;
  if (isGroup(i)) return { error: 'group' };
  const first = readTableRef(toks, i);
  if (!first) return { error: 'notable' };
  tables.push(first.ref); i = first.i;
  while (i < toks.length) {
    const tk = toks[i];
    if (tk.t === 'op' && (tk.v === ';' || tk.v === ')')) break;
    if (tk.t === 'word' && CLAUSE_END.has(tk.up)) break;
    if (isWord(tk, 'CROSS', 'OUTER') && isWord(toks[i + 1], 'APPLY')) return { error: 'apply' };
    let kind = null;
    const start = i;
    if (tk.t === 'op' && tk.v === ',') { kind = 'comma'; i++; }
    else if (tk.t === 'word' && JOIN_WORDS.has(tk.up)) {
      // [NATURAL] [INNER | CROSS | LEFT [OUTER] | RIGHT [OUTER] | FULL [OUTER]] JOIN
      let k = 'inner';
      while (toks[i] && isWord(toks[i], 'NATURAL', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'CROSS', 'OUTER')) {
        const u = toks[i].up;
        if (u === 'LEFT') k = 'left'; else if (u === 'RIGHT') k = 'right'; else if (u === 'FULL') k = 'full'; else if (u === 'CROSS') k = 'cross';
        i++;
      }
      if (!isWord(toks[i], 'JOIN', 'STRAIGHT_JOIN')) return { error: 'nojoin', word: tk.v };
      i++;
      kind = k;
    } else { i++; continue; }
    if (isGroup(i)) return { error: 'group' };
    const ref = readTableRef(toks, i);
    if (!ref) return { error: 'joinnotable' };
    tables.push(ref.ref); kinds.push(kind); starts.push(start); i = ref.i;
    let on = null, clause = null;
    const kw = i;
    // The join's condition: ON <expr> or USING (...), up to the next join, comma, clause or the end.
    if (isWord(toks[i], 'USING')) { i++; if (isOp(toks[i], '(')) i = skipParens(toks, i); clause = { s: kw, e: i }; }
    else if (isWord(toks[i], 'ON')) {
      i++;
      const s = i;
      while (i < toks.length) {
        const t2 = toks[i];
        if (isOp(t2, '(')) { i = skipParens(toks, i); continue; }
        if (t2.t === 'op' && (t2.v === ',' || t2.v === ';' || t2.v === ')')) break;
        if (t2.t === 'word' && (CLAUSE_END.has(t2.up) || JOIN_WORDS.has(t2.up))) break;
        i++;
      }
      on = { s, e: i };
      clause = { s: kw, e: i };
    }
    ons.push(on); clauses.push(clause);
  }
  return { from, tables, kinds, ons, clauses, starts, end: i };
}

/**
 * Read `sql` for a join Venn. Returns { tables: [{ name, alias }], joins, joinOn, where, notes } or { error } in plain
 * words. `tables` has 2 to 4 entries; `joins` one per table after the first, as js/venn-model.js JOINS keys (inner,
 * left, right, full); `joinOn` per join the letters of the earlier tables its ON needs a row of; `where` the WHERE's
 * conditions as js/venn-model.js joinStates reads them ({ text, needs, without, anyOf, filters }); `notes` what it
 * simplified or assumed, in plain words.
 */
/** A table's name as a Venn set's label: a Data 360 object loses its namespace and type ("ssot__PersonalizationLog__dlm"
 *  reads "PersonalizationLog"), so four of them leave the ellipses room. The cards keep the full API name. */
export function setLabel(name) {
  const m = /^(.*?)(\s\([^)]*\))?$/.exec(String(name || ''));
  const bare = m[1].replace(/^ssot__/i, '').replace(/__(dlm|dll|dlo|cio)$/i, '');
  return (bare || m[1]) + (m[2] || '');
}

export function readJoinQuery(sql) {
  const text = String(sql ?? '');
  const toks = tokenize(text);
  if (!toks.length) return { error: 'Paste a query that starts with SELECT or WITH.' };
  const read = readFrom(toks);
  const VENN_ERRORS = Object.assign(Object.create(null), {
    nofrom: 'No FROM found. Paste the whole query, from SELECT to its joins.',
    notable: 'The FROM has no table to read.',
    group: 'A join in parentheses nests its joins. A Venn draws a chain of joins: write them one after another.',
    apply: 'An APPLY runs a query for each row: a Venn cannot draw it.',
    joinnotable: 'A JOIN has no table to read.',
  });
  if (read.error) return { error: VENN_ERRORS[read.error] || `Expected JOIN after "${read.word}".` };
  const notes = [];
  const { tables, kinds, ons } = read;
  let i = read.end;
  if (tables.length < 2) return { error: 'The query reads one table. A join Venn needs two to four joined tables.' };
  if (kinds.includes('cross')) return { error: 'A CROSS JOIN pairs every row with every row: a Venn cannot draw it.' };
  const all = tables.length;
  // Every name a column may be qualified by: alias first, then the table's own name. Every table is read, past the
  // fourth too: which four the Venn draws is decided once the WHERE is known.
  const byRef = new Map();
  tables.forEach((t, k) => { for (const key of [t.alias, t.name]) if (key && !byRef.has(key.toLowerCase())) byRef.set(key.toLowerCase(), k); });

  // The columns an ON compares: a matched row always has them, so `x.k IS NULL` on one means no row of x.
  const keyColumns = new Set();
  const probe = conditionReader(toks, byRef, keyColumns);
  for (const on of ons) {
    if (!on) continue;
    for (let k = on.s; k < on.e; k++) {
      const col = probe.columnAt(k);
      if (col && col.table >= 0) keyColumns.add(`${col.table}.${col.column.toLowerCase()}`);
    }
  }
  const reader = conditionReader(toks, byRef, keyColumns);
  /** readSpan, with the notes this reading added (a condition the Venn then leaves out says nothing). */
  const readNoting = (s0, e0) => {
    const before = reader.notes.size;
    const r = reader.readSpan(s0, e0);
    return { ...r, notes: [...reader.notes].slice(before) };
  };
  // Each ON: the earlier tables every alternative of it needs a row of (an OR of different tables needs none of them
  // for certain, so it is read as needing their common ones - it may draw a combination the ON cannot return).
  const onNeeds = ons.map((on, j) => (on ? readNoting(on.s, on.e).alts.reduce((m, a) => m & a.needs, (1 << (j + 1)) - 1) : 0));

  // The FROM loop stopped at the outer query's next clause: its WHERE, if that is what comes next (never a WHERE after a
  // UNION, which belongs to another query). The conditions joined by AND, each its own; a WHERE of alternatives (OR),
  // or a mix, is one condition.
  const conds = [];
  let whereSpan = null;
  if (isWord(toks[i], 'WHERE')) {
    const s = i + 1;
    let e = s, d = 0;
    for (; e < toks.length; e++) {
      const t = toks[e];
      if (isOp(t, '(')) d++;
      else if (isOp(t, ')')) { if (d === 0) break; d--; }
      else if (d === 0 && ((t.t === 'word' && CLAUSE_END.has(t.up)) || isOp(t, ';'))) break;
    }
    if (e > s) whereSpan = { s, e };
    const { parts, ops } = splitTop(toks, s, e);
    const spans = ops.every((o) => o === 'AND') ? parts : [{ s, e }];
    for (const sp of spans) {
      if (sp.e <= sp.s) continue;
      conds.push({ text: text.slice(toks[sp.s].at, toks[sp.e - 1].end).replace(/\s+/g, ' ').trim(), r: readNoting(sp.s, sp.e) });
    }
  }

  // A comma join's WHERE holds its join condition - a plain condition on the comma's table and another - which is its ON,
  // not a filter of the result. With none, every row pairs with every row, as a CROSS JOIN does.
  for (let j = 0; j < kinds.length; j++) {
    if (kinds[j] !== 'comma') continue;
    const bit = 1 << (j + 1);
    const links = conds.filter((c) => !c.r.unread && c.r.alts.length === 1 && !c.r.alts[0].without && (c.r.alts[0].needs & bit) && (c.r.alts[0].needs & ~bit));
    if (!links.length) return { error: 'A comma between tables with no condition linking them pairs every row with every row, as a CROSS JOIN does: a Venn cannot draw it.' };
    for (const c of links) { c.joinCondition = true; onNeeds[j] |= c.r.alts[0].needs & (bit - 1); }
  }

  // The tables the Venn draws: all of them, up to four. Past four, the ones that say most about the result: the FROM
  // table, the tables the WHERE reads, the earlier tables their ONs need, then the rest in FROM order (a six-table
  // tracking query's anti-joins were on its fifth and sixth tables, and drawing the first four dropped them).
  let keep = tables.map((_, k) => k);
  if (all > MAX_TABLES) {
    const order = [0];
    const add = (k) => { if (!order.includes(k)) order.push(k); };
    const reads = conds.filter((c) => !c.joinCondition).reduce((m, c) => m | c.r.reads, 0);
    for (let k = 1; k < all; k++) if (reads & (1 << k)) add(k);
    for (let p = 0; p < order.length; p++) for (let b = 0; b < order[p]; b++) if (onNeeds[order[p] - 1] & (1 << b)) add(b);
    for (let k = 1; k < all; k++) add(k);
    keep = order.slice(0, MAX_TABLES).sort((a, b) => a - b);
    const out = tables.filter((_, k) => !keep.includes(k)).map((t) => t.name);
    const outList = out.length < 2 ? out.join('') : `${out.slice(0, -1).join(', ')} and ${out[out.length - 1]}`;
    notes.push(keep.every((k, n) => k === n)
      ? `The query joins ${all} tables. A Venn draws four, so it shows the first four.`
      : `The query joins ${all} tables. A Venn draws four: the tables its WHERE reads and what their joins need. It leaves out ${outList}.`);
  }
  const keepMask = keep.reduce((m, k) => m | (1 << k), 0);
  const remap = (mask) => keep.reduce((m, k, n) => ((mask & (1 << k)) ? m | (1 << n) : m), 0);
  if (keep.slice(1).some((k) => kinds[k - 1] === 'comma')) notes.push('A comma between tables reads as an INNER JOIN, its WHERE condition as the ON.');

  const where = [];
  let unread = 0, cut = 0;
  for (const c of conds) {
    if (c.joinCondition) continue;
    const r = c.r;
    if (r.reads & ~keepMask) { cut++; continue; }
    notes.push(...r.notes);
    const cond = { text: c.text };
    const pick = (a) => Object.assign({}, a.needs ? { needs: lettersOf(remap(a.needs)) } : {}, a.without ? { without: lettersOf(remap(a.without)) } : {});
    const read = r.alts.filter((a) => a.needs || a.without);
    if (r.unread && !read.length) {
      unread++;
      // A read of one table: it filters that table's rows where every row has it (joinStates decides).
      if (r.reads && !(r.reads & (r.reads - 1))) cond.filters = lettersOf(remap(r.reads));
    } else if (r.alts.length === 1) Object.assign(cond, pick(r.alts[0]));
    else cond.anyOf = r.alts.map(pick);
    if (r.unread && read.length) unread++;
    where.push(cond);
  }
  if (cut) notes.push(`${cut} WHERE condition${cut === 1 ? ' reads a table' : 's read tables'} the Venn leaves out, so ${cut === 1 ? 'it is' : 'they are'} not drawn.`);
  if (unread) notes.push(`${unread} WHERE condition${unread === 1 ? ' goes' : 's go'} through something the Venn cannot read, such as ISNULL or CASE: the panel lists ${unread === 1 ? 'it' : 'them'}.`);

  // Names as written, without schema prefixes; a table joined to itself is told apart by its alias.
  const counts = new Map();
  for (const t of tables) counts.set(t.name.toLowerCase(), (counts.get(t.name.toLowerCase()) || 0) + 1);
  const named = tables.map((t) => ({ name: counts.get(t.name.toLowerCase()) > 1 && t.alias ? `${t.name} (${t.alias})` : t.name, alias: t.alias }));
  return {
    tables: keep.map((k) => named[k]),
    joins: keep.slice(1).map((k) => (kinds[k - 1] === 'comma' ? 'inner' : kinds[k - 1])),
    joinOn: keep.slice(1).map((k) => lettersOf(remap(onNeeds[k - 1]))),
    where, notes: [...new Set(notes)],
    // The drawn tables' places in the FROM, for a caller that draws all of them (sql-convert.js colours their cards).
    kept: keep,
    caption: joinCaption(text, toks, read, keep, whereSpan),
  };
}

const JOIN_KEYWORD = Object.assign(Object.create(null), { inner: 'INNER JOIN', left: 'LEFT JOIN', right: 'RIGHT JOIN', full: 'FULL JOIN' });
const spanText = (text, toks, s, e) => (e > s ? text.slice(toks[s].at, toks[e - 1].end).replace(/\s+/g, ' ').trim() : '');
const reEscape = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The join caption a Venn prints under its sets (1.29.1; owner, 2026-12-04: the diagram should show the query that
 *  explains the Venn): the FROM, each join with its ON or USING, and the WHERE, as written but one to a line, whitespace
 *  collapsed. A join reads as its type ("JOIN" as INNER JOIN), each table as its set is named (setLabel, also where an
 *  ON or the WHERE qualifies a column with the table's own name), a subquery as "(…)" with its alias, and a table the
 *  Venn leaves out (past four) carries a SQL comment saying so. */
function joinCaption(text, toks, read, keep, whereSpan) {
  const { tables, kinds, clauses } = read;
  const renames = tables.filter((t) => !t.subquery && setLabel(t.name) !== t.name)
    .map((t) => [new RegExp(`(^|[^\\w.])${reEscape(t.name)}(?=\\s*\\.)`, 'gi'), setLabel(t.name)]);
  const short = (x) => renames.reduce((acc, [re, label]) => acc.replace(re, `$1${label}`), x);
  const ref = (t) => `${t.subquery ? '(…)' : setLabel(t.name)}${t.alias ? ` ${t.alias}` : ''}`;
  const lines = [`FROM ${ref(tables[0])}`];
  kinds.forEach((kind, j) => {
    const t = tables[j + 1];
    const out = keep.includes(j + 1) ? '' : '  -- not in the Venn';
    // A comma join stays on the line before, as written: "FROM A, B", its condition in the WHERE.
    if (kind === 'comma' && !/ {2}-- /.test(lines[lines.length - 1])) { lines[lines.length - 1] += `, ${ref(t)}${out}`; return; }
    const head = kind === 'comma' ? `, ${ref(t)}` : `${JOIN_KEYWORD[kind] || 'JOIN'} ${ref(t)}`;
    const clause = clauses?.[j] ? ` ${short(spanText(text, toks, clauses[j].s, clauses[j].e))}` : '';
    lines.push(`${head}${clause}${out}`);
  });
  if (whereSpan) lines.push(`WHERE ${short(spanText(text, toks, whereSpan.s, whereSpan.e))}`);
  return lines.join('\n');
}

// ── Set operations (1.30.0; owner, 2026-12-06: "go with the small fixes too" - Fill from SQL reading UNION, INTERSECT
// and EXCEPT) ─────────────────────────────────────────────────────────────────────────────────────────────────────
// A set operation combines whole queries, which is what a Venn of OVERLAPS draws: each query a set, named by its FROM
// table, and the result the areas its rows lie in. INTERSECT binds tighter than UNION and EXCEPT, which apply left to
// right (standard SQL, SQL Server, PostgreSQL); MINUS is Oracle's EXCEPT. ALL keeps duplicates, which no Venn can show.
const SET_OPS = new Set(['UNION', 'INTERSECT', 'EXCEPT', 'MINUS']);

/**
 * Read `sql` as a set operation over 2 to 4 queries. Returns null when its top level has no UNION, INTERSECT or EXCEPT
 * (a set operation inside a subquery or a CTE is that query's own business); else { labels, regions, ops, notes }
 * - `regions` the result's areas by set letters (`{ A: true, AB: true }`) - or { error } in plain words.
 */
export function readSetQuery(sql) {
  const toks = tokenize(String(sql ?? ''));
  const spans = [], ops = [];
  let depth = 0, start = 0;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (isOp(t, '(')) depth++;
    else if (isOp(t, ')')) depth--;
    else if (depth === 0 && t.t === 'word' && SET_OPS.has(t.up)) {
      spans.push([start, i]);
      let j = i + 1, all = false;
      if (isWord(toks[j], 'ALL')) { all = true; j++; } else if (isWord(toks[j], 'DISTINCT')) j++;
      ops.push({ op: t.up === 'MINUS' ? 'EXCEPT' : t.up, all });
      start = j;
      i = j - 1;
    }
  }
  if (!ops.length) return null;
  spans.push([start, toks.length]);
  if (spans.some(([s, e]) => e <= s)) return { error: 'A set operation needs a query on each side.' };
  if (spans.length > MAX_TABLES) return { error: `A Venn draws up to four queries; this one combines ${spans.length}.` };
  // Each query named by its FROM table, as a join's sets are; one with no FROM (SELECT 1) is "Query n".
  const names = spans.map(([s, e], k) => {
    let part = toks.slice(s, e);
    while (part.length > 1 && isOp(part[0], '(') && skipParens(part, 0) === part.length) part = part.slice(1, -1);
    const r = readFrom(part);
    return r.error || !r.tables?.length ? `Query ${k + 1}` : setLabel(r.tables[0].name);
  });
  // The same table on two sides (a UNION of two filters on Subscribers) is told apart by its place.
  const seen = new Map();
  for (const n of names) seen.set(n.toLowerCase(), (seen.get(n.toLowerCase()) || 0) + 1);
  const count = new Map();
  const labels = names.map((n) => {
    if (seen.get(n.toLowerCase()) === 1) return n;
    const k = (count.get(n.toLowerCase()) || 0) + 1;
    count.set(n.toLowerCase(), k);
    return `${n} ${k}`;
  });
  // Evaluate the operations over each area (which sets a row is in): INTERSECT first, then left to right.
  const n = spans.length;
  const inArea = (key, k) => key.includes(LETTERS[k]);
  const result = (key) => {
    let terms = [inArea(key, 0)], tops = [];
    for (let k = 0; k < ops.length; k++) {
      const v = inArea(key, k + 1);
      if (ops[k].op === 'INTERSECT') terms[terms.length - 1] = terms[terms.length - 1] && v;
      else { tops.push(ops[k].op); terms.push(v); }
    }
    return terms.slice(1).reduce((acc, v, k) => (tops[k] === 'UNION' ? acc || v : acc && !v), terms[0]);
  };
  const keys = [];
  for (let mask = 1; mask < (1 << n); mask++) keys.push(LETTERS.filter((_, k) => mask & (1 << k)).join(''));
  const regions = Object.fromEntries(keys.filter(result).map((k) => [k, true]));
  const notes = [];
  if (ops.some((o) => o.all)) notes.push('UNION ALL keeps duplicate rows, which a Venn cannot show: it reads as UNION.');
  if (!Object.keys(regions).length) notes.push('This combination returns no rows in any area.');
  return { labels, regions, ops: ops.map((o) => o.op), notes };
}
