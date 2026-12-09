// df.Venn region model - the pure rules behind the Venn shape (js/shapes/venn.js), its panel
// (js/properties/renderers-venn.js) and the spec. Zero-dep leaf: no DOM, no graph, so it is unit-tested directly
// (dev/tests/venn-model.test.js).
//
// A Venn has 2 to 4 sets, A / B / C / D in order. A REGION is the area inside exactly some of the sets, named by their
// letters: 'A' is A only, 'AB' is A and B but no other, 'ABC' is A, B and C. Two sets have 3 regions, three 7, four 15.
// A Venn shows one of two things (`vennMode`, owner review 2026-11-08 - one panel for both read as tangled):
//   'join'      the rows a SQL join returns, drawn as circles (four tables as ellipses): `joins` (one join type per pair
//               of tables, read left to right) fill the regions the join keeps, in one colour. An EXCLUDING join's
//               dropped overlap stays plain (it was grey at first - a second colour to decode, owner review). A WHERE
//               read from SQL (`where`, 1.29.0) marks what it removes, hatched, and what it only filters, a dashed
//               outline, with a legend of the marks used: SQL Studio's Venn, which the owner asked for parity with.
//   'overlaps'  what the sets have in common, drawn as ellipses: each overlap can carry text, and any region - a set's
//               own area included - can be highlighted ('on', or any hex).
// A set's own area always shows the set's name. Each mode keeps the other's settings, so switching loses nothing.

export const SET_LETTERS = ['A', 'B', 'C', 'D'];
/** The most sets a Venn draws: four ellipses are the most that give every combination of sets an area of its own
 *  (1.29.0, the four-table join of SQL Studio's Venn). */
export const MAX_SETS = 4;

/** Region keys for `n` sets, singles first, then pairs, then triples, then all four. */
export function regionKeys(n) {
  const letters = SET_LETTERS.slice(0, Math.max(2, Math.min(MAX_SETS, Number(n) || 2)));
  const out = [];
  const pick = (from, size, acc) => {
    if (acc.length === size) { out.push(acc); return; }
    for (let i = from; i < letters.length; i++) pick(i + 1, size, acc + letters[i]);
  };
  for (let size = 1; size <= letters.length; size++) pick(0, size, '');
  return out;
}

// A COMBINATION is the set of tables a result row has a row of, the others NULL: a mask with one bit per table, A the
// lowest. Each is the region of the same letters.
const keyOf = (mask) => SET_LETTERS.filter((_, i) => mask & (1 << i)).join('');
const maskOf = (letters) => [...String(letters || '')].reduce((m, l) => {
  const i = SET_LETTERS.indexOf(l.toUpperCase());
  return i < 0 ? m : m | (1 << i);
}, 0);

// SQL joins, each by the rows it can return (SQL Studio's vennCombinations): a join of table k changes every
// combination p of the tables before it so - INNER gives p with k; LEFT keeps p and adds p with k; RIGHT gives p with k
// and k alone; FULL keeps p, adds p with k and k alone. An EXCLUDING join is the LEFT / RIGHT / FULL join with
// `WHERE <other side> IS NULL`, so it then drops the rows that matched (`drop`). What it drops is left plain, as the
// owner's JOIN cheat sheet draws it (owner review, 2026-11-08); a WHERE read from SQL marks what it removes instead.
const dropMatched = (q, bit) => !!(q & bit);
const dropEarlier = (q, bit) => !!(q & (bit - 1));
const dropBoth = (q, bit) => !!(q & bit) && !!(q & (bit - 1));
export const JOINS = Object.freeze(Object.assign(Object.create(null), {
  inner:          { label: 'INNER JOIN',           base: 'inner' },
  left:           { label: 'LEFT JOIN',            base: 'left' },
  right:          { label: 'RIGHT JOIN',           base: 'right' },
  full:           { label: 'FULL JOIN',            base: 'full' },
  leftExcluding:  { label: 'LEFT EXCLUDING JOIN',  base: 'left',  drop: dropMatched },
  rightExcluding: { label: 'RIGHT EXCLUDING JOIN', base: 'right', drop: dropEarlier },
  fullExcluding:  { label: 'FULL EXCLUDING JOIN',  base: 'full',  drop: dropBoth },
}));

