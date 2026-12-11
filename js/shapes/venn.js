// df.Venn (1.27.0) - a Venn diagram of 2 to 4 sets (four from 1.29.0) whose regions fill one by one, so it can draw a
// SQL join's result (LEFT EXCLUDING: the left set's own area only) as well as what overlapping sets share. A generic
// shape, in every type's "Generic Shapes" group. The region rules are pure (js/venn-model.js); this leaf only draws them.
//
// The transparent `body` rect is the selection + Highlight State frame; df.VennView draws everything else from the
// model props on every change:
//   tints     each set's outline filled in its colour, translucent, so overlaps blend (circles for a join, ellipses
//             for overlaps);
//   regions   a full-box rect per filled region, cut to that region by clip paths (the sets it is in) and masks
//             (the sets it is not in) - exact for rotated ellipses, where computing the arcs would not be. A join's
//             region the WHERE removes is hatched in the result colour over a light tint of it (SQL Studio's mark);
//   outlines  each set's outline in its colour, on top so a highlighted region keeps its edges; dashed for a table
//             whose rows the WHERE filters without removing an area;
//   legend    under the sets, when the WHERE marks something: the marks used, each after a swatch drawn as the mark;
//   caption   under the legend, in a join when the `caption` prop has text (1.29.1; join only from 1.29.2, the panel's
//             Joins box): monospace lines, left-aligned, wrapped by venn-model.js vennCaption - a SQL route and Fill
//             from SQL write the query's FROM, joins and WHERE there;
//   labels    per region, at its roomiest point (venn-model.js regionAnchors): a set's name in its own area, an
//             overlap's text in the overlap.
// Clip and mask ids carry the view id and a geometry key, so a resize mints new ids: Safari caches an SVG resource by
// id (gotchas-rendering 1.2 / 1.3), and a changed clip under an old id could keep its old shape.
import { vennLayout, regionKeys, regionAnchors, regionAt, vennModeOf, SET_LETTERS, MAX_SETS, VENN_MARKS, VENN_DEFAULT_SETS, VENN_HIGHLIGHT, MIN_LABEL_SCALE, CAPTION_FONT, captionRuns } from '../venn-model.js?v=1.30.1';
import { nodeContrastText } from '../util.js?v=1.30.1';

const NS = 'http://www.w3.org/2000/svg';
const LABEL_PAD = 4;           // px a label keeps from its area's edge
const FIT_WAIT_FRAMES = 30;    // frames a fit waits for its text to be laid out (a hidden tab never is)
const TINT_OPACITY = 0.28;     // a set's fill when `tintOpacity` is unset (1.30.0 made it a prop)
/** The tint a cell asks for: `tintOpacity` from 0.05 to 0.9, else the default. */
export const vennTint = (v) => { const n = Number(v); return v == null || v === '' || !Number.isFinite(n) ? TINT_OPACITY : Math.min(0.9, Math.max(0.05, n)); };
const HATCH = 7;               // px between the hatch lines of a removed region (SQL Studio's pattern)
const FILTER_DASH = '5 3';     // a filtered table's outline

const svgEl = (tag, attrs = {}) => {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, String(v));
  return el;
};
const ellipseAttrs = (e) => ({ cx: e.cx, cy: e.cy, rx: e.rx, ry: e.ry, transform: e.rot ? `rotate(${e.rot} ${e.cx} ${e.cy})` : null });

/** A label's lines as tspans centred on the label's point, the block centred vertically (dy in em, so a shrunk font
 *  size keeps it centred). */
function setLines(t, lines, x) {
  t.replaceChildren(...lines.map((line, li) => {
    const span = svgEl('tspan', { x, dy: li === 0 ? `${(0.35 - (lines.length - 1) * 0.6).toFixed(2)}em` : '1.2em',
      'font-weight': line.bold ? 700 : null });
    span.textContent = line.text;
    return span;
  }));
}

/** The sets a cell draws: its `sets`, at least 2 and at most 4, each with a label and a colour. */
export function vennSets(cell) {
  const raw = Array.isArray(cell.get('sets')) ? cell.get('sets') : [];
  const n = Math.max(2, Math.min(MAX_SETS, raw.length));
  return Array.from({ length: n }, (_, i) => ({
    label: String(raw[i]?.label ?? VENN_DEFAULT_SETS[i].label),
    color: raw[i]?.color || VENN_DEFAULT_SETS[i].color,
  }));
}

