// df.Venn property renderer (1.27.0), as redesigned in owner review (2026-11-08: the first panel mixed a join's
// regions with hand-set ones, and its dependencies were hard to follow). A "Shows" switch picks one of two jobs and
// the panel shows only that job's controls:
//   Join result  Venn (Result color), Tables (colour dot + name), Query written as SQL reads (FROM sub / [INNER
//                JOIN] de / ...). Circles; the join decides every region, so there is no region list.
//   Overlaps     Venn (Highlight color), Sets (colour dot + name + a highlight box), Overlaps (each overlap's text + a
//                highlight box). Ellipses; three sets can leave the centre open.
// A set's own area shows its name in both. Every edit writes a NEW array or object, so the change event fires and
// undo records it (history CONTENT_PROPS). Reads the panel DOM via prctx; never imports the facade.
import { prctx } from './context.js?v=1.30.1';
import * as history from '../history.js?v=1.30.1';
import { buildModal, showToast } from '../feedback.js?v=1.30.1';
import { readJoinQuery, readSetQuery, setLabel } from '../sql-join.js?v=1.30.1';
import { finishStandardProps } from './render-core.js?v=1.30.1';
import { addActionBtn, addColor, addNumber, addSegmented, addText, addTextarea, section, wireColorSwatchDrag } from './widgets.js?v=1.30.1';
import { makeFieldCheckToggle } from './field-editor.js?v=1.30.1';
import { JOINS, SET_LETTERS, MAX_SETS, regionKeys, layoutRegionKeys, regionName, setDisplayName, vennModeOf, vennShapeFor, vennLayout, joinStates, regionAt, VENN_DEFAULT_SETS, VENN_HIGHLIGHT } from '../venn-model.js?v=1.30.1';
import { vennSets, vennTint } from '../shapes/venn.js?v=1.30.1';

// The join pickers. The first table pair always has a join; a later one can wait ("Not joined"), which draws step
// one of a three-table join (the result of the first join, whatever the third table holds).
const JOIN_OPTS = Object.entries(JOINS).map(([value, j]) => ({ value, label: j.label }));
const LATER_JOIN_OPTS = [...JOIN_OPTS, { value: '', label: 'Not joined' }];

// Set by a double-click on an area of the canvas (properties.js): the next render focuses that area's words - a
// set's own area its name, an overlap its text.
let focusRegion = null;
export function requestRegionFocus(key) { focusRegion = key; }

/** The layout a df.Venn draws (venn-model.js vennLayout), from the cell. */
function layoutOf(cell) {
  const { width: w, height: h } = cell.size();
  return vennLayout({ mode: vennModeOf({ mode: cell.get('vennMode'), joins: cell.get('joins') }), n: vennSets(cell).length, w, h,
    sharedCentre: cell.get('sharedCentre') !== false, fontSize: Number(cell.get('fontSize')) || 14,
    joins: cell.get('joins'), joinOn: cell.get('joinOn'), where: cell.get('where'), labels: vennSets(cell).map((x) => x.label),
    caption: cell.get('caption') });
}

/** The region of a df.Venn under a point in the cell's own coordinates (from its top-left), or null - the legend under
 *  a join's sets is none. */
export function vennRegionAt(cell, x, y) {
  const { box, geom } = layoutOf(cell);
  return y > box.h ? null : regionAt(x, y, geom);
}

/** Toggle an area's highlight on a Venn showing overlaps (a click on the canvas, properties.js). A join decides its
 *  own regions, so it toggles nothing. Returns whether anything changed. */
export function toggleVennHighlight(cell, key) {
  if (vennModeOf({ mode: cell.get('vennMode'), joins: cell.get('joins') }) === 'join') return false;
  const regions = cell.get('regions') || {};
  const own = { ...(regions[key] || {}) };
  if (own.fill === 'on') delete own.fill; else own.fill = 'on';
  const next = { ...regions, [key]: own };
  if (!Object.keys(own).length) delete next[key];
  cell.set('regions', next);
  return true;
}