/** The joins that apply, in order up to the first one not picked: three sets with only the first join show that
 *  join's result whatever the third set holds - step 1 of a three-table join (the owner's cheat sheet; the first
 *  version decided nothing until both were picked). Null for no first join or an unknown join among them. */
function appliedJoins(joins, n) {
  const list = (Array.isArray(joins) ? joins : []).slice(0, n - 1);
  const missing = list.findIndex((j) => !j);
  const applied = missing < 0 ? list : list.slice(0, missing);
  return applied.length && applied.every((j) => JOINS[j]) ? applied : null;
}

/** The combinations the joins return, as masks in rising order. `joinOn[j]` is the letters of the earlier tables the
 *  ON of join j needs a row of (`o.k = se.k` needs se), so a combination without them cannot gain the table:
 *  `s LEFT JOIN se ON se.k = s.k LEFT JOIN o ON o.k = se.k` never returns s and o without se. Unset, any row of the
 *  tables before can match. */
function joinCombos(applied, joinOn) {
  let combos = [1];
  applied.forEach((type, j) => {
    const bit = 1 << (j + 1);
    const { base, drop } = JOINS[type];
    const needs = maskOf(Array.isArray(joinOn) ? joinOn[j] : '') & (bit - 1);
    const next = new Set();
    for (const p of combos) {
      if (base === 'left' || base === 'full') next.add(p);
      if ((p & needs) === needs) next.add(p | bit);
      if (base === 'right' || base === 'full') next.add(bit);
    }
    combos = [...next].filter((q) => !(drop && drop(q, bit))).sort((a, b) => a - b);
  });
  return combos;
}

/** A WHERE condition as stored (`where` on a df.Venn, one per condition joined by AND), its tables by letter:
 *    { needs: 'C' }        true only in rows with a row of C (any comparison on C's columns: NULL never meets it)
 *    { without: 'B' }      true only in rows with no row of B (`b.Key IS NULL` on a key)
 *    { anyOf: [{...}] }    true where one of its alternatives is (conditions joined by OR); each takes needs + without
 *    { filters: 'A' }      reads A in a way a row with or without A can meet (`ISNULL(a.x, '') = ''`)
 *    { }                   a condition the Venn cannot read; `text` (the SQL) is kept for the panel either way.
 *  Read as { alts: [{ needs, without }] }, { filters }, or { unread }, with `reads` the mask of its tables. */
function readCondition(c) {
  if (!c || typeof c !== 'object') return { unread: true, reads: 0 };
  const alt = (a) => ({ needs: maskOf(a?.needs), without: maskOf(a?.without) });
  const readsOf = (alts) => alts.reduce((m, a) => m | a.needs | a.without, 0);
  if (Array.isArray(c.anyOf) && c.anyOf.length) { const alts = c.anyOf.map(alt); return { alts, reads: readsOf(alts) }; }
  if (c.needs || c.without) { const alts = [alt(c)]; return { alts, reads: readsOf(alts) }; }
  if (c.filters) { const f = maskOf(c.filters); return { filters: f, reads: f }; }
  return { unread: true, reads: 0 };
}

/** What a join Venn draws: every region the joins return, `returned` or `removed` (by the WHERE: hatched), the tables
 *  whose rows the WHERE filters without removing an area (`filtered`, letters: a dashed outline), and one effect per
 *  WHERE condition for the panel - { kind: 'removes', gone: [keys] } | 'filters' | 'none' | 'unread' | 'waits' (it
 *  reads a table not joined yet, so it waits for that step). The rules are SQL Studio's (vennAnalyse), less what it
 *  reads from a schema: a row of a combination meets a condition only where one alternative's tables are all in it
 *  and none of its `without` tables are. */