export function registerVenn() {
  joint.dia.Element.define(
    'df.Venn',
    {
      size: { width: 360, height: 260 },
      z: 2000,
      // `vennMode` ('overlaps' | 'join') has no default on purpose: shape defaults merge into every loaded cell, so a
      // default would hide the join of an authored file that sets `joins` and no mode. Unset, venn-model.js
      // vennModeOf infers it from the joins; the panel writes it.
      sets: VENN_DEFAULT_SETS.slice(0, 2).map((s) => ({ ...s })),
      // No outline choice: a join draws circles, overlaps draw ellipses (venn-model.js vennShapeFor).
      sharedCentre: true,       // three sets showing overlaps: false leaves no area in all three (venn-model.js)
      joins: [],                // join mode: SQL join types, one per pair of tables read left to right (venn-model.js JOINS)
      // join mode, 1.29.0 (Fill from SQL): per join the earlier tables its ON needs a row of, and the WHERE's
      // conditions (venn-model.js joinStates). Unset: any row can match, and no WHERE.
      regions: {},              // overlaps mode: { AB: { fill: 'on' | '#hex', label: 'text' }, ... } - overlaps only
      // 1.29.1: a join's text under the sets and the legend, unset by default (a SQL route writes its FROM, joins and WHERE).
      // No default value: shape defaults merge into every loaded cell, and an empty one would only add bytes.
      highlightColor: VENN_HIGHLIGHT,
      fontSize: 14,
      // 1.30.0 (owner paste, 2026-12-06: big bold set names over smaller overlap texts, and stronger fills, for a
      // three-set "triangle"): `overlapFontSize` sizes the overlaps' texts (unset: `fontSize`), and `tintOpacity` each
      // set's fill (unset: 0.28). No defaults here: shape defaults merge into every loaded cell.
      attrs: {
        body: { x: 0, y: 0, width: 'calc(w)', height: 'calc(h)', rx: 4, ry: 4, fill: 'transparent', stroke: 'none' },
      },
    },
    { markup: [{ tagName: 'rect', selector: 'body' }] },
  );

  joint.shapes.df.VennView = joint.dia.ElementView.extend({
    initialize() {
      joint.dia.ElementView.prototype.initialize.apply(this, arguments);
      this.listenTo(this.model, 'change:vennMode change:sets change:sharedCentre change:joins change:joinOn change:where change:regions change:highlightColor change:fontSize change:overlapFontSize change:tintOpacity change:caption',
        () => this._renderVenn());
    },
    update() {
      joint.dia.ElementView.prototype.update.apply(this, arguments);
      this._renderVenn();
    },
    _renderVenn() {
      const m = this.model;
      const { width: w, height: h } = m.size();
      const sets = vennSets(m);
      const n = sets.length;
      const sharedCentre = m.get('sharedCentre') !== false;
      const mode = vennModeOf({ mode: m.get('vennMode'), joins: m.get('joins') });
      const fontSize = Number(m.get('fontSize')) || 14;
      const overlapSize = Number(m.get('overlapFontSize')) || fontSize;
      const { shape, states, legend, caption, box, geom, names } = vennLayout({ mode, n, w, h, sharedCentre, fontSize,
        joins: m.get('joins'), joinOn: m.get('joinOn'), where: m.get('where'), labels: sets.map((x) => x.label), caption: m.get('caption') });
      const regions = m.get('regions') || {};
      const highlight = m.get('highlightColor') || VENN_HIGHLIGHT;
      const idBase = `venn-${this.cid}-${Math.round(w)}x${Math.round(box.h)}-${shape === 'ellipses' ? 'e' : 'c'}${n}${sharedCentre ? '' : 'o'}`;

      this.el.querySelector(':scope > g.df-venn')?.remove();
      const root = svgEl('g', { class: 'df-venn' });
      const defs = svgEl('defs');
      geom.forEach((e, i) => {
        const clip = svgEl('clipPath', { id: `${idBase}-in${i}` });
        clip.appendChild(svgEl('ellipse', ellipseAttrs(e)));
        const mask = svgEl('mask', { id: `${idBase}-out${i}`, maskUnits: 'userSpaceOnUse', x: 0, y: 0, width: w, height: box.h });
        mask.appendChild(svgEl('rect', { x: 0, y: 0, width: w, height: box.h, fill: '#FFFFFF' }));
        mask.appendChild(svgEl('ellipse', { ...ellipseAttrs(e), fill: '#000000' }));
        defs.append(clip, mask);
      });
      // The hatch of a removed region: the result colour's diagonal lines over a light tint of it. Its id carries the
      // colour, so a new colour mints a new pattern (Safari caches SVG resources by id).
      const hatchId = `${idBase}-hatch-${highlight.replace(/[^0-9a-z]/gi, '')}`;
      const removedAny = states && Object.values(states.regions).includes('removed');
      if (removedAny) {
        const pattern = svgEl('pattern', { id: hatchId, patternUnits: 'userSpaceOnUse', width: HATCH, height: HATCH, patternTransform: 'rotate(45)' });
        pattern.append(svgEl('rect', { x: 0, y: 0, width: HATCH, height: HATCH, fill: highlight, 'fill-opacity': 0.12 }),
          svgEl('line', { x1: 0, y1: 0, x2: 0, y2: HATCH, stroke: highlight, 'stroke-width': 2 }));
        defs.appendChild(pattern);
      }
      root.appendChild(defs);

      const tints = svgEl('g', { class: 'df-venn__tints' });
      const tint = vennTint(m.get('tintOpacity'));
      geom.forEach((e, i) => tints.appendChild(svgEl('ellipse', { ...ellipseAttrs(e), fill: sets[i].color, 'fill-opacity': tint })));
      root.appendChild(tints);

      // What each region shows: a join's state ('returned' in the result colour, 'removed' hatched), or overlaps' fill.
      const isHex = (v) => /^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(String(v || ''));
      const regionPaint = (key) => {
        if (states) {
          const state = states.regions[key];
          return state === 'returned' ? { fill: highlight } : state === 'removed' ? { fill: `url(#${hatchId})`, removed: true } : null;
        }
        const own = regions[key]?.fill;
        return own === 'on' ? { fill: highlight } : isHex(own) ? { fill: own } : null;
      };
      const regionLayer = svgEl('g', { class: 'df-venn__regions' });
      const shown = {};
      for (const key of regionKeys(n)) {
        const paint = regionPaint(key);
        if (!paint) continue;
        if (!paint.removed) shown[key] = paint.fill;
        // Innermost the full-box rect, then one clip per set the region is in, one mask per set it is not in.
        let node = svgEl('rect', { x: 0, y: 0, width: w, height: box.h, fill: paint.fill });
        SET_LETTERS.slice(0, n).forEach((l, i) => {
          const g = key.includes(l) ? svgEl('g', { 'clip-path': `url(#${idBase}-in${i})` }) : svgEl('g', { mask: `url(#${idBase}-out${i})` });
          g.appendChild(node);
          node = g;
        });
        node.setAttribute('data-region', key);
        if (states) node.setAttribute('data-state', paint.removed ? 'removed' : 'returned');
        regionLayer.appendChild(node);
      }
      root.appendChild(regionLayer);

      const outlines = svgEl('g', { class: 'df-venn__outlines' });
      // 1 px (1.5 until 1.27.3): the heavier line read as rough beside the owner's Lucidchart reference, 2026-11-29. A
      // filtered table's dashes need 1.5 px to read as dashes.
      const filtered = new Set(states?.filtered || []);
      geom.forEach((e, i) => {
        const dashed = filtered.has(SET_LETTERS[i]);
        outlines.appendChild(svgEl('ellipse', { ...ellipseAttrs(e), fill: 'none', stroke: sets[i].color, 'stroke-width': dashed ? 1.5 : 1,
          'stroke-dasharray': dashed ? FILTER_DASH : null, 'data-filtered': dashed ? 'true' : null }));
      });
      root.appendChild(outlines);
      if (legend.items.length) root.appendChild(this._legend(legend, { w, top: box.h, highlight, hatchId, filterColor: sets[SET_LETTERS.indexOf([...filtered][0])]?.color }));
      if (caption.lines.length) root.appendChild(this._caption(caption, box.h + legend.height));
      const labels = svgEl('g', { class: 'df-venn__labels', 'pointer-events': 'none' });
      const anchors = regionAnchors(geom, w, box.h);
      for (const key of regionKeys(n)) {
        // A set's own area shows the set's NAME; text labels the OVERLAPS (owner, 2026-11-08: "Set 1 only text looks
        // like the same thing as Set 1 name" - it was, so the set-only regions have no text of their own). A name can
        // span lines; a line wrapped in **...** is bold, as in a Table cell.
        const isSet = key.length === 1;
        // A join's picture names its tables only; its overlaps are rows, not ideas to label.
        const raw = isSet ? String(sets[SET_LETTERS.indexOf(key)].label || '')
          : mode === 'overlaps' ? String(regions[key]?.label || '') : '';
        // Four sets name each set outside its ellipse (venn-model.js vennLayout), at the size the layout gave them.
        const outside = isSet && names ? names[SET_LETTERS.indexOf(key)] : null;
        const at = outside || anchors[key];
        // A line wrapped in **...** is bold, as in a Table cell.
        const lines = raw.trim() ? raw.split('\n').map((line) => {
          const bold = /^\*\*(.+)\*\*$/.exec(line.trim());
          return { text: bold ? bold[1] : line, bold: !!bold };
        }) : [];
        if (!lines.length || !at) continue;
        const ink = shown[key] ? (nodeContrastText(shown[key])?.label || 'var(--text-primary)') : 'var(--text-primary)';
        // The font goes on the element, as on every other shape: the canvas would inherit the page's, but an exported
        // SVG carries no page CSS and fell back to the renderer's serif (1.27.0).
        const t = svgEl('text', { x: at.x, y: at.y, 'text-anchor': outside ? outside.anchor : 'middle', 'font-size': outside ? outside.size : isSet ? fontSize : overlapSize,
          'font-family': 'system-ui, -apple-system, sans-serif', fill: outside ? 'var(--text-primary)' : ink, 'data-region': key,
          'data-outside': outside ? 'true' : null });
        setLines(t, lines, at.x);
        labels.appendChild(t);
      }
      root.appendChild(labels);

      // Under the transparent body, so the body stays the selection + Highlight State frame on top.
      this.el.insertBefore(root, this.el.querySelector(':scope > [joint-selector="body"]'));
      this._fit = { labels, geom, fontSize, overlapSize };
      this._fitLabels();
    },
    /** The legend's group: one row per legend row, centred, each mark's swatch drawn as the mark is - the result
     *  colour's fill, the hatch, a dashed line in the first filtered table's colour - then its words. */
    _legend(legend, { w, top, highlight, hatchId, filterColor }) {
      const g = svgEl('g', { class: 'df-venn__legend', 'pointer-events': 'none' });
      legend.rows.forEach((row, r) => {
        const rowW = row.reduce((m, it) => Math.max(m, it.x + it.width), 0);
        const left = Math.max(4, (w - rowW) / 2);
        const mid = top + 4 + r * legend.line + legend.line / 2;
        for (const it of row) {
          const x = left + it.x;
          const item = svgEl('g', { 'data-mark': it.id });
          if (it.id === 'filtered') {
            item.appendChild(svgEl('line', { x1: x, y1: mid, x2: x + 18, y2: mid, stroke: filterColor || highlight, 'stroke-width': 1.5, 'stroke-dasharray': FILTER_DASH }));
          } else {
            item.appendChild(svgEl('rect', { x, y: mid - 5, width: 18, height: 10, fill: it.id === 'removed' ? `url(#${hatchId})` : highlight,
              stroke: it.id === 'removed' ? highlight : 'none', 'stroke-width': 0.5 }));
          }
          const t = svgEl('text', { x: x + 24, y: mid, 'dominant-baseline': 'central', 'font-size': legend.size,
            'font-family': 'system-ui, -apple-system, sans-serif', fill: 'var(--text-primary)' });
          t.textContent = VENN_MARKS[it.id];
          item.appendChild(t);
          g.appendChild(item);
        }
      });
      return g;
    },
    /** The caption's group: one text per line, left-aligned under the legend, its SQL keywords bold (captionRuns).
     *  Every space prints as a no-break space (1.30.0): the caption is monospace, so a run of spaces aligns columns, and
     *  SVG collapses plain ones (only the indent was kept, so `_Subscribers     AS sub` printed one space before AS). The
     *  stored caption and the Joins box keep plain spaces, so copied SQL carries no U+00A0. The font is on the element,
     *  for an exported SVG. */
    _caption(caption, top) {
      const g = svgEl('g', { class: 'df-venn__caption', 'pointer-events': 'none' });
      caption.lines.forEach((line, r) => {
        const t = svgEl('text', { x: 6, y: top + 6 + r * caption.line + caption.line / 2, 'dominant-baseline': 'central',
          'font-size': caption.size, 'font-family': CAPTION_FONT, fill: 'var(--text-primary)', opacity: 0.85 });
        for (const run of captionRuns(line)) {
          const span = svgEl('tspan', run.bold ? { 'font-weight': 700 } : {});
          span.textContent = run.text.replace(/ /g, '\u00A0');
          t.appendChild(span);
        }
        g.appendChild(t);
      });
      return g;
    },
    // Measuring text needs the view on the page; a render before mount fits on mount instead.
    onMount() {
      joint.dia.ElementView.prototype.onMount.apply(this, arguments);
      this._fitLabels();
    },
    // Labels fit their areas (owner, 2026-11-08: "Diagramforce" spilled over the outlines). Each label needs a scale at
    // which every line fits the width of its area at that line's height, and the block fits the area's height, with
    // LABEL_PAD to spare. Set names and overlap texts each shrink as ONE group - by the smallest scale in the group -
    // so labels of a kind stay the same size and read as a set (owner: "shared by all elements in either set or
    // overlap, so they are visually a group"). Never below MIN_LABEL_SCALE: past that, text that cannot fit overflows
    // rather than turning unreadable, and the user breaks the line (Enter) or enlarges the Venn. Font sizes are
    // written as attributes, so exports keep them.
    _fitLabels() {
      const fit = this._fit;
      if (!fit || !this.el.isConnected) return;
      // A name outside its set (four sets) has all the room it needs.
      const texts = [...fit.labels.querySelectorAll('text:not([data-outside])')];
      // WebKit can report new text as unlaid-out (zero size, at the origin) for a few frames after a render, and a fit
      // measured then left every label at full size. Wait for layout, a frame at a time, up to FIT_WAIT_FRAMES.
      const laidOut = texts.every((t) => { try { return t.getBBox().width > 0; } catch { return false; } });
      if (!laidOut) {
        fit.waited = (fit.waited || 0) + 1;
        if (fit.waited <= FIT_WAIT_FRAMES) requestAnimationFrame(() => { if (this._fit === fit) this._fitLabels(); });
        return;
      }
      const extent = (key, x, y, dx, dy) => {
        let d = 0;
        while (d < 2000 && regionAt(x + dx * (d + 1), y + dy * (d + 1), fit.geom) === key) d++;
        return d;
      };
      const scaleOf = (t) => {
        const key = t.getAttribute('data-region');
        const x = Number(t.getAttribute('x'));
        let scale = 1;
        try {
          for (const span of t.querySelectorAll('tspan')) {
            const bb = span.getBBox();
            if (!bb.width) return 1;   // not laid out (a hidden tab): leave it at full size
            const y = bb.y + bb.height / 2;
            const room = extent(key, x, y, -1, 0) + extent(key, x, y, 1, 0);
            scale = Math.min(scale, room / (bb.width + 2 * LABEL_PAD));
          }
          const block = t.getBBox();
          const cy = block.y + block.height / 2;
          const tall = extent(key, x, cy, 0, -1) + extent(key, x, cy, 0, 1);
          scale = Math.min(scale, tall / (block.height + 2 * LABEL_PAD));
        } catch { return 1; }
        return scale;
      };
      // Shrink only: the lines are the user's own (Enter makes a break), never re-broken. Breaking lines to fit
      // larger rewrote names ("SQL Query" became "SQL" / "Query") and fell differently per browser, and breaking only
      // below the floor made a longer label come out LARGER than a shorter one (owner, 2026-11-08: shrink-only). Each
      // group shrinks by the smallest scale any label in it needs, so more text never means larger text.
      // Each group starts from its own size (1.30.0: overlaps can be smaller than the set names) and shrinks from there.
      const base = { set: fit.fontSize, overlap: fit.overlapSize || fit.fontSize };
      const groups = { set: [], overlap: [] };
      for (const t of texts) groups[t.getAttribute('data-region').length === 1 ? 'set' : 'overlap'].push(t);
      for (const [kind, group] of Object.entries(groups)) {
        if (!group.length) continue;
        group.forEach((t) => t.setAttribute('font-size', base[kind]));
        const scale = Math.max(MIN_LABEL_SCALE, Math.min(1, ...group.map(scaleOf)));
        if (scale < 1) group.forEach((t) => t.setAttribute('font-size', +(base[kind] * scale).toFixed(2)));
      }
    },
  });
}