// A set's colour as a round swatch that opens the system colour picker; a drag is one undo step, as in addColor.
function colorDot(color, onChange, title) {
  const dot = document.createElement('input');
  dot.type = 'color';
  dot.className = 'df-venn-dot';
  dot.value = color;
  dot.title = title;
  dot.setAttribute('aria-label', title);
  wireColorSwatchDrag(dot, onChange);
  return dot;
}
const staticDot = (color) => {
  const d = document.createElement('span');
  d.className = 'df-venn-dot df-venn-dot--static';
  d.style.background = color;
  return d;
};
const row = (parent, cls = '') => {
  const r = document.createElement('div');
  r.className = 'df-venn-row' + (cls ? ' ' + cls : '');
  parent.appendChild(r);
  return r;
};

export function renderVennProps(cell) {
  const sets = vennSets(cell);
  const n = sets.length;
  const mode = vennModeOf({ mode: cell.get('vennMode'), joins: cell.get('joins') });
  const isJoin = mode === 'join';
  const regions = () => cell.get('regions') || {};
  const setRegion = (key, patch) => {
    const next = { ...regions(), [key]: { ...(regions()[key] || {}), ...patch } };
    for (const k of Object.keys(next[key])) if (next[key][k] === '' || next[key][k] == null || next[key][k] === false) delete next[key][k];
    if (!Object.keys(next[key]).length) delete next[key];
    cell.set('regions', next);
  };
  // A join needs a join type for every pair but the ones left "Not joined"; entering join mode, or adding a third
  // table there, starts the missing pairs at INNER JOIN so the picture is never empty.
  const completeJoins = (count) => {
    const j = (cell.get('joins') || []).slice(0, count - 1);
    if (!j[0]) j[0] = 'inner';
    return j;
  };
  const focusKey = focusRegion;
  focusRegion = null;
  let focusEl = null;

  const vennSec = section(prctx.bodyEl, 'Venn');
  addSegmented(vennSec, 'Shows', mode, [{ value: 'join', label: 'Join result' }, { value: 'overlaps', label: 'Overlaps' }], (v) => {
    if (v === mode) return;
    cell.set(v === 'join' ? { vennMode: v, joins: completeJoins(n) } : { vennMode: v });
    prctx.refresh?.();
  });
  const counts = Array.from({ length: MAX_SETS - 1 }, (_, i) => ({ value: i + 2, label: String(i + 2) }));
  addSegmented(vennSec, isJoin ? 'Tables' : 'Sets', n, counts, (v) => {
    if (v === n) return;
    const next = Array.from({ length: v }, (_, i) => ({ ...(sets[i] || VENN_DEFAULT_SETS[i]) }));
    // Overlaps that do not exist with the new count go; so do the joins (and their ONs) of tables that went. A WHERE
    // condition on a table that went stays, listed as waiting for it.
    const keep = new Set(regionKeys(v));
    const kept = Object.fromEntries(Object.entries(regions()).filter(([k]) => keep.has(k)));
    const joins = (cell.get('joins') || []).slice(0, v - 1);
    // A join adding tables starts each new pair at INNER JOIN, so the picture is never empty.
    if (isJoin && joins[0]) while (joins.length < v - 1 && joins.every(Boolean)) joins.push('inner');
    const patch = { sets: next, regions: kept, joins };
    if (Array.isArray(cell.get('joinOn'))) patch.joinOn = cell.get('joinOn').slice(0, v - 1);
    cell.set(patch);
    prctx.refresh?.();
  });
  // No outline choice (owner review): a join draws circles, overlaps draw ellipses. Three ellipses can leave the
  // middle open - each pair overlaps, nothing lies in all three - so overlaps of three sets get that switch.
  const shape = vennShapeFor(mode);
  // A two-option slider like Shows and Sets above it (owner review: a lone on/off switch read as a different kind).
  if (n === 3 && !isJoin) {
    addSegmented(vennSec, 'Area shared by all three', cell.get('sharedCentre') !== false ? 'show' : 'hide',
      [{ value: 'show', label: 'Show' }, { value: 'hide', label: 'Hide' }], (v) => {
        cell.set('sharedCentre', v === 'show');
        prctx.refresh?.();   // the all-three overlap comes and goes
      });
  }
  // Fill from SQL (1.29.0): paste a query, get its tables, joins and WHERE (js/sql-join.js), in place - a Venn already
  // on a diagram keeps its place, size and colours (Load's SQL route opens a new tab). In both modes from 1.30.0 (owner,
  // 2026-12-07; join only from 2026-12-01): a UNION, INTERSECT or EXCEPT fills overlaps, so a Venn it switched to
  // Overlaps lost the button, and a corrected query needed a switch back to Join first. The query picks the mode.
  addActionBtn(vennSec, 'Fill from SQL', () => openSqlFill(cell),
    '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><ellipse cx="8" cy="3.5" rx="5.5" ry="2"/><path d="M2.5 3.5v9c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2v-9M2.5 8c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2"/></svg>');
  if (isJoin) {
    // Joins (1.29.1, named and kept to a join's panel in 1.29.2; owner, 2026-12-04: "caption being renamed to Joins or
    // something like that - of course ... for Join results only"): the `caption` text printed under the sets, monospace.
    // Fill from SQL and Load's SQL routes write the query's FROM, joins and WHERE there (sql-join.js joinCaption); it is
    // text only and configures nothing (owner: Fill from SQL fills it, not the other way). The Venn grows or shrinks by
    // its change, so the sets keep their size; an empty one is unset.
    const joinsInput = addTextarea(vennSec, 'Joins', cell.get('caption') || '', (v) => {
      const before = layoutOf(cell).caption.height;
      if (String(v).trim()) cell.set('caption', v); else cell.unset('caption');
      const grow = layoutOf(cell).caption.height - before;
      if (grow) { const { width, height } = cell.size(); cell.resize(width, Math.max(40, height + grow)); }
    }, { placeholder: 'FROM, joins and WHERE, printed under the Venn - Fill from SQL writes them' });
    joinsInput.classList.add('df-venn-caption-input');
    joinsInput.spellcheck = false;
  }
  // The colour of what the Venn marks sits with the Venn, apart from the Highlight State section below (owner review).
  addColor(vennSec, isJoin ? 'Result color' : 'Highlight color', cell.get('highlightColor') || VENN_HIGHLIGHT,
    (v) => cell.set('highlightColor', v), { defaultValue: VENN_HIGHLIGHT });
  // Tint strength (1.30.0): how strongly each set's colour fills its outline, 5 to 90%, so neighbouring hues stay apart.
  addNumber(vennSec, 'Tint (%)', Math.round(vennTint(cell.get('tintOpacity')) * 100), (v) => cell.set('tintOpacity', Math.min(90, Math.max(5, Number(v) || 28)) / 100), { min: 5, max: 90 });

  // Tables / Sets: one row each, the colour dot then the name. A name can span lines (Enter) and take **bold**. Showing
  // overlaps, a box after the name highlights the set's own area, as the Overlaps boxes do theirs. The hint sits here,
  // where the boxes and the names first appear.
  const namesSec = section(prctx.bodyEl, isJoin ? 'Tables' : 'Sets');
  const hint = document.createElement('div');
  hint.className = 'df-properties__hint df-venn-hint';
  hint.textContent = isJoin ? 'Double-click a table\'s area on the canvas to jump to its name.'
    : 'Tick a box to highlight an area. Double-click an area on the canvas to jump to its words.';
  namesSec.appendChild(hint);
  const nameInputs = [];
  sets.forEach((s, i) => {
    const r = row(namesSec);
    r.dataset.set = SET_LETTERS[i];
    r.appendChild(colorDot(s.color, (v) => cell.set('sets', vennSets(cell).map((x, j) => (j === i ? { ...x, color: v } : x))),
      `${isJoin ? 'Table' : 'Set'} ${i + 1} color`));
    nameInputs[i] = addText(r, '', s.label, (v) => cell.set('sets', vennSets(cell).map((x, j) => (j === i ? { ...x, label: v } : x))), null,
      { placeholder: `${isJoin ? 'Table' : 'Set'} ${i + 1} name` });
    nameInputs[i].setAttribute('aria-label', `${isJoin ? 'Table' : 'Set'} ${i + 1} name`);
    if (focusKey === SET_LETTERS[i]) focusEl = nameInputs[i];
    if (!isJoin) {
      const key = SET_LETTERS[i];
      r.appendChild(makeFieldCheckToggle(regions()[key]?.fill === 'on', `Highlight ${regionName(key, sets)}`, 'df-venn-overlap__mark',
        (on) => setRegion(key, { fill: on ? 'on' : null })));
    }
  });

  if (isJoin) {
    // Query: the join as SQL reads it. The table names are the ones above; edit them there.
    const q = section(prctx.bodyEl, 'Query');
    // One grid for the whole query, so FROM and every join picker share a column as wide as the longest join name
    // (with a floor for a narrow panel), and the table names take the rest (owner: the names had room to spare
    // while "FULL EXCLUDING JOIN" was cut off).
    const grid = document.createElement('div');
    grid.className = 'df-venn-query';
    q.appendChild(grid);
    const tableCell = (i) => {
      const cellEl = document.createElement('span');
      cellEl.className = 'df-venn-query__name';
      cellEl.appendChild(staticDot(sets[i].color));
      const name = document.createElement('span');
      name.className = 'df-venn-query__table';
      name.textContent = String(sets[i].label || '').trim() ? setDisplayName(sets, i) : `Table ${i + 1}`;
      cellEl.appendChild(name);
      grid.appendChild(cellEl);
    };
    const kw = document.createElement('span');
    kw.className = 'df-venn-query__kw';
    kw.textContent = 'FROM';
    grid.appendChild(kw);
    tableCell(0);
    const joins = cell.get('joins') || [];
    for (let i = 1; i < n; i++) {
      const sel = document.createElement('select');
      sel.className = 'df-properties__select df-venn-query__join';
      sel.setAttribute('aria-label', `Join with ${setDisplayName(sets, i)}`);
      for (const o of (i === 1 ? JOIN_OPTS : LATER_JOIN_OPTS)) {
        const opt = document.createElement('option');
        opt.value = o.value;
        opt.textContent = o.label;
        opt.selected = (joins[i - 1] || (i === 1 ? 'inner' : '')) === o.value;
        sel.appendChild(opt);
      }
      sel.addEventListener('change', () => {
        const next = Array.from({ length: n - 1 }, (_, j) => (j === i - 1 ? sel.value : (cell.get('joins') || [])[j] || ''));
        while (next.length && !next[next.length - 1]) next.pop();   // only the joins picked so far, in order
        cell.set('joins', next);
      });
      grid.appendChild(sel);
      tableCell(i);
    }
    renderWhere(q, cell, sets, n);
  } else {
    // Overlaps: each overlap's text and a box that highlights it. A set's own area is its name, above.
    const o = section(prctx.bodyEl, 'Overlaps');
    for (const key of layoutRegionKeys(shape, n, cell.get('sharedCentre')).filter((k) => k.length > 1)) {
      const r = regions()[key] || {};
      const line = row(o, 'df-venn-overlap');
      line.dataset.region = key;
      const dots = document.createElement('span');
      dots.className = 'df-venn-dots';
      dots.title = regionName(key, sets);
      for (const l of key) dots.appendChild(staticDot(sets[SET_LETTERS.indexOf(l)].color));
      line.appendChild(dots);
      const input = addText(line, '', r.label || '', (v) => setRegion(key, { label: v }), null, { placeholder: 'Text' });
      input.setAttribute('aria-label', `${regionName(key, sets)} text`);
      if (focusKey === key) focusEl = input;
      line.appendChild(makeFieldCheckToggle(r.fill === 'on', `Highlight ${regionName(key, sets)}`, 'df-venn-overlap__mark',
        (on) => setRegion(key, { fill: on ? 'on' : null })));
    }
  }
  if (focusEl) requestAnimationFrame(() => { focusEl.scrollIntoView({ block: 'center' }); focusEl.focus(); });

  finishStandardProps(cell, { sizeMode: 'pair', sizeExtras: (s) => {
    addNumber(s, isJoin ? 'Font size' : 'Set font size', cell.get('fontSize') ?? 14, (v) => cell.set('fontSize', v), { min: 8, max: 72 });
    // Overlaps' texts can be smaller (or larger) than the set names (1.30.0): big properties over smaller names.
    if (!isJoin) addNumber(s, 'Overlap font size', cell.get('overlapFontSize') ?? cell.get('fontSize') ?? 14, (v) => cell.set('overlapFontSize', v), { min: 8, max: 72 });
  } });
}