export function joinStates({ joins, joinOn, where } = {}, n = 2) {
  const conds = (Array.isArray(where) ? where : []).map(readCondition);
  const applied = appliedJoins(joins, n);
  if (!applied) return { regions: {}, filtered: [], effects: conds.map(() => ({ kind: 'waits' })) };
  const combos = joinCombos(applied, joinOn);
  const present = (1 << (applied.length + 1)) - 1;
  const can = (a, q) => (q & a.needs) === a.needs && !(q & a.without);
  const applies = (c) => !!c.alts && !(c.reads & ~present);
  const kept = combos.filter((q) => conds.every((c) => !applies(c) || c.alts.some((a) => can(a, q))));
  // A set not joined yet (a later join "Not joined": step 1 of a longer join) decides nothing: a region shows the state
  // of its letters among the joined tables, so step 1 fills the overlap of A and B inside the third set too.
  const regions = {};
  for (const key of regionKeys(n)) {
    const q = maskOf(key) & present;
    if (q && combos.includes(q)) regions[key] = kept.includes(q) ? 'returned' : 'removed';
  }
  let filtered = 0;
  const effects = conds.map((c) => {
    if (c.reads & ~present) return { kind: 'waits', tables: keyOf(c.reads & ~present) };
    if (c.unread) return { kind: 'unread' };
    if (!c.alts) {
      // A read that rows with and without the table both meet filters that table's rows only where every row has it;
      // elsewhere it may drop a whole combination, which the Venn cannot tell.
      if (!kept.length || !kept.every((q) => (q & c.filters) === c.filters)) return { kind: 'unread' };
      filtered |= c.filters;
      return { kind: 'filters', tables: keyOf(c.filters) };
    }
    const gone = combos.filter((q) => !c.alts.some((a) => can(a, q)));
    if (gone.length) return { kind: 'removes', gone: gone.map(keyOf) };
    // Removing no area, a condition that needs a row of a table every row has filters that table's rows.
    const needs = c.alts.length === 1 ? c.alts[0].needs : 0;
    if (needs && kept.length) { filtered |= needs; return { kind: 'filters', tables: keyOf(needs) }; }
    return { kind: 'none' };
  });
  return { regions, filtered: [...keyOf(filtered)], effects };
}

/** The regions a `joins` list fills: { key: 'on' } for every region the join returns (the joins alone, no WHERE). */
export function joinRegions(joins, n) {
  const out = {};
  for (const [key, state] of Object.entries(joinStates({ joins }, n).regions)) if (state === 'returned') out[key] = 'on';
  return out;
}

/** The mode a Venn shows: its `vennMode`, or, when that is missing (an authored file), 'join' if it has joins. */
export function vennModeOf({ mode, joins }) {
  if (mode === 'join' || mode === 'overlaps') return mode;
  return Array.isArray(joins) && joins.some(Boolean) ? 'join' : 'overlaps';
}

/** The outline a mode draws (owner review, 2026-11-08: one choice fewer): a join's circles, as in a SQL cheat sheet;
 *  overlaps' ellipses, which fit longer names and can leave the centre open. */
export const vennShapeFor = (mode) => (mode === 'join' ? 'circles' : 'ellipses');

const isHex = (v) => /^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(String(v || ''));
/** What a region shows: 'on' (the highlight colour), a hex, 'removed' (a join's row the WHERE removes: hatched), or
 *  'none'. A join decides every region; overlaps fill only the regions highlighted by hand, a set's own area included. */
export function regionFill(key, { regions, joins, joinOn, where, n, mode }) {
  if (vennModeOf({ mode, joins }) === 'join') {
    const state = joinStates({ joins, joinOn, where }, n).regions[key];
    return state === 'returned' ? 'on' : state === 'removed' ? 'removed' : 'none';
  }
  const own = regions?.[key]?.fill;
  return own === 'on' || isHex(own) ? own : 'none';
}

// Set outlines in a unit space, fitted uniformly into the shape's box. `ellipses` with three sets is the petal
// layout: each ellipse lies along one side of a triangle and crosses the other two near the corners. Two shapes:
// - a SHARED centre (the default): 1 long, 0.74 wide, centres pulled in to 0.8 of the side midpoints. Measured at
//   360 x 300 as the room at each area's roomiest point (owner, 2026-11-08: a value in the centre - "Diagramforce"
//   where Diagrams, Salesforce and Free meet - spilled over the outlines): set areas 38 px, pairs 50, centre 45. The
//   first shape (1.15 x 0.56 at the midpoints) left the centre 8 px; 0.8 wide gave 50 but read as circles.
// - an OPEN centre (`sharedCentre: false`, the owner's petal picture), fitted to the owner's Lucidchart reference
//   (2026-11-29): side ellipses 1.1 x 0.45 tilted 50 degrees, the bottom one 1.15 x 0.40 so its ends meet their tips.
//   They sit just far enough apart that nothing lies in all three: the bottom one is 0.045 below the position where
//   an all-three area would open (found by search on a fine grid; venn-model.test.js checks it). Until 1.27.3 this was
//   three 1.15 x 0.42 ellipses at 60 degrees, 0.08 apart, which opened a white triangle about 0.22 of the long
//   radius wide in the middle and left the top overlap a thin sliver: 10.5% of the figure, 17% now.
// Circles get no open-centre option: three equal circles share no centre only when their centres are over sqrt(3)
// radii apart, which leaves each pair an overlap at most 0.27 of a radius wide, too thin for a label.
const SQRT3 = Math.sqrt(3);
const UNIT = Object.assign(Object.create(null), {
  circles2:  [{ cx: -0.62, cy: 0, rx: 1, ry: 1, rot: 0 }, { cx: 0.62, cy: 0, rx: 1, ry: 1, rot: 0 }],
  ellipses2: [{ cx: -0.55, cy: 0, rx: 1.25, ry: 0.8, rot: 0 }, { cx: 0.55, cy: 0, rx: 1.25, ry: 0.8, rot: 0 }],
  circles3:  [{ cx: -0.6, cy: -0.35, rx: 1, ry: 1, rot: 0 }, { cx: 0.6, cy: -0.35, rx: 1, ry: 1, rot: 0 },
              { cx: 0, cy: 0.6, rx: 1, ry: 1, rot: 0 }],
  ellipses3: [{ cx: -SQRT3 / 4 * 0.8, cy: -0.25 * 0.8, rx: 1, ry: 0.74, rot: -60 }, { cx: SQRT3 / 4 * 0.8, cy: -0.25 * 0.8, rx: 1, ry: 0.74, rot: 60 },
              { cx: 0, cy: 0.5 * 0.8, rx: 1, ry: 0.74, rot: 0 }],
  ellipses3open: [{ cx: -0.395, cy: -0.222, rx: 1.1, ry: 0.45, rot: -50 }, { cx: 0.395, cy: -0.222, rx: 1.1, ry: 0.45, rot: 50 },
              { cx: 0, cy: 0.45, rx: 1.15, ry: 0.4, rot: 0 }],
  // Four sets: the classic four ellipses, SQL Studio's (VENN_SHAPES[4], in its 280 x 200 px, over 90), the only shape
  // here that gives all 15 combinations an area of their own; each set's own area is a crescent at one end. A and D
  // lie across the bottom, B and C cross at the top. Circles cannot: four equal circles leave two combinations out.
  ellipses4: [{ cx: 110, cy: 110, rot: 45 }, { cx: 140, cy: 80, rot: 45 }, { cx: 140, cy: 80, rot: -45 }, { cx: 170, cy: 110, rot: -45 }]
    .map((e) => ({ cx: (e.cx - 140) / 90, cy: (e.cy - 95) / 90, rx: 1, ry: 58 / 90, rot: e.rot })),
});

/** Whether a layout has no region shared by all three sets: three ellipses with `sharedCentre: false`. */
export const hasOpenCentre = (shape, n, sharedCentre) => n === 3 && shape === 'ellipses' && sharedCentre === false;
/** The regions a layout can draw: every region, less the all-three one when the centre is open. */
export function layoutRegionKeys(shape, n, sharedCentre) {
  return regionKeys(n).filter((k) => !(k === 'ABC' && hasOpenCentre(shape, n, sharedCentre)));
}
const MARGIN = 4;   // room for the outline stroke inside the box

/** The set outlines for a w x h box: [{ cx, cy, rx, ry, rot }] in local px, rot in degrees. */
export function vennGeometry(shape, n, w, h, { sharedCentre = true } = {}) {
  const unit = n >= 4 ? UNIT.ellipses4 : hasOpenCentre(shape, n, sharedCentre) ? UNIT.ellipses3open
    : UNIT[`${shape === 'ellipses' ? 'ellipses' : 'circles'}${n === 3 ? 3 : 2}`];
  // A rotated ellipse's half extents along x and y.
  const half = (e) => {
    const t = (e.rot * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
    return [Math.hypot(e.rx * c, e.ry * s), Math.hypot(e.rx * s, e.ry * c)];
  };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const e of unit) {
    const [hx, hy] = half(e);
    x0 = Math.min(x0, e.cx - hx); x1 = Math.max(x1, e.cx + hx);
    y0 = Math.min(y0, e.cy - hy); y1 = Math.max(y1, e.cy + hy);
  }
  const k = Math.max(0, Math.min((w - 2 * MARGIN) / (x1 - x0), (h - 2 * MARGIN) / (y1 - y0)));
  const ox = w / 2 - ((x0 + x1) / 2) * k, oy = h / 2 - ((y0 + y1) / 2) * k;
  return unit.map((e) => ({ cx: ox + e.cx * k, cy: oy + e.cy * k, rx: e.rx * k, ry: e.ry * k, rot: e.rot }));
}