/** The height the legend and the caption under the sets take, for growing a filled Venn. */
const vennLayoutExtraHeight = (cell) => { const l = layoutOf(cell); return l.legend.height + l.caption.height; };

/** What one WHERE condition does, in words for its row (SQL Studio's lines, shorter): the tables by their names. */
function effectWords(effect, cond, sets) {
  const names = (letters) => [...String(letters || '')].map((l) => setDisplayName(sets, SET_LETTERS.indexOf(l)));
  const list = (xs, word) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} ${word} ${xs[xs.length - 1]}`);
  switch (effect.kind) {
    case 'removes': {
      const single = !cond.anyOf;
      if (single && cond.without && !cond.needs) return `keeps only the rows with no ${list(names(cond.without), 'and no')}`;
      if (single && cond.needs && !cond.without) return `removes the rows with no ${list(names(cond.needs), 'or no')}`;
      const gone = effect.gone.map((k) => regionName(k, sets));
      return gone.length <= 2 ? `removes ${gone.join(' and ')}` : `removes ${gone.length} areas, the hatched ones`;
    }
    case 'filters': return `filters the rows of ${list(names(effect.tables), 'and')} and keeps every area`;
    case 'none': return 'changes no area';
    case 'waits': return effect.tables ? `waits for ${list(names(effect.tables), 'and')} to be joined` : 'waits for the joins';
    default: return 'is not drawn: the Venn cannot tell which rows it keeps';
  }
}

/** The WHERE under a join's query (1.29.0, from Fill from SQL): each condition's SQL, what it does to the picture, and
 *  a button that removes it. Read-only otherwise: the conditions come from a query, and a new query replaces them. */
function renderWhere(section, cell, sets, n) {
  const where = Array.isArray(cell.get('where')) ? cell.get('where') : [];
  if (!where.length) return;
  const { effects } = joinStates({ joins: cell.get('joins'), joinOn: cell.get('joinOn'), where }, n);
  const box = document.createElement('div');
  box.className = 'df-venn-where';
  const kw = document.createElement('span');
  kw.className = 'df-venn-query__kw';
  kw.textContent = 'WHERE';
  box.appendChild(kw);
  const list = document.createElement('ul');
  list.className = 'df-venn-where__list';
  where.forEach((cond, i) => {
    const li = document.createElement('li');
    li.className = 'df-venn-where__cond';
    li.dataset.effect = effects[i]?.kind || 'unread';
    const code = document.createElement('code');
    code.className = 'df-venn-where__sql';
    code.textContent = String(cond?.text || '').trim() || '(a condition with no SQL)';
    const words = document.createElement('span');
    words.className = 'df-venn-where__effect';
    words.textContent = effectWords(effects[i] || { kind: 'unread' }, cond || {}, sets);
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'df-venn-where__remove';
    del.title = 'Remove this condition from the picture';
    del.setAttribute('aria-label', `Remove WHERE ${code.textContent}`);
    del.textContent = '\u00D7';
    del.addEventListener('click', () => {
      const next = (cell.get('where') || []).filter((_, j) => j !== i);
      cell.set('where', next);
      prctx.refresh?.();
    });
    li.append(code, del, words);
    list.appendChild(li);
  });
  box.appendChild(list);
  section.appendChild(box);
}

/** "Fill from SQL" (1.29.0, owner 2026-11-08 / 2026-11-30; SQL Studio parity the same day): paste a query; the Venn
 *  takes the outer query's FROM table and up to three joined tables as its tables, in order, with their join types,
 *  what each ON needs, and the WHERE's conditions (js/sql-join.js), so it shows what the joins return and what the
 *  WHERE removes or filters, and (1.29.1) the query's FROM, joins and WHERE as its caption. Colours, highlights and the
 *  result colour stay; one undo step. A Venn growing to four tables, or gaining a legend or a caption, grows to the
 *  room they need. What it simplified goes to a toast, and a query it
 *  cannot draw says why, in the dialog. */
function openSqlFill(cell) {
  const { body, footer, close } = buildModal({
    title: 'Fill the Venn from SQL', className: 'df-venn-sql', width: '560px',
    bodyHtml: '<p class="df-venn-sql__intro">Paste a query. The Venn shows its FROM table and the tables it joins, up to four, '
      + 'and what its WHERE does: hatched areas are rows it removes (<code>b.Id IS NULL</code> removes the rows with b), '
      + 'a dashed outline a table whose rows it filters. A <code>UNION</code>, <code>INTERSECT</code> or <code>EXCEPT</code> '
      + 'of two to four queries shows as overlaps instead, each query a set and its result highlighted.</p>'
      + '<textarea class="df-venn-sql__input" rows="10" spellcheck="false" aria-label="SQL query" '
      + 'placeholder="SELECT s.SubscriberKey&#10;FROM _Subscribers s&#10;LEFT JOIN _Bounce b ON b.SubscriberKey = s.SubscriberKey&#10;WHERE b.SubscriberKey IS NULL"></textarea>'
      + '<p class="df-venn-sql__error" role="alert" hidden></p>',
    footerHtml: '<button class="df-modal__btn df-venn-sql__cancel">Cancel</button>'
      + '<button class="df-modal__btn df-modal__btn--primary df-venn-sql__ok">Fill the Venn</button>',
  });
  const input = body.querySelector('textarea');
  const error = body.querySelector('.df-venn-sql__error');
  const fill = () => {
    // A set operation (1.30.0) combines whole queries: overlaps, each query a set, the result's areas highlighted.
    const so = readSetQuery(input.value);
    if (so?.error) { error.textContent = so.error; error.hidden = false; input.focus(); return; }
    if (so) {
      const old = vennSets(cell);
      const sets = so.labels.map((label, i) => ({ ...(old[i] || VENN_DEFAULT_SETS[i]), label }));
      const regions = Object.fromEntries(Object.keys(so.regions).map((k) => [k, { fill: 'on' }]));
      history.startBatch();
      try {
        cell.set({ vennMode: 'overlaps', sets, regions, joins: [], joinOn: [], where: [] });
        cell.unset('caption');   // an earlier join's FROM and joins, which would come back with a switch to Join
        const need = { width: sets.length >= 4 ? 480 : 360, height: sets.length >= 4 ? 340 : 260 };
        const { width, height } = cell.size();
        if (width < need.width || height < need.height) cell.resize(Math.max(width, need.width), Math.max(height, need.height));
      } finally { history.endBatch(); }
      close();
      prctx.refresh?.();
      if (so.notes.length) showToast(so.notes.join(' '), 'info');
      return;
    }
    const r = readJoinQuery(input.value);
    if (r.error) { error.textContent = r.error; error.hidden = false; input.focus(); return; }
    const old = vennSets(cell);
    const sets = r.tables.map((t, i) => ({ ...(old[i] || VENN_DEFAULT_SETS[i]), label: setLabel(t.name) }));
    const keep = new Set(regionKeys(sets.length));
    const regions = Object.fromEntries(Object.entries(cell.get('regions') || {}).filter(([k]) => keep.has(k)));
    history.startBatch();
    try {
      // The caption (1.29.1) prints the query's FROM, joins and WHERE under the sets, so the Venn says what it draws.
      cell.set({ vennMode: 'join', sets, joins: r.joins, joinOn: r.joinOn, where: r.where, regions, caption: r.caption });
      // Four tables' crescents, a legend and the caption need room: grow to at least that, never shrink.
      const need = { width: sets.length >= 4 ? 480 : 360, height: (sets.length >= 4 ? 340 : 260) + vennLayoutExtraHeight(cell) };
      const { width, height } = cell.size();
      if (width < need.width || height < need.height) cell.resize(Math.max(width, need.width), Math.max(height, need.height));
    } finally { history.endBatch(); }
    close();
    prctx.refresh?.();
    if (r.notes.length) showToast(r.notes.join(' '), 'info');
  };
  footer.querySelector('.df-venn-sql__ok').addEventListener('click', fill);
  footer.querySelector('.df-venn-sql__cancel').addEventListener('click', close);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); fill(); } });
  input.focus();
}