const inside = (e, x, y) => {
  const t = (-e.rot * Math.PI) / 180, dx = x - e.cx, dy = y - e.cy;
  const u = dx * Math.cos(t) - dy * Math.sin(t), v = dx * Math.sin(t) + dy * Math.cos(t);
  return (u / e.rx) ** 2 + (v / e.ry) ** 2 <= 1;
};

/** The region key at a local point, or null outside every set. */
export function regionAt(x, y, geom) {
  const key = geom.map((e, i) => (e.rx > 0 && inside(e, x, y) ? SET_LETTERS[i] : '')).join('');
  return key || null;
}

// The legend of a join's marks (SQL Studio's): drawn under the sets when the WHERE marks something - only then, so a
// join cheat sheet keeps its plain look - and naming only the marks used. Its words are SQL Studio's.
export const VENN_MARKS = Object.freeze(Object.assign(Object.create(null), {
  returned: 'returned rows', removed: 'removed by the WHERE', filtered: 'filtered by the WHERE',
}));
const LEGEND_SWATCH = 18, LEGEND_GAP = 6, LEGEND_SEP = 16;
const LEGEND_CHAR = 0.56;   // a character's width as a share of the font size: system-ui, a little over (SQL Studio)

/** The legend for a join's states in a w px wide box: { items, rows: [[{ id, x, width }]], size, line, height }, x
 *  from the row's left edge and each row centred by the view; height 0 when there is none. */
export function vennLegend(states, w, fontSize = 14) {
  const used = Object.values(states?.regions || {});
  const items = [];
  if (used.includes('removed') || states?.filtered?.length) {
    if (used.includes('returned')) items.push('returned');
    if (used.includes('removed')) items.push('removed');
    if (states.filtered.length) items.push('filtered');
  }
  const size = Math.max(10, Math.round(fontSize * 0.8));
  const line = Math.round(size * 1.6);
  if (!items.length) return { items, rows: [], size, line, height: 0 };
  const room = Math.max(40, w - 2 * MARGIN);
  const rows = [[]];
  let x = 0;
  for (const id of items) {
    const width = LEGEND_SWATCH + LEGEND_GAP + VENN_MARKS[id].length * size * LEGEND_CHAR;
    if (rows[rows.length - 1].length && x + LEGEND_SEP + width > room) { rows.push([]); x = 0; }
    const row = rows[rows.length - 1];
    if (row.length) x += LEGEND_SEP;
    row.push({ id, x, width });
    x += width;
  }
  return { items, rows, size, line, height: rows.length * line + 6 };
}

// The caption (1.29.1): text under the sets and the legend - a SQL route writes its FROM, joins and WHERE there
// (sql-join.js joinCaption), so the picture says which query it draws. Monospace, so its width is known without
// measuring: a line longer than the box wraps at its last space that fits, the rest indented two spaces, and a word
// longer than a line is cut. The author's own line breaks stay, and a tab moves to the next 4-column stop (1.30.0), so
// SQL aligned with tabs keeps its columns: SVG would collapse a tab to one space.
// A monospace character's width as a share of the font size: SF Mono (ui-monospace on a Mac) measured 0.618 in the app
// (6.8 px at 11 px, 2026-12-04), Menlo 0.602, Consolas 0.55; a little over the widest, so a line never overflows.
const CAPTION_CHAR = 0.64, CAPTION_PAD = 6;
export const CAPTION_FONT = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
const expandTabs = (l) => { let out = ''; for (const ch of l) out += ch === '\t' ? ' '.repeat(4 - (out.length % 4)) : ch; return out; };
/** The caption in a w px wide box: { lines, size, line, height }; height 0 when there is none. */
export function vennCaption(text, w, fontSize = 14) {
  const size = Math.max(10, Math.round(fontSize * 0.8));
  const line = Math.round(size * 1.45);
  const src = (typeof text === 'string' ? text : '').replace(/\r\n?/g, '\n').split('\n').map((l) => expandTabs(l).replace(/\s+$/, ''));
  while (src.length && !src[src.length - 1].trim()) src.pop();
  if (!src.some((l) => l.trim())) return { lines: [], size, line, height: 0 };
  const max = Math.max(8, Math.floor((w - 2 * CAPTION_PAD) / (size * CAPTION_CHAR)));
  const lines = [];
  for (const raw of src) {
    let rest = raw, indent = '';
    do {
      const room = max - indent.length;
      if (rest.length <= room) { lines.push(indent + rest); break; }
      const cut = rest.lastIndexOf(' ', room);
      const at = cut > room / 3 ? cut : room;
      lines.push(indent + rest.slice(0, at).replace(/\s+$/, ''));
      rest = rest.slice(at).replace(/^\s+/, '');
      indent = '  ';
    } while (rest.length);
  }
  return { lines, size, line, height: lines.length * line + 2 * CAPTION_PAD };
}

// A caption is SQL by design, so its keywords print bold (1.30.0; a report from another session, 2026-12-07: a SQL JOIN
// cheat sheet bolds INNER JOIN, LEFT JOIN and WHERE, and a rebuild could not). Automatic, not markdown: SQL's own `*`
// (SELECT *, multiplication) would read as emphasis. A keyword is a whole word in any case, outside a quoted string or
// identifier ('…', "…", […]) and a `--` comment, and not part of a qualified name (`s.From`, `@on`). The fonts keep
// one advance width across weights, so bold breaks no alignment.
const CAPTION_KEYWORDS = new Set(['SELECT', 'DISTINCT', 'TOP', 'FROM', 'JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'OUTER',
  'CROSS', 'APPLY', 'ON', 'USING', 'WHERE', 'AND', 'OR', 'NOT', 'IS', 'NULL', 'IN', 'EXISTS', 'BETWEEN', 'LIKE', 'AS',
  'GROUP', 'BY', 'HAVING', 'ORDER', 'UNION', 'INTERSECT', 'EXCEPT', 'MINUS', 'ALL']);
/** One caption line as runs `[{ text, bold }]`, adjacent runs of the same weight merged; '' gives []. */
export function captionRuns(line) {
  const runs = [];
  const push = (text, bold) => {
    if (!text) return;
    const last = runs[runs.length - 1];
    if (last && last.bold === bold) last.text += text; else runs.push({ text, bold });
  };
  const s = String(line ?? '');
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '-' && s[i + 1] === '-') { push(s.slice(i), false); break; }
    const close = ch === "'" ? "'" : ch === '"' ? '"' : ch === '[' ? ']' : null;
    if (close) {
      const end = s.indexOf(close, i + 1);
      const to = end < 0 ? s.length : end + 1;
      push(s.slice(i, to), false); i = to; continue;
    }
    const m = /^[A-Za-z_][\w$#@]*/.exec(s.slice(i));
    if (m) {
      const prev = s[i - 1], next = s[i + m[0].length];
      const qualified = (prev && /[.@#$]/.test(prev)) || next === '.';
      push(m[0], !qualified && CAPTION_KEYWORDS.has(m[0].toUpperCase()));
      i += m[0].length; continue;
    }
    // Anything else (digits run with a following word, spaces, operators) is plain, one character at a time; a digit
    // run is taken whole so `1on` never reads as a keyword.
    const d = /^[\w$#@]+/.exec(s.slice(i));
    const take = d ? d[0] : ch;
    push(take, false); i += take.length;
  }
  return runs;
}

// Four sets name their sets OUTSIDE the ellipses (1.29.0): each set's own area is a thin crescent, and names fitted
// inside shrank to the 60% floor ("_Subscribers" at about 8 px in a 440 px Venn). A sits left of its leftmost point, D
// right of its rightmost, B and C above their tops, B's name ending there and C's starting there so the two part. The
// sets shrink to leave the names room. Widths are estimated, as SQL Studio does (the model has no text to measure).
const NAME_CHAR = 0.6, NAME_GAP = 6;
/** Labels shrink to fit, never below 60% of the font size: past that, text overflows rather than turning unreadable. */
export const MIN_LABEL_SCALE = 0.6;
const nameLines = (label) => String(label || '').split('\n').map((l) => l.replace(/\*\*/g, '').trim());
const nameWidth = (label, size) => Math.max(0, ...nameLines(label).map((l) => l.length)) * size * NAME_CHAR;
/** An ellipse's extreme point: 'left', 'right' or 'top', sampled round its outline. */
function extremePoint(e, side) {
  const t0 = (e.rot * Math.PI) / 180, c = Math.cos(t0), s = Math.sin(t0);
  let best = null;
  for (let k = 0; k < 360; k++) {
    const t = (k * Math.PI) / 180, u = e.rx * Math.cos(t), v = e.ry * Math.sin(t);
    const p = { x: e.cx + u * c - v * s, y: e.cy + u * s + v * c };
    if (!best || (side === 'left' ? p.x < best.x : side === 'right' ? p.x > best.x : p.y < best.y)) best = p;
  }
  return best;
}

/** Everything a Venn's drawing and its hit test share: the outline shape, the join's states (null showing overlaps),
 *  the legend, the caption (under the legend), the sets' geometry in the box above them ({ w, h: the box's height }), and for four sets where
 *  each set's name goes outside its ellipse (`names`: [{ x, y, anchor }], else null). */
export function vennLayout({ mode, n, w, h, sharedCentre = true, joins, joinOn, where, fontSize = 14, labels = [], caption = '' }) {
  const shape = vennShapeFor(mode);
  const states = mode === 'join' ? joinStates({ joins, joinOn, where }, n) : null;
  const legend = states ? vennLegend(states, w, fontSize) : { items: [], rows: [], height: 0 };
  // The caption is a join's (1.29.2, owner: "for Join results only"): a Venn showing overlaps draws none.
  const cap = vennCaption(mode === 'join' ? caption : '', w, fontSize);
  const box = { w, h: Math.max(24, h - legend.height - cap.height) };
  if (n < 4) return { shape, states, legend, caption: cap, box, geom: vennGeometry(shape, n, box.w, box.h, { sharedCentre }), names: null };
  const line = fontSize * 1.2;
  const lines = (i) => Math.max(1, nameLines(labels[i]).length);
  // The names shrink before the sets do, as ONE group and never below the labels' floor: the side names take at most
  // half the width, and a top name stays inside the Venn. Long table names ("ssot__PersonalizationDecision__dlm") used
  // to take the room first and leave the four ellipses a 40 px blot under them (2026-12-04). A name's lines stay the
  // author's own: it is never re-broken (owner, 2026-11-08: shrink-only).
  const sideW = (i, s) => (labels[i] ? nameWidth(labels[i], fontSize * s) + NAME_GAP : 0);
  const place = (s) => {
    const left = sideW(0, s), right = sideW(3, s);
    const top = labels[1] || labels[2] ? Math.max(lines(1), lines(2)) * line * s + NAME_GAP : 0;
    const inner = vennGeometry(shape, n, Math.max(40, box.w - left - right), Math.max(40, box.h - top));
    return inner.map((e) => ({ ...e, cx: e.cx + left, cy: e.cy + top }));
  };
  let scale = Math.max(MIN_LABEL_SCALE, Math.min(1, (box.w / 2) / Math.max(1, sideW(0, 1) + sideW(3, 1))));
  let geom = place(scale);
  // A top name runs from its set's top point to the Venn's edge: B's leftwards, C's rightwards.
  const roomB = extremePoint(geom[1], 'top').x, roomC = box.w - extremePoint(geom[2], 'top').x;
  const fitTop = Math.min(1, labels[1] ? roomB / Math.max(1, nameWidth(labels[1], fontSize)) : 1,
    labels[2] ? roomC / Math.max(1, nameWidth(labels[2], fontSize)) : 1);
  if (fitTop < scale) { scale = Math.max(MIN_LABEL_SCALE, fitTop); geom = place(scale); }
  const a = extremePoint(geom[0], 'left'), d = extremePoint(geom[3], 'right');
  const b = extremePoint(geom[1], 'top'), c = extremePoint(geom[2], 'top');
  // A top name's block sits above the top point; `y` is the block's centre, as an inside label's is.
  const above = (p, i) => p.y - NAME_GAP - (lines(i) * line * scale) / 2;
  const size = +(fontSize * scale).toFixed(2);
  const names = [
    { x: a.x - NAME_GAP, y: a.y, anchor: 'end', size },
    { x: b.x, y: above(b, 1), anchor: 'end', size },
    { x: c.x, y: above(c, 2), anchor: 'start', size },
    { x: d.x + NAME_GAP, y: d.y, anchor: 'start', size },
  ];
  return { shape, states, legend, caption: cap, box, geom, names };
}

/** A label point per region: the grid cell farthest from the region's edge (a chamfer distance transform over a grid
 *  of about 48 cells on the long side), so a label sits in the roomiest part of an irregular region. Returns
 *  { key: { x, y, room } }, `room` being that distance in px; a region too small to sample is left out. */
export function regionAnchors(geom, w, h) {
  const step = Math.max(w, h) / 48;
  const cols = Math.max(1, Math.round(w / step)), rows = Math.max(1, Math.round(h / step));
  const key = [], dist = new Float64Array(cols * rows);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    key[r * cols + c] = regionAt((c + 0.5) * (w / cols), (r + 0.5) * (h / rows), geom);
  }
  // Distance (in cells) to the nearest cell of another region or the box edge: two chamfer passes, 1 / 1.4.
  const BIG = 1e9;
  for (let i = 0; i < key.length; i++) dist[i] = key[i] ? BIG : 0;
  const relax = (r, c, dr, dc, cost) => {
    const rr = r + dr, cc = c + dc, i = r * cols + c;
    const d = rr < 0 || rr >= rows || cc < 0 || cc >= cols ? cost : (key[rr * cols + cc] === key[i] ? dist[rr * cols + cc] + cost : cost);
    if (d < dist[i]) dist[i] = d;
  };
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) if (key[r * cols + c]) {
    relax(r, c, 0, -1, 1); relax(r, c, -1, 0, 1); relax(r, c, -1, -1, 1.4); relax(r, c, -1, 1, 1.4);
  }
  for (let r = rows - 1; r >= 0; r--) for (let c = cols - 1; c >= 0; c--) if (key[r * cols + c]) {
    relax(r, c, 0, 1, 1); relax(r, c, 1, 0, 1); relax(r, c, 1, 1, 1.4); relax(r, c, 1, -1, 1.4);
  }
  const best = {};
  for (let i = 0; i < key.length; i++) {
    const k = key[i];
    if (k && (!best[k] || dist[i] > best[k].d)) best[k] = { d: dist[i], i };
  }
  // A symmetric region has its farthest cells in tied pairs either side of its axis, and taking the first left the
  // label half a cell off-centre ("webinar" under three circles; owner, 2026-11-08). Average the tied cells, unless
  // they are apart and their mean falls outside the region (a crescent's two horns), then keep the first.
  const cellX = (i) => ((i % cols) + 0.5) * (w / cols), cellY = (i) => (Math.floor(i / cols) + 0.5) * (h / rows);
  const out = {};
  for (const [k, { d, i }] of Object.entries(best)) {
    let sx = 0, sy = 0, count = 0;
    for (let j = 0; j < key.length; j++) if (key[j] === k && Math.abs(dist[j] - d) < 1e-9) { sx += cellX(j); sy += cellY(j); count++; }
    const mean = { x: sx / count, y: sy / count };
    const at = regionAt(mean.x, mean.y, geom) === k ? mean : { x: cellX(i), y: cellY(i) };
    out[k] = { ...at, room: d * step };
  }
  return out;
}

/** A set's name for people, on one line: its label without `**` or line breaks, or "Set 2" when it has none. */
export function setDisplayName(sets, i) {
  return String(sets[i]?.label || '').replace(/\*\*/g, '').replace(/\s*\n\s*/g, ' ').trim() || `Set ${i + 1}`;
}

/** A region's name for people: "sub only", "sub + de", "Set 1 + Set 2 + Set 3". */
export function regionName(key, sets) {
  const names = [...key].map((l) => setDisplayName(sets, SET_LETTERS.indexOf(l)));
  return names.length === 1 ? `${names[0]} only` : names.join(' + ');
}

/** The stencil default and the fallback for a missing prop. Colours from the both-themes palette
 *  (persistence/diagram-palette.js): blue, orange, purple, green. */
export const VENN_DEFAULT_SETS = [
  { label: 'A', color: '#1D73C9' }, { label: 'B', color: '#BE5C2A' }, { label: 'C', color: '#B652A7' },
  { label: 'D', color: '#008B46' },
];
export const VENN_HIGHLIGHT = '#DA4E55';
