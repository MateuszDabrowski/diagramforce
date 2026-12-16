// Gantt-chart shapes (GanttTask/Milestone/Marker/Timeline/Group) (CLEANUP S3). registerGantt() is called by shapes.js register(); it defines the block's
// JointJS shapes/views. Reads the shared leaves (ports/markdown-fo/fields/context) + app modules; never the facade.

import { GANTT_SUMMARY_GROUP_H, GANTT_SUMMARY_MARKER_H, applyGanttGeometry, applyGanttGroupGeometry, applyGanttMarkerGeometry, applyGanttMilestoneGeometry, dateToLocalX, ganttDateCaption, ganttGroupSummary, ganttHeaderH, ganttRepeatSegments, ganttRowLayout, ganttSummaryLaneH, ganttTaskListWidth, ganttTimelineFor, layoutTimelineTasks, recolorGroupTasks } from '../gantt-layout.js?v=1.30.3';
import { isRelativeAxis, weekStartOf } from '../gantt-scale.js?v=1.30.3';

const GANTT_TWO_LINE_W = 72;   // a bar this wide or wider may wrap its label to two lines (1.30.0)
const GANTT_SLIVER_W = 40;   // a bar narrower than this shows three letters of its label at most (owner, 2026-12-03)

// ── Elements dated before the axis ────────────────────────────────────────────────────────────────────────────────
// An element dated before its timeline's axis start (a JSON load, a Start Date moved later) was drawn left of the axis,
// over the row names and past the frame, in every view (2026-12-03). The axis is a window that moves only to a date
// someone types (growTimelineToFitDates, review L5), so the views cut at the axis edge and the data stays as it is. A
// bar is cut at the edge and marked with a "◀" (it starts earlier), its label moved after the mark; a bar that ends
// before the edge keeps only the mark, at the edge, to click. A milestone or Day Marker before the edge is hidden, as
// the Timeline Summary lane already skips one.
const SVG_NS = 'http://www.w3.org/2000/svg';
const EARLY_CUE_W = 14;   // the mark's slot: a 6 px triangle 4 px in from the edge, then a gap before the label
/** How far right of the element's left side its timeline's axis begins (px). 0 or less: the element is on the axis. */
function axisCut(model) {
  const tl = ganttTimelineFor(model);
  return tl ? Math.round((tl.position().x + ganttTaskListWidth(tl) - model.position().x) * 10) / 10 : 0;
}
const ownChild = (view, cls) => [...view.el.children].find((c) => c.classList?.contains(cls)) || null;
/** Cut a bar-like view at the axis edge (a clip in its own coordinates, so a drag moves it along). Returns the cut,
 *  0 when nothing is cut; pass `cut` 0 to clear it. A full render rebuilds the element's children, so the clip is
 *  recreated when missing. */
function clipViewToAxis(view, cut = axisCut(view.model)) {
  let clip = ownChild(view, 'df-gantt-axis-clip');
  if (!(cut > 0.5)) {
    clip?.remove();
    view.el.removeAttribute('clip-path');
    return 0;
  }
  if (!clip) {
    clip = document.createElementNS(SVG_NS, 'clipPath');
    clip.setAttribute('class', 'df-gantt-axis-clip');
    clip.setAttribute('id', `df-axis-clip-${view.cid}`);
    clip.appendChild(document.createElementNS(SVG_NS, 'rect'));
    view.el.appendChild(clip);
  }
  // Everything right of the edge stays: a label or a percentage can overhang the bar's own box.
  const r = clip.firstChild;
  r.setAttribute('x', String(cut)); r.setAttribute('y', '-10000');
  r.setAttribute('width', '100000'); r.setAttribute('height', '20000');
  view.el.setAttribute('clip-path', `url(#${clip.id})`);
  return cut;
}
/** Shorten a one-line label in place, with an ellipsis, to `avail` px (the label's own wrap was measured for the
 *  whole bar). Starts from the full text every time, so a drag that widens the visible part gets letters back. */
function fitLabelText(textEl, full, avail) {
  const span = textEl.querySelector('tspan') || textEl;
  span.textContent = full;
  if (!(avail > 0)) { span.textContent = ''; return; }
  if (!(textEl.getComputedTextLength() > avail)) return;   // fits, or not laid out (0): leave it whole
  let lo = 0, hi = full.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    span.textContent = `${full.slice(0, mid).trimEnd()}…`;
    if (textEl.getComputedTextLength() <= avail) lo = mid; else hi = mid - 1;
  }
  span.textContent = lo ? `${full.slice(0, lo).trimEnd()}…` : '';
}
/** Hide a point (milestone, Day Marker) whose centre is before the axis edge. */
function hideBeforeAxis(view) {
  const early = axisCut(view.model) > view.model.size().width / 2 + 0.5;
  if (early) view.el.setAttribute('visibility', 'hidden');
  else view.el.removeAttribute('visibility');
}

export function registerGantt() {
  // --- GanttTask ---
  // Horizontal bar: colored progress fill + gray remainder + label.
  // progress: 0–100 stored as model property, rendered by custom view.
  joint.dia.Element.define(
    'sf.GanttTask',
    {
      size: { width: 240, height: 32 },
      z: 2000,
      taskLabel: 'Task',
      progress: 0,
      startDate: '',
      endDate: '',
      assignee: '',
      groupId: null,          // 4.5b: id of the timeline group this bar belongs to, or null = ungrouped
      repeat: null,           // 1.29.0: { every: minutes, from?: 'HH:MM', to?: 'HH:MM', days?: [0-6] } - later runs drawn
      attrs: {
        body: {
          width: 'calc(w)',
          height: 'calc(h)',
          rx: 4,
          ry: 4,
          fill: 'var(--node-bg)',
          stroke: 'var(--node-border)',
          strokeWidth: 1,
        },
        progressBar: {
          width: 0,
          height: 'calc(h)',
          rx: 4,
          ry: 4,
          fill: '#1D73C9',
          stroke: 'none',
        },
        label: {
          x: 8,
          y: 'calc(0.5 * h)',
          textAnchor: 'start',
          textVerticalAnchor: 'middle',
          fontSize: 12,
          fontWeight: 600,
          fontFamily: 'system-ui, -apple-system, sans-serif',
          fill: 'var(--node-text)',
          text: 'Task',
          // One line here; the view gives a wide bar two (GanttTaskView.update, 1.30.0).
          textWrap: { width: 'calc(w - 16)', maxLineCount: 1, ellipsis: true },
        },
        percentLabel: {
          x: 'calc(w - 8)',
          y: 'calc(0.5 * h - 4)',
          textAnchor: 'end',
          textVerticalAnchor: 'middle',
          fontSize: 10,
          fontFamily: 'system-ui, -apple-system, sans-serif',
          fill: 'var(--text-secondary)',
          text: '',
        },
        assigneeLabel: {
          x: 'calc(w - 8)',
          y: 'calc(0.5 * h + 8)',
          textAnchor: 'end',
          textVerticalAnchor: 'middle',
          fontSize: 9,
          fontFamily: 'system-ui, -apple-system, sans-serif',
          fill: 'var(--text-secondary)',
          text: '',
        },
      },
      ports: {
        groups: {
          left: {
            position: { name: 'left' },
            attrs: { circle: { r: 4, magnet: true, fill: 'var(--port-color, #1D73C9)', stroke: '#FFFFFF', strokeWidth: 1.5 } },
            markup: [{ tagName: 'circle', selector: 'circle' }],
          },
          right: {
            position: { name: 'right' },
            attrs: { circle: { r: 4, magnet: true, fill: 'var(--port-color, #1D73C9)', stroke: '#FFFFFF', strokeWidth: 1.5 } },
            markup: [{ tagName: 'circle', selector: 'circle' }],
          },
        },
        items: [
          { id: 'port-left', group: 'left' },
          { id: 'port-right', group: 'right' },
        ],
      },
    },
    {
      markup: [
        { tagName: 'rect', selector: 'body' },
        { tagName: 'rect', selector: 'progressBar' },
        { tagName: 'text', selector: 'label' },
        { tagName: 'text', selector: 'percentLabel' },
        { tagName: 'text', selector: 'assigneeLabel' },
      ],
    }
  );

  // Custom view for GanttTask — updates progress bar width
  joint.shapes.sf.GanttTaskView = joint.dia.ElementView.extend({
    initialize() {
      joint.dia.ElementView.prototype.initialize.apply(this, arguments);
      // change:size too: a sliver's colour depends on the width, and a load-path resize after the first render did not
      // reach update(), so a bar narrowed to a sliver kept the card fill until something else re-rendered it.
      this.listenTo(this.model, 'change:progress change:size', () => this._updateProgress());
      // A repeating bar (1.29.0) draws its later runs; they follow its dates, its size and the repeat itself.
      this.listenTo(this.model, 'change:repeat', () => { this._updateProgress(); this._renderRepeats(); });
      this.listenTo(this.model, 'change:startDate change:endDate change:size', () => this._renderRepeats());
      this.listenTo(this.model, 'change:assignee change:showAssignee change:showProgress', () => this._updateDisplay());
      // A move (a drag, the axis re-laid after its Start Date changed) can take the bar across the axis edge.
      this.listenTo(this.model, 'change:position', () => this._clipToAxis());
      // Dates are the source of truth: editing start/end re-derives the bar's x + width on the timeline (gantt-scale).
      this.listenTo(this.model, 'change:startDate change:endDate', () => applyGanttGeometry(this.model));
      // Issue 6: a task's bar colour follows its GROUP — when it joins/changes a group (drop / drag / editor), recolour
      // its progress bar to the group's colour, UNLESS the user set a colour manually (`colorManual`). Fires only on a
      // groupId CHANGE (not initial load), so saved per-task colours are preserved.
      this.listenTo(this.model, 'change:groupId', () => {
        if (this.model.get('colorManual')) return;
        const tl = ganttTimelineFor(this.model);
        const gid = this.model.get('groupId');
        const grp = gid && tl && (tl.get('groups') || []).find((g) => g.id === gid);
        if (grp && grp.color) this.model.attr('progressBar/fill', grp.color);
      });
    },
    update() {
      // A bar's label takes two lines when the bar is wide enough to break between words (1.30.0; a plan of week-long
      // bars cut every label to "Wee..."). A narrower bar keeps the one-line wrap exactly as before: with two lines
      // JointJS split "Days" across them ("Da" / "y..."). Derived from the width on every draw, like the progress bar's
      // width, so saved charts get it too; the height lets a bar under about 29 px tall keep one line.
      const two = this.model.size().width >= GANTT_TWO_LINE_W;
      const wrap = two ? { width: 'calc(w - 16)', height: 'calc(h)', maxLineCount: 2, ellipsis: true } : { width: 'calc(w - 16)', maxLineCount: 1, ellipsis: true };
      const cur = this.model.attr('label/textWrap') || {};
      if (cur.maxLineCount !== wrap.maxLineCount || cur.height !== wrap.height) this.model.prop('attrs/label/textWrap', wrap, { rewrite: true, silent: true });
      joint.dia.ElementView.prototype.update.apply(this, arguments);
      this._updateProgress();
      this._updateDisplay();
      this._renderRepeats();
    },
    // The later runs of a repeating bar (`repeat`, 1.29.0), drawn behind the bar in its own coordinates, in its colour.
    // A band (runs merged because they would touch: a 15-minute batch) is drawn lighter with an outline. Recreated on
    // every update: a full render rebuilds the element's children.
    _renderRepeats() {
      const SVG_NS = 'http://www.w3.org/2000/svg';
      let g = [...this.el.children].find((c) => c.classList?.contains('df-gantt-repeats')) || null;
      const segs = ganttRepeatSegments(this.model);
      if (!segs.length) { g?.remove(); return; }
      if (!g) {
        g = document.createElementNS(SVG_NS, 'g');
        g.setAttribute('class', 'df-gantt-repeats');
        this.el.insertBefore(g, this.el.firstChild);
      }
      g.textContent = '';
      const h = this.model.size().height;
      const color = this.model.attr('progressBar/fill') || '#1D73C9';
      for (const sg of segs) {
        const r = document.createElementNS(SVG_NS, 'rect');
        r.setAttribute('x', String(Math.round(sg.x * 10) / 10));
        r.setAttribute('y', '0');
        r.setAttribute('width', String(Math.max(2, Math.round(sg.w * 10) / 10)));
        r.setAttribute('height', String(h));
        r.setAttribute('rx', '3');
        r.setAttribute('fill', color);
        if (sg.n > 1) { r.setAttribute('fill-opacity', '0.4'); r.setAttribute('stroke', color); r.setAttribute('stroke-width', '1'); }
        r.setAttribute('data-runs', String(sg.n));
        g.appendChild(r);
      }
    },
    _updateDisplay() {
      // Delegate to _updateProgress which handles all text, colors, and visibility
      this._updateProgress();
    },
    _updateProgress() {
      const model = this.model;
      const progress = Math.max(0, Math.min(100, model.get('progress') || 0));
      const { width } = model.size();

      // Only override body fill if the user hasn't set a custom background color.
      // Custom means anything other than the two auto-managed values.
      const currentFill = model.attr('body/fill');
      const isDefaultFill = !currentFill || currentFill === 'var(--node-bg)' || currentFill === 'var(--gantt-task-uncompleted)';
      let bodyFill;
      if (isDefaultFill) {
        bodyFill = (progress > 0 && progress < 100) ? 'var(--gantt-task-uncompleted)' : 'var(--node-bg)';
        model.attr('body/fill', bodyFill, { silent: true });
      } else {
        bodyFill = currentFill;
      }
      // A SLIVER (narrower than its label can use: a 15-minute run in hour view, a 0-day task in week view) draws in its
      // own colour, or an empty card-coloured sliver vanished on the row (owner, 2026-12-03). The progress bar draws it,
      // full width: a derived attr every redraw applies (a fill set on the drawing alone was lost when a bar outside
      // the viewport was drawn later from the model), and the body keeps its fill, so a bar that widens is normal again.
      // A repeating bar draws in its colour too, so its first run matches the runs drawn after it.
      const repeating = Number(model.get('repeat')?.every) >= 5;
      const sliver = isDefaultFill && (width < GANTT_SLIVER_W || repeating);
      const barWidth = sliver ? width : Math.round(width * progress / 100);
      model.attr('progressBar/width', barWidth, { silent: true });

      const showProgress = model.get('showProgress') !== false;
      model.attr('percentLabel/text', showProgress && progress > 0 ? `${progress}%` : '', { silent: true });

      // Text color: respect user override, otherwise auto-compute from progress
      const userTextColor = model.get('userTextColor');
      const labelColor = userTextColor || (progress > 0 || sliver ? '#FFFFFF' : 'var(--node-text)');
      const pctColor = userTextColor || (progress > 0 ? '#FFFFFF' : 'var(--text-secondary)');
      const assigneeColor = userTextColor || (progress > 0 ? '#FFFFFF' : 'var(--text-secondary)');
      model.attr('label/fill', labelColor, { silent: true });
      model.attr('percentLabel/fill', pctColor, { silent: true });
      model.attr('assigneeLabel/fill', assigneeColor, { silent: true });

      // Show/hide assignee
      const showAssignee = model.get('showAssignee') !== false;
      const assignee = model.get('assignee') || '';
      model.attr('assigneeLabel/text', showAssignee ? assignee : '', { silent: true });

      // Force view re-render of attrs
      const progressBarEl = this.el.querySelector('[joint-selector="progressBar"]');
      if (progressBarEl) progressBarEl.setAttribute('width', String(barWidth));
      const bodyEl = this.el.querySelector('[joint-selector="body"]');
      if (bodyEl) bodyEl.setAttribute('fill', bodyFill);
      const pctEl = this.el.querySelector('[joint-selector="percentLabel"]');
      if (pctEl) {
        pctEl.textContent = showProgress && progress > 0 ? `${progress}%` : '';
        pctEl.setAttribute('fill', pctColor);
      }
      const labelEl = this.el.querySelector('[joint-selector="label"]');
      if (labelEl) labelEl.setAttribute('fill', labelColor);
      const assigneeEl = this.el.querySelector('[joint-selector="assigneeLabel"]');
      if (assigneeEl) {
        assigneeEl.textContent = showAssignee ? assignee : '';
        assigneeEl.setAttribute('fill', assigneeColor);
      }
      this._clipToAxis();
    },
    // Dated before the axis: cut at the edge, with the "◀" mark (see clipViewToAxis). Drawn on the DOM only, so the saved
    // label stays at its own x; every redraw of the attrs passes through update() and comes back here.
    _clipToAxis() {
      const model = this.model;
      const { width: w, height: h } = model.size();
      const cut = clipViewToAxis(this);
      const labelEl = this.el.querySelector('[joint-selector="label"]');
      const labelX = model.attr('label/x') ?? 8;
      if (labelEl) labelEl.setAttribute('x', String(cut && cut < w ? cut + EARLY_CUE_W : labelX));
      // The label starts after the mark, so it gets the room left after it (the label's own 8 px each side). JointJS
      // caches the text it drew and skips a redraw it thinks changes nothing, so the view keeps that text itself and
      // puts it back when the bar is on the axis again.
      // A cut label is one line after the mark: a two-line label (1.30.0) drops its second line and recentres its first
      // (JointJS draws one line at dy 0.3em, the first of two at -0.2em), and gets its whole markup back on the axis.
      const span = labelEl && (labelEl.querySelector('tspan') || labelEl);
      if (span && cut && cut < w) {
        if (labelEl.textContent !== this._labelShort) this._labelWhole = labelEl.innerHTML;   // a fresh JointJS drawing
        const spans = labelEl.querySelectorAll('tspan');
        for (let i = 1; i < spans.length; i++) spans[i].remove();
        if (spans.length > 1) spans[0].setAttribute('dy', '0.3em');
        fitLabelText(labelEl, String(model.attr('label/text') ?? ''), w - cut - EARLY_CUE_W - 8);
        this._labelShort = labelEl.textContent;
      } else if (this._labelShort != null) {
        if (labelEl && labelEl.textContent === this._labelShort) labelEl.innerHTML = this._labelWhole ?? '';
        this._labelShort = null;
      }
      let cue = ownChild(this, 'df-gantt-early');
      if (!cut) { cue?.remove(); return; }
      if (!cue) {
        cue = document.createElementNS(SVG_NS, 'g');
        cue.setAttribute('class', 'df-gantt-early');
        const hit = document.createElementNS(SVG_NS, 'rect');   // a bar left wholly before the axis is clicked here
        hit.setAttribute('fill', 'transparent');
        // No native <title>: it is not a usable canvas tooltip (limits/gotchas-rendering.md); the panel shows the dates.
        cue.append(hit, document.createElementNS(SVG_NS, 'path'));
        this.el.appendChild(cue);
      }
      const [hit, mark] = cue.children;
      const colour = model.attr('progressBar/fill') || '#1D73C9';
      // On the bar's own fill (progress, a sliver, a repeat) the mark is white; on the card or past the bar, the colour.
      const filled = cut < w && Number(model.attr('progressBar/width')) >= cut + EARLY_CUE_W;
      const cx = cut + 4, cy = h / 2;
      hit.setAttribute('x', String(cut)); hit.setAttribute('y', '0');
      hit.setAttribute('width', String(EARLY_CUE_W)); hit.setAttribute('height', String(h));
      mark.setAttribute('d', `M ${cx + 6} ${cy - 5} L ${cx} ${cy} L ${cx + 6} ${cy + 5} Z`);
      mark.setAttribute('fill', filled ? '#FFFFFF' : colour);
    },
  });

  // --- GanttMilestone ---
  // Diamond marker for key project milestones.
  joint.dia.Element.define(
    'sf.GanttMilestone',
    {
      size: { width: 24, height: 24 },
      z: 2000,
      milestoneDate: '',
      attrs: {
        body: {
          refPoints: '0,0.5 0.5,0 1,0.5 0.5,1',
          fill: '#F6B355',
          stroke: '#D4942A',
          strokeWidth: 1.5,
        },
        label: {
          x: 'calc(0.5 * w)',
          y: -4,
          textAnchor: 'middle',
          textVerticalAnchor: 'bottom',
          fontSize: 11,
          fontFamily: 'system-ui, -apple-system, sans-serif',
          fill: 'var(--text-primary)',
          text: 'Milestone',
        },
        dateLabel: {   // ALWAYS-on date caption below the diamond (like the Day Marker)
          x: 'calc(0.5 * w)',
          y: 'calc(h + 4)',
          textAnchor: 'middle',
          textVerticalAnchor: 'top',
          fontSize: 10,
          fontFamily: 'system-ui, -apple-system, sans-serif',
          fill: 'var(--text-secondary)',
          text: '',
        },
      },
      ports: {
        groups: {
          left: {
            position: { name: 'left' },
            attrs: { circle: { r: 4, magnet: true, fill: '#F6B355', stroke: '#FFFFFF', strokeWidth: 1.5 } },
            markup: [{ tagName: 'circle', selector: 'circle' }],
          },
          right: {
            position: { name: 'right' },
            attrs: { circle: { r: 4, magnet: true, fill: '#F6B355', stroke: '#FFFFFF', strokeWidth: 1.5 } },
            markup: [{ tagName: 'circle', selector: 'circle' }],
          },
        },
        items: [
          { id: 'port-left', group: 'left' },
          { id: 'port-right', group: 'right' },
        ],
      },
    },
    {
      markup: [
        { tagName: 'polygon', selector: 'body' },
        { tagName: 'text', selector: 'label' },
        { tagName: 'text', selector: 'dateLabel' },
      ],
    }
  );

  // Custom view for GanttMilestone — `milestoneDate` is the source of truth, mirroring GanttTaskView for bars:
  // editing the date (panel / JSON / programmatic) slides the diamond to that column instead of being a silent
  // no-op. X derives from the date; Y stays where the user placed it (see applyGanttMilestoneGeometry). The
  // diamond ALWAYS shows its date as a caption (issue 9), like the Day Marker.
  joint.shapes.sf.GanttMilestoneView = joint.dia.ElementView.extend({
    initialize() {
      joint.dia.ElementView.prototype.initialize.apply(this, arguments);
      this.model.attr('dateLabel/text', ganttDateCaption(this.model, this.model.get('milestoneDate')), { silent: true });
      this.listenTo(this.model, 'change:milestoneDate', () => {
        applyGanttMilestoneGeometry(this.model);
        this.model.attr('dateLabel/text', ganttDateCaption(this.model, this.model.get('milestoneDate')));
      });
      this.listenTo(this.model, 'change:position change:size', () => hideBeforeAxis(this));
    },
    update() {
      joint.dia.ElementView.prototype.update.apply(this, arguments);
      hideBeforeAxis(this);
    },
  });

  // --- GanttMarker ---
  // Upward-pointing triangle that marks a day on a Gantt chart (not necessarily today).
  // Can be embedded in a GanttTimeline like a milestone; shows its date as a caption.
  joint.dia.Element.define(
    'sf.GanttMarker',
    {
      size: { width: 20, height: 16 },
      z: 2000,
      pointDown: false,
      markerDate: '',   // Phase 6: when set, the triangle's x derives from this date (mirrors a milestone)
      attrs: {
        body: {
          refPoints: '0,1 0.5,0 1,1',
          fill: '#DA4E55',
          stroke: '#B03A40',
          strokeWidth: 1.5,
        },
        label: {
          x: 'calc(0.5 * w)',
          y: 'calc(h + 4)',
          textAnchor: 'middle',
          textVerticalAnchor: 'top',
          fontSize: 10,
          fontFamily: 'system-ui, -apple-system, sans-serif',
          fill: 'var(--text-primary)',
          text: 'Day',
        },
        // A small date caption below the label (the view fills it from markerDate).
        dateLabel: {
          x: 'calc(0.5 * w)',
          y: 'calc(h + 17)',
          textAnchor: 'middle',
          textVerticalAnchor: 'top',
          fontSize: 9,
          fontFamily: 'system-ui, -apple-system, sans-serif',
          fill: 'var(--text-secondary)',
          text: '',
        },
      },
      ports: {
        groups: {
          left: {
            position: { name: 'left' },
            attrs: { circle: { r: 4, magnet: true, fill: '#DA4E55', stroke: '#FFFFFF', strokeWidth: 1.5 } },
            markup: [{ tagName: 'circle', selector: 'circle' }],
          },
          right: {
            position: { name: 'right' },
            attrs: { circle: { r: 4, magnet: true, fill: '#DA4E55', stroke: '#FFFFFF', strokeWidth: 1.5 } },
            markup: [{ tagName: 'circle', selector: 'circle' }],
          },
        },
        items: [
          { id: 'port-left', group: 'left' },
          { id: 'port-right', group: 'right' },
        ],
      },
    },
    {
      markup: [
        { tagName: 'polygon', selector: 'body' },
        { tagName: 'text', selector: 'label' },
        { tagName: 'text', selector: 'dateLabel' },
      ],
    }
  );

  // Custom view for GanttMarker — like GanttMilestoneView, `markerDate` (when set) is the source of truth:
  // editing the date slides the triangle to that column. The date also shows as a caption under the label.
  joint.shapes.sf.GanttMarkerView = joint.dia.ElementView.extend({
    initialize() {
      joint.dia.ElementView.prototype.initialize.apply(this, arguments);
      const sync = () => { applyGanttMarkerGeometry(this.model); this.model.attr('dateLabel/text', ganttDateCaption(this.model, this.model.get('markerDate'))); };
      this.listenTo(this.model, 'change:markerDate', sync);
      this.model.attr('dateLabel/text', ganttDateCaption(this.model, this.model.get('markerDate')), { silent: true });
      this.listenTo(this.model, 'change:position change:size', () => hideBeforeAxis(this));
    },
    update() {
      joint.dia.ElementView.prototype.update.apply(this, arguments);
      hideBeforeAxis(this);
    },
  });

  // --- GanttTimeline ---
  // Auto-calculated week/month header. Renders a two-row header:
  // top row shows months, bottom row shows weeks (or vice versa).
  // Custom view dynamically creates SVG column elements.
  joint.dia.Element.define(
    'sf.GanttTimeline',
    {
      size: { width: 960, height: 48 },
      z: 1000,
      startDate: '',          // YYYY-MM-DD format
      endDate: '',            // YYYY-MM-DD format (auto-calculated or manual)
      todayDate: '',          // Phase 6: YYYY-MM-DD — draws a full-height "today" line at this date's column
      viewMode: 'week',       // 'hour' (1.29.0), 'day', 'week' or 'month'
      numPeriods: 12,         // number of columns to show
      tasks: [],              // LEGACY (pre-4.5b): array of { id, type:'group'|'task', label, groupId?, color? }
      groups: [],             // 4.5b: [{ id, label, color, order }] group header rows; bars reference one via groupId
      taskListWidth: 200,     // width of the left task list panel
      rowHeight: 48,          // height per task row (tall enough for embedded elements)
      timelineTitle: 'Tasks',      // replaces the hardcoded "Tasks" header
      timelineDescription: '',     // description text below title
      weekStartDay: 1,             // first day of week (week-view column split): 1=Mon, 0=Sun, 6=Sat
      relativeAxis: false,         // 1.30.0: label the columns Day / Week / Month 1..n from the start (gantt-scale.js)
      showWeekNumber: false,       // week view: label columns "W23" instead of the week start date
      weekendStartDay: 6,          // first weekend day (day-view shading): 6=Sat (Sat–Sun) or 5=Fri (Fri–Sat)
      showProjectSummary: false,   // Phase 6: a read-only overview lane at the top — every group summary bar +
                                   // milestone + day marker condensed into one row (Display menu toggle)
      attrs: {
        body: {
          width: 'calc(w)',
          height: 'calc(h)',
          fill: 'var(--bg-surface-raised)',
          stroke: 'var(--node-border)',
          strokeWidth: 1,
          rx: 4,
          ry: 4,
        },
        topRow: {
          width: 'calc(w)',
          height: 24,
          fill: 'var(--node-bg)',
          stroke: 'none',
          rx: 4,
          ry: 4,
          pointerEvents: 'none',
        },
        divider: {
          x1: 0,
          y1: 24,
          x2: 'calc(w)',
          y2: 24,
          stroke: 'var(--node-border)',
          strokeWidth: 0.5,
          pointerEvents: 'none',
        },
      },
      ports: { groups: {}, items: [] },
    },
    {
      markup: [
        { tagName: 'rect', selector: 'body' },
        { tagName: 'rect', selector: 'topRow' },
        { tagName: 'line', selector: 'divider' },
        // Dynamic column labels added by GanttTimelineView
        { tagName: 'g', selector: 'columns', attributes: { 'pointer-events': 'none' } },
      ],
    }
  );

  // Custom view for GanttTimeline — renders date columns dynamically
  joint.shapes.sf.GanttTimelineView = joint.dia.ElementView.extend({
    initialize() {
      joint.dia.ElementView.prototype.initialize.apply(this, arguments);
      // Issue 7: a group's colour change must reach its bars — the per-task `change:groupId` listener can't see a
      // `change:groups` edit (recolour in the group editor / properties), so recolour all non-manual bars here.
      // Registered BEFORE the axis listener below, so the panel it redraws reads the new bar colours: in the other
      // order the task-row dots kept the old colour (review S6-5).
      this.listenTo(this.model, 'change:groups', () => recolorGroupTasks(this.model));
      // Re-draw the ruler AND re-position dated task bars whenever the axis changes (the bars track the timeline).
      this.listenTo(this.model, 'change:startDate change:endDate change:todayDate change:viewMode change:numPeriods change:size change:tasks change:groups change:taskListWidth change:rowHeight change:timelineTitle change:timelineDescription change:weekStartDay change:showWeekNumber change:weekendStartDay change:showProjectSummary change:relativeAxis change:showProgress', () => { this._renderColumns(); layoutTimelineTasks(this.model); });
      // Phase 4.2: the left panel is DERIVED from the bars, so re-render it when a GanttTask bar is added /
      // removed / re-parented / re-ordered / relabelled / re-dated. rAF-debounced; _renderColumns only touches this
      // view's columns group + silent attrs (no graph mutation), so there is no redraw loop. NOT on position / size:
      // the panel reads order, groups and dates, never a bar's pixels, and a drag fired a full rebuild per frame
      // (review L10). `change:parent` covers a bar re-embedded into another timeline, which used to arrive only
      // through the follow-up position change.
      this._panelRaf = false;
      const reRenderPanel = () => {
        if (this._panelRaf) return;
        this._panelRaf = true;
        requestAnimationFrame(() => { this._panelRaf = false; this._renderColumns(); });
      };
      if (this.model.graph) {
        this.listenTo(this.model.graph, 'add remove change:parent change:order change:taskLabel change:groupId change:markerDate change:milestoneDate change:progress change:startDate change:endDate change:repeat', (cell) => {
          const ct = cell?.get?.('type');
          // Re-draw on a task change (panel rows + group summary bars react to dates/progress) OR a marker/
          // milestone change (the event lines + glyph columns + the Timeline Summary lane).
          if (ct === 'sf.GanttTask' || ct === 'sf.GanttMarker' || ct === 'sf.GanttMilestone') reRenderPanel();
        });
        // A milestone or marker name and a bar colour are attrs only (`label/text`, `progressBar/fill`), and the
        // Timeline Summary labels and the task-row dots draw them, so a rename or recolour left them stale (review
        // S6-5). Only those two paths re-render: a hover or theme attr write must not rebuild the panel (review L10).
        this.listenTo(this.model.graph, 'change:attrs', (cell) => {
          const ct = cell?.get?.('type');
          if (ct !== 'sf.GanttTask' && ct !== 'sf.GanttMarker' && ct !== 'sf.GanttMilestone') return;
          const a = cell.get('attrs') || {}, p = cell.previous('attrs') || {};
          if (a.label?.text !== p.label?.text || a.progressBar?.fill !== p.progressBar?.fill) reRenderPanel();
        });
      }
    },
    update() {
      joint.dia.ElementView.prototype.update.apply(this, arguments);
      this._renderColumns();
    },

    _getVisibleTasks() {
      return this.model.get('tasks') || [];
    },

    _renderColumns() {
      const model = this.model;
      const viewMode = model.get('viewMode') || 'week';
      const numPeriods = model.get('numPeriods') || 12;
      const startStr = model.get('startDate') || '';
      // A relative axis (1.30.0) starts its week columns on the start's own weekday, so Day 1 is the first column.
      const relative = isRelativeAxis({ relativeAxis: model.get('relativeAxis'), viewMode });
      const weekStartDay = weekStartOf({ startDate: startStr, weekStartDay: model.get('weekStartDay'), relativeAxis: relative }); // 0..6
      const showWeekNumber = model.get('showWeekNumber') === true;
      const weekendStartDay = ((Number(model.get('weekendStartDay') ?? 6) % 7) + 7) % 7; // 6=Sat / 5=Fri
      // Phase 4.6: the left panel derives PURELY from the unified bar+group layout (group headers interleaved with
      // their bars) — the bars own the record. A legacy tasks[]-only timeline can't reach here: migrateGanttTimeline
      // converts it to bars on load, the stencil drop seeds bars, and a fresh Gantt seeds bars.
      const layout = ganttRowLayout(model);
      const taskListWidth = ganttTaskListWidth(model, layout);   // the same rule the axis (dateToX) uses
      const rowHeight = Math.max(model.get('rowHeight') || 48, 48);
      const dateH = 48;            // total height for the two date rows
      const topH = dateH / 2;      // top date row height
      const botH = dateH / 2;      // bottom date row height
      // Timeline Summary overview lane (Display toggle). When ON it REPLACES the band below the dates with a lane
      // that has one SUBROW per group + a marker subrow (grows with the group count). When OFF the band is the 40px
      // phase row ONLY if there's a description; otherwise it collapses to 0 (no empty gap). headerH IS
      // ganttHeaderH, the value the bar geometry reads, so bars + panel stay aligned; the two band heights below
      // only draw the bands.
      const summaryOn = model.get('showProjectSummary');
      const summaryH = summaryOn ? ganttSummaryLaneH(model) : 0;
      const hasDesc = !!(model.get('timelineDescription') || '').trim();
      const phaseRowH = summaryOn ? 0 : (hasDesc ? 40 : 0);
      const headerH = ganttHeaderH(model);

      // Unified row list. Each layout row (group header OR bar) sits at the DETERMINISTIC slot
      // `headerH + rowIndex*rowHeight` — the SAME index the geometry uses for the bar's Y — so the panel and the
      // bars can never disagree (and a mid-drag bar no longer jolts the panel). `rowY` is timeline-local top.
      const rows = layout.map(r => ({ type: r.kind === 'group' ? 'group' : 'task', label: r.label, color: r.color, groupId: r.groupId, rowY: headerH + r.rowIndex * rowHeight }));

      // Auto-resize height to fit the rows (lowest row bottom, min one row below the header).
      const totalHeight = rows.length ? Math.max(headerH + rowHeight, ...rows.map(r => r.rowY + rowHeight)) : headerH;
      const { width } = model.size();
      if (model.size().height !== totalHeight) {
        model.resize(width, totalHeight, { silent: true });
        model.attr('body/height', totalHeight, { silent: true });
      }
      // Keep topRow and divider aligned with the date header area
      model.attr('topRow/x', taskListWidth, { silent: true });
      model.attr('topRow/width', width - taskListWidth, { silent: true });
      model.attr('topRow/height', topH, { silent: true });
      model.attr('divider/x1', taskListWidth, { silent: true });
      model.attr('divider/y1', topH, { silent: true });
      model.attr('divider/y2', topH, { silent: true });
      // Apply to DOM immediately (silent attrs don't trigger re-render)
      const bodyEl = this.el.querySelector('[joint-selector="body"]');
      if (bodyEl) { bodyEl.setAttribute('height', totalHeight); bodyEl.setAttribute('width', width); }
      const topRowEl = this.el.querySelector('[joint-selector="topRow"]');
      if (topRowEl) { topRowEl.setAttribute('x', taskListWidth); topRowEl.setAttribute('width', width - taskListWidth); topRowEl.setAttribute('height', topH); }
      const dividerEl = this.el.querySelector('[joint-selector="divider"]');
      if (dividerEl) { dividerEl.setAttribute('x1', taskListWidth); dividerEl.setAttribute('y1', topH); dividerEl.setAttribute('y2', topH); }
      const height = totalHeight;

      const colGroup = this.el.querySelector('[joint-selector="columns"]');
      if (!colGroup) return;
      colGroup.innerHTML = '';

      // A start may carry a time (hour view, 1.29.0): the hour axis begins at its hour, every other view at midnight.
      const start = startStr ? new Date(startStr.includes('T') ? startStr : startStr + 'T00:00:00') : new Date();
      if (isNaN(start.getTime())) return;
      if (viewMode === 'hour') start.setMinutes(0, 0, 0);
      else start.setHours(0, 0, 0, 0);

      // Snap start to the configured first-day-of-week (week view) or 1st of month (month view)
      if (viewMode === 'week') {
        const day = start.getDay();
        start.setDate(start.getDate() - ((day - weekStartDay + 7) % 7));
      } else if (viewMode === 'month') {
        start.setDate(1);
      }

      const timelineW = width - taskListWidth;
      const colW = timelineW / numPeriods;
      const SVG_NS = 'http://www.w3.org/2000/svg';
      const MONTHS_SHORT = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

      // Helpers — all non-interactive elements get pointer-events:none
      const mkText = (x, y, text, size, weight, fill) => {
        const t = document.createElementNS(SVG_NS, 'text');
        t.setAttribute('x', x); t.setAttribute('y', y);
        t.setAttribute('text-anchor', 'middle'); t.setAttribute('dominant-baseline', 'central');
        t.setAttribute('font-size', size); t.setAttribute('font-weight', weight);
        t.setAttribute('font-family', 'system-ui, -apple-system, sans-serif');
        t.setAttribute('fill', fill);
        t.setAttribute('pointer-events', 'none');
        t.textContent = text;
        return t;
      };
      const mkRect = (x, y, w, h, fill) => {
        const r = document.createElementNS(SVG_NS, 'rect');
        r.setAttribute('x', x); r.setAttribute('y', y);
        r.setAttribute('width', w); r.setAttribute('height', h);
        r.setAttribute('fill', fill);
        r.setAttribute('pointer-events', 'none');
        return r;
      };
      const mkLine = (x1, y1, x2, y2, sw) => {
        const l = document.createElementNS(SVG_NS, 'line');
        l.setAttribute('x1', x1); l.setAttribute('y1', y1);
        l.setAttribute('x2', x2); l.setAttribute('y2', y2);
        l.setAttribute('stroke', 'var(--node-border)'); l.setAttribute('stroke-width', sw);
        l.setAttribute('pointer-events', 'none');
        return l;
      };

      // Offset X for task list panel
      const oX = taskListWidth;

      if (viewMode === 'hour') {
        // Hour view (1.29.0): top row = days, bottom row = hours, a firmer line at each midnight. Hours are counted on
        // the wall clock from the start (the axis engine's arithmetic), so a clock change shows no doubled or missing
        // hour label. Labels thin out as the columns narrow.
        const DAYS_SHORT = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
        const h0 = start.getHours();
        const dayOf = (k) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + k);
        const spans = [];
        for (let i = 0; i < numPeriods; i++) {
          const k = Math.floor((h0 + i) / 24);
          if (!spans.length || spans[spans.length - 1].k !== k) spans.push({ k, startX: oX + i * colW });
        }
        spans.forEach((sp, i) => {
          sp.endX = i + 1 < spans.length ? spans[i + 1].startX : width;
          const spanW = sp.endX - sp.startX;
          const d = dayOf(sp.k);
          if (i % 2 === 1) colGroup.appendChild(mkRect(sp.startX, 0, spanW, topH, 'var(--stencil-item-hover)'));
          if (sp.startX > oX) colGroup.appendChild(mkLine(sp.startX, 0, sp.startX, height, '0.6'));
          const label = spanW > 90 ? `${DAYS_SHORT[d.getDay()]} ${d.getDate()} ${MONTHS_SHORT[d.getMonth()]}` : spanW > 44 ? `${d.getDate()} ${MONTHS_SHORT[d.getMonth()]}` : '';
          if (label) colGroup.appendChild(mkText(sp.startX + spanW / 2, topH / 2, label, '11', '700', 'var(--text-primary)'));
        });
        const every = colW >= 18 ? 1 : colW >= 9 ? 3 : 6;
        for (let i = 0; i < numPeriods; i++) {
          const hour = (h0 + i) % 24;
          const x = oX + i * colW;
          if (i > 0 && hour !== 0) colGroup.appendChild(mkLine(x, topH, x, height, '0.3'));
          if (hour % every) continue;
          const label = colW >= 34 ? `${String(hour).padStart(2, '0')}:00` : String(hour).padStart(2, '0');
          colGroup.appendChild(mkText(x + (every === 1 ? colW / 2 : 0), topH + botH / 2, label, '9', '500', 'var(--text-secondary)'));
        }
      } else if (viewMode === 'day') {
        // Day view: top row = weeks/months, bottom row = individual dates
        const DAYS_SHORT = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
        const days = [];
        const d = new Date(start);
        for (let i = 0; i < numPeriods; i++) {
          days.push({ date: new Date(d), x: oX + i * colW });
          d.setDate(d.getDate() + 1);
        }

        // Group days by month for top row; on a relative axis (1.30.0) by week from Day 1 ("Week 1", "Week 2").
        const monthSpans = [];
        let curMonth = -1, curYear = -1, spanStart = oX;
        days.forEach((day, i) => {
          const m = relative ? Math.floor(i / 7) : day.date.getMonth();
          const y = relative ? 0 : day.date.getFullYear();
          if (m !== curMonth || y !== curYear) {
            if (curMonth >= 0) monthSpans.push({ month: curMonth, year: curYear, startX: spanStart, endX: day.x });
            curMonth = m; curYear = y; spanStart = day.x;
          }
        });
        if (curMonth >= 0) monthSpans.push({ month: curMonth, year: curYear, startX: spanStart, endX: width });

        // Draw month spans (top row)
        monthSpans.forEach((ms, i) => {
          const spanW = ms.endX - ms.startX;
          if (i % 2 === 1) colGroup.appendChild(mkRect(ms.startX, 0, spanW, topH, 'var(--stencil-item-hover)'));
          if (ms.startX > oX) colGroup.appendChild(mkLine(ms.startX, 0, ms.startX, height, '0.5'));
          const top = relative ? (spanW >= 44 ? `Week ${ms.month + 1}` : `W${ms.month + 1}`) : `${MONTHS_SHORT[ms.month]} ${ms.year}`;
          colGroup.appendChild(mkText(ms.startX + spanW / 2, topH / 2, top, '11', '700', 'var(--text-primary)'));
        });

        // Weekend column highlight across ALL rows (header + tasks). The 2-day weekend
        // block runs from weekendStartDay (6=Sat → Sat–Sun; 5=Fri → Fri–Sat). A relative plan has no weekdays.
        if (!relative) days.forEach((day) => {
          const dow = day.date.getDay();
          const isWeekend = dow === weekendStartDay || dow === (weekendStartDay + 1) % 7;
          if (isWeekend) colGroup.appendChild(mkRect(day.x, topH, colW, height - topH, 'var(--stencil-item-hover)'));
        });

        // Draw day labels (bottom row)
        days.forEach((day, i) => {
          if (i > 0) colGroup.appendChild(mkLine(day.x, topH, day.x, height, '0.3'));
          const label = relative ? (colW > 40 ? `Day ${i + 1}` : String(i + 1))
            : colW > 40 ? `${DAYS_SHORT[day.date.getDay()]} ${day.date.getDate()}`
            : colW > 28 ? `${DAYS_SHORT[day.date.getDay()].charAt(0)} ${day.date.getDate()}`
            : String(day.date.getDate());
          colGroup.appendChild(mkText(day.x + colW / 2, topH + botH / 2, label, '9', '500', 'var(--text-secondary)'));
        });
      } else if (viewMode === 'week') {
        // Top row: months that span across weeks
        // Bottom row: week start dates ("3 Apr") OR week numbers ("W14") per showWeekNumber
        const weeks = [];
        const d = new Date(start);
        for (let i = 0; i < numPeriods; i++) {
          weeks.push({ start: new Date(d), x: oX + i * colW });
          d.setDate(d.getDate() + 7);
        }

        // Week number counted from the week containing Jan 1 of that date's year,
        // relative to the configured first-day-of-week (so it tracks weekStartDay).
        const weekNumberFor = (wd) => {
          const jan1 = new Date(wd.getFullYear(), 0, 1);
          const firstWeekStart = new Date(jan1);
          firstWeekStart.setDate(jan1.getDate() - ((jan1.getDay() - weekStartDay + 7) % 7));
          return Math.floor(Math.round((wd - firstWeekStart) / 86400000) / 7) + 1;
        };

        // Group weeks by month for top row
        const monthSpans = [];
        let curMonth = -1, curYear = -1, spanStart = oX;
        weeks.forEach((w) => {
          const m = w.start.getMonth();
          const y = w.start.getFullYear();
          if (m !== curMonth || y !== curYear) {
            if (curMonth >= 0) monthSpans.push({ month: curMonth, year: curYear, startX: spanStart, endX: w.x });
            curMonth = m; curYear = y; spanStart = w.x;
          }
        });
        if (curMonth >= 0) monthSpans.push({ month: curMonth, year: curYear, startX: spanStart, endX: width });

        // Draw month spans (top row). A relative axis (1.30.0) shows each week's days there instead ("Days 1-7").
        if (relative) weeks.forEach((w, i) => {
          if (i > 0) colGroup.appendChild(mkLine(w.x, 0, w.x, topH, '0.3'));
          const days = colW >= 56 ? `Days ${i * 7 + 1}-${i * 7 + 7}` : colW >= 34 ? `${i * 7 + 1}-${i * 7 + 7}` : '';
          if (days) colGroup.appendChild(mkText(w.x + colW / 2, topH / 2, days, '10', '600', 'var(--text-primary)'));
        });
        else monthSpans.forEach((ms, i) => {
          const spanW = ms.endX - ms.startX;
          if (i % 2 === 1) colGroup.appendChild(mkRect(ms.startX, 0, spanW, topH, 'var(--stencil-item-hover)'));
          if (ms.startX > oX) colGroup.appendChild(mkLine(ms.startX, 0, ms.startX, height, '0.5'));
          colGroup.appendChild(mkText(ms.startX + spanW / 2, topH / 2, `${MONTHS_SHORT[ms.month]} ${ms.year}`, '11', '700', 'var(--text-primary)'));
        });

        // Draw week labels (bottom row)
        weeks.forEach((w, i) => {
          if (i % 2 === 1) colGroup.appendChild(mkRect(w.x, topH, colW, botH, 'var(--stencil-item-hover)'));
          if (i > 0) colGroup.appendChild(mkLine(w.x, topH, w.x, height, '0.3'));
          const wkLabel = relative ? (colW >= 48 ? `Week ${i + 1}` : `W${i + 1}`)
            : showWeekNumber
            ? `W${weekNumberFor(w.start)}`
            : `${w.start.getDate()} ${MONTHS_SHORT[w.start.getMonth()]}`;
          colGroup.appendChild(mkText(w.x + colW / 2, topH + botH / 2,
            wkLabel, '10', '500', 'var(--text-secondary)'));
        });
      } else {
        // Month view: top row = years, bottom row = month names
        const months = [];
        const d = new Date(start);
        for (let i = 0; i < numPeriods; i++) {
          months.push({ month: d.getMonth(), year: d.getFullYear(), x: oX + i * colW });
          d.setMonth(d.getMonth() + 1);
        }

        // Group months by year for top row
        const yearSpans = [];
        let curYear2 = -1, spanStart2 = oX;
        months.forEach((m) => {
          if (m.year !== curYear2) {
            if (curYear2 >= 0) yearSpans.push({ year: curYear2, startX: spanStart2, endX: m.x });
            curYear2 = m.year; spanStart2 = m.x;
          }
        });
        if (curYear2 >= 0) yearSpans.push({ year: curYear2, startX: spanStart2, endX: width });

        // Draw year spans (top row)
        yearSpans.forEach((ys, i) => {
          const spanW = ys.endX - ys.startX;
          if (i % 2 === 1) colGroup.appendChild(mkRect(ys.startX, 0, spanW, topH, 'var(--stencil-item-hover)'));
          if (ys.startX > oX) colGroup.appendChild(mkLine(ys.startX, 0, ys.startX, height, '0.5'));
          // A relative axis (1.30.0) has no years: the band stays empty.
          if (!relative) colGroup.appendChild(mkText(ys.startX + spanW / 2, topH / 2, String(ys.year), '11', '700', 'var(--text-primary)'));
        });

        // Draw month labels (bottom row)
        months.forEach((m, i) => {
          if (i % 2 === 1) colGroup.appendChild(mkRect(m.x, topH, colW, botH, 'var(--stencil-item-hover)'));
          if (i > 0) colGroup.appendChild(mkLine(m.x, topH, m.x, height, '0.3'));
          colGroup.appendChild(mkText(m.x + colW / 2, topH + botH / 2, relative ? (colW >= 52 ? `Month ${i + 1}` : `M${i + 1}`) : MONTHS_SHORT[m.month], '10', '500', 'var(--text-secondary)'));
        });
      }

      // Bottom border line below dates when there are no rows (empty timeline)
      if (rows.length === 0) {
        colGroup.appendChild(mkLine(0, dateH, width, dateH, '0.5'));
      }

      // ── Task list panel (left side) ──
      if (rows.length > 0) {
        // Task list background
        colGroup.appendChild(mkRect(0, 0, taskListWidth, height, 'var(--bg-surface-raised)'));
        // Divider between task list and timeline
        colGroup.appendChild(mkLine(taskListWidth, 0, taskListWidth, height, '1'));
        // Title in top row (always)
        colGroup.appendChild(mkText(taskListWidth / 2, topH / 2, model.get('timelineTitle') || 'Tasks', '11', '700', 'var(--text-primary)'));
        // Description: merged bottom-date-row + phase-row area (botH + phaseRowH)
        const desc = model.get('timelineDescription') || '';
        if (desc) {
          const descY = topH + 2;
          const descH = botH + phaseRowH - 4;
          const fo = document.createElementNS(SVG_NS, 'foreignObject');
          fo.setAttribute('x', '6');
          fo.setAttribute('y', String(descY));
          fo.setAttribute('width', String(taskListWidth - 12));
          fo.setAttribute('height', String(descH));
          fo.setAttribute('pointer-events', 'none');
          const div = document.createElementNS('http://www.w3.org/1999/xhtml', 'div');
          div.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
          div.style.cssText = `font-size:9px;font-family:system-ui,-apple-system,sans-serif;color:var(--text-secondary);line-height:1.3;overflow:hidden;text-align:left;word-break:break-word;white-space:pre-wrap;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;`;
          div.textContent = desc;
          fo.appendChild(div);
          colGroup.appendChild(fo);
        }
        // Horizontal header lines
        colGroup.appendChild(mkLine(0, topH, taskListWidth, topH, '0.3'));   // title / description separator (task list only)
        colGroup.appendChild(mkLine(taskListWidth, dateH, width, dateH, '0.3')); // dates/phase separator (timeline area only)
        colGroup.appendChild(mkLine(0, headerH, width, headerH, '0.5'));      // header/task-rows separator

        // ── Project Summary overview lane ──────────────────────────────────────────────────────────────────
        // A READ-ONLY condensation of the whole plan into ONE row: every group summary bar, milestone diamond,
        // and day-marker triangle for this timeline, drawn at their date columns. For a big Gantt it's a single
        // glance at the shape of the project. Purely derived SVG (no cells) → never selectable / draggable.
        if (summaryH) {
          const bandTop = dateH + phaseRowH;            // sits below the dates, above the first task row
          const groupsArr = (model.get('groups')) || [];
          colGroup.appendChild(mkRect(oX, bandTop, width - oX, summaryH, 'var(--stencil-item-hover)'));
          colGroup.appendChild(mkLine(0, bandTop, width, bandTop, '0.4'));   // separator above the lane
          const sumLabel = document.createElementNS(SVG_NS, 'text');
          sumLabel.setAttribute('x', '12'); sumLabel.setAttribute('y', String(bandTop + summaryH / 2));
          sumLabel.setAttribute('text-anchor', 'start'); sumLabel.setAttribute('dominant-baseline', 'central');
          sumLabel.setAttribute('font-size', '10'); sumLabel.setAttribute('font-weight', '700');
          sumLabel.setAttribute('font-family', 'system-ui, -apple-system, sans-serif');
          sumLabel.setAttribute('fill', 'var(--text-secondary)'); sumLabel.setAttribute('pointer-events', 'none');
          sumLabel.textContent = 'Timeline Summary'; colGroup.appendChild(sumLabel);
          const inGrid = (lx) => lx != null && lx >= oX - 0.5 && lx <= width + 0.5;
          const mkGlyph = (d, fill) => { const p = document.createElementNS(SVG_NS, 'path'); p.setAttribute('d', d); p.setAttribute('fill', fill); p.setAttribute('pointer-events', 'none'); return p; };
          // Milestones (amber diamond) + day markers (red triangle) share the TOP subrow (issue 3) — events read as the
          // headline of the summary, with the group spans stacked beneath them.
          const my = bandTop + 9;
          const g = model.graph;
          if (g) {
            for (const e of g.getElements()) {
              const t = e.get('type');
              if (t !== 'sf.GanttMilestone' && t !== 'sf.GanttMarker') continue;
              if (ganttTimelineFor(e) !== model) continue;
              const mx = dateToLocalX(model, t === 'sf.GanttMilestone' ? e.get('milestoneDate') : e.get('markerDate'));
              if (!inGrid(mx)) continue;
              if (t === 'sf.GanttMilestone') colGroup.appendChild(mkGlyph(`M ${mx} ${my - 6} L ${mx + 6} ${my} L ${mx} ${my + 6} L ${mx - 6} ${my} Z`, 'var(--brand-amber-line, #F6B355)'));
              else colGroup.appendChild(mkGlyph(`M ${mx - 6} ${my + 6} L ${mx + 6} ${my + 6} L ${mx} ${my - 6} Z`, 'var(--brand-red, #DA4E55)'));
              const lbl = e.attr('label/text');
              if (lbl) colGroup.appendChild(mkText(mx, my + 14, lbl, '9', '500', 'var(--text-secondary)'));   // issue 10: lane label
            }
          }
          // Each GROUP gets its OWN SUBROW (issue 2) below the marker row, so overlapping group spans never collide — a
          // read-only copy of its derived span + progress (`ganttGroupSummary`, the same source as the group rows).
          const gBase = bandTop + GANTT_SUMMARY_MARKER_H;
          groupsArr.forEach((grp, gi) => {
            const sum = ganttGroupSummary(model, grp.id);
            if (!sum) return;
            const x0 = Math.max(sum.x0, oX), x1 = Math.min(sum.x1, width);
            if (x1 <= x0) return;
            const gy = gBase + gi * GANTT_SUMMARY_GROUP_H + GANTT_SUMMARY_GROUP_H / 2;
            const col = grp.color || 'var(--gantt-phase-fill, #2A2D32)';
            const track = mkRect(x0, gy - 4, x1 - x0, 8, col);
            track.setAttribute('rx', '2'); track.setAttribute('opacity', '0.25'); colGroup.appendChild(track);
            const fillW = Math.round((x1 - x0) * sum.progress / 100);
            if (fillW > 0) { const fill = mkRect(x0, gy - 4, fillW, 8, col); fill.setAttribute('rx', '2'); colGroup.appendChild(fill); }
            // Group NAME at the bar's left edge (item 1) — OUTLINED (theme text fill + canvas-bg stroke via
            // paint-order) so it stays legible on any fill, in either theme, whether the bar is empty or completed.
            if (grp.label) {
              const t = document.createElementNS(SVG_NS, 'text');
              t.setAttribute('x', String(x0 + 5)); t.setAttribute('y', String(gy));
              t.setAttribute('text-anchor', 'start'); t.setAttribute('dominant-baseline', 'central');
              t.setAttribute('font-size', '9'); t.setAttribute('font-weight', '700');
              t.setAttribute('font-family', 'system-ui, -apple-system, sans-serif');
              t.setAttribute('fill', 'var(--text-primary)'); t.setAttribute('stroke', 'var(--bg-canvas, #1A1A1A)');
              t.setAttribute('stroke-width', '2.5'); t.setAttribute('paint-order', 'stroke');
              t.setAttribute('pointer-events', 'none'); t.textContent = grp.label;
              colGroup.appendChild(t);
            }
          });
        }

        // Row backgrounds + alternating stripes for timeline area
        rows.forEach((task, i) => {
          const rowY = task.rowY;
          // Alternating row stripe across full width
          if (i % 2 === 1) colGroup.appendChild(mkRect(0, rowY, width, rowHeight, 'var(--stencil-item-hover)'));
          // Separator line
          colGroup.appendChild(mkLine(0, rowY, width, rowY, '0.3'));

          if (task.type === 'group') {
            // Group row: color indicator + bold label
            if (task.color) {
              const indicator = document.createElementNS(SVG_NS, 'rect');
              indicator.setAttribute('x', '8');
              indicator.setAttribute('y', String(rowY + rowHeight / 2 - 5));
              indicator.setAttribute('width', '3');
              indicator.setAttribute('height', '10');
              indicator.setAttribute('rx', '1');
              indicator.setAttribute('fill', task.color);
              indicator.setAttribute('pointer-events', 'none');
              colGroup.appendChild(indicator);
            }

            const groupLabel = document.createElementNS(SVG_NS, 'text');
            groupLabel.setAttribute('x', task.color ? '16' : '8');
            groupLabel.setAttribute('y', String(rowY + rowHeight / 2));
            groupLabel.setAttribute('text-anchor', 'start');
            groupLabel.setAttribute('dominant-baseline', 'central');
            groupLabel.setAttribute('font-size', '11');
            groupLabel.setAttribute('font-weight', '700');
            groupLabel.setAttribute('font-family', 'system-ui, -apple-system, sans-serif');
            groupLabel.setAttribute('fill', 'var(--text-primary)');
            groupLabel.setAttribute('pointer-events', 'none');
            groupLabel.textContent = task.label || 'Group';
            colGroup.appendChild(groupLabel);

            // Auto summary/progress bar (Phase 6, item 5): the group row draws a bar spanning all its tasks
            // (min start → max end), filled by the duration-weighted % done, group-coloured — no separate shape
            // needed. Derived live from the member bars' dates/progress.
            const sum = ganttGroupSummary(model, task.groupId);
            if (sum) {
              const bx0 = Math.max(sum.x0, taskListWidth);
              const bx1 = Math.min(sum.x1, width);
              if (bx1 > bx0) {
                const barH = 10, by = rowY + rowHeight / 2 - barH / 2;
                const col = task.color || 'var(--gantt-phase-fill, #2A2D32)';
                const track = mkRect(bx0, by, bx1 - bx0, barH, col);
                track.setAttribute('rx', '3'); track.setAttribute('opacity', '0.22'); colGroup.appendChild(track);
                // The fill and the percentage follow View > Task Progress, as each bar's do (1.30.0: a plan with progress
                // hidden still showed "0%" on every group row).
                const showProgress = model.get('showProgress') !== false;
                const fillW = showProgress ? Math.round((bx1 - bx0) * sum.progress / 100) : 0;
                if (fillW > 0) { const fill = mkRect(bx0, by, fillW, barH, col); fill.setAttribute('rx', '3'); colGroup.appendChild(fill); }
                if (showProgress && bx1 + 34 < width) colGroup.appendChild(mkText(bx1 + 18, rowY + rowHeight / 2, `${sum.progress}%`, '10', '600', 'var(--text-secondary)'));
              }
            }
          } else {
            // Task row: indented text with optional color dot
            const indent = task.groupId ? 32 : 12;

            if (task.color) {
              const dot = document.createElementNS(SVG_NS, 'circle');
              dot.setAttribute('cx', String(indent));
              dot.setAttribute('cy', String(rowY + rowHeight / 2));
              dot.setAttribute('r', '3');
              dot.setAttribute('fill', task.color || 'var(--color-primary)');
              dot.setAttribute('pointer-events', 'none');
              colGroup.appendChild(dot);
            }

            const taskLabel = document.createElementNS(SVG_NS, 'text');
            taskLabel.setAttribute('x', String(task.color ? indent + 8 : indent));
            taskLabel.setAttribute('y', String(rowY + rowHeight / 2));
            taskLabel.setAttribute('text-anchor', 'start');
            taskLabel.setAttribute('dominant-baseline', 'central');
            taskLabel.setAttribute('font-size', '11');
            taskLabel.setAttribute('font-weight', '400');
            taskLabel.setAttribute('font-family', 'system-ui, -apple-system, sans-serif');
            taskLabel.setAttribute('fill', 'var(--text-secondary)');
            taskLabel.setAttribute('pointer-events', 'none');
            taskLabel.textContent = task.label || 'Task';
            colGroup.appendChild(taskLabel);
          }
        });
      }

      // ── Event lines: the timeline's today line + a dotted FULL-HEIGHT line at each marker / milestone, so an
      //    event reads across the whole timeline (down through the bars), not just where its glyph sits. ──
      const evtLine = (lx, color, dash) => {
        if (lx == null || lx < taskListWidth - 0.5 || lx > width + 0.5) return;
        const ln = document.createElementNS(SVG_NS, 'line');
        ln.setAttribute('x1', lx); ln.setAttribute('y1', 0); ln.setAttribute('x2', lx); ln.setAttribute('y2', height);
        ln.setAttribute('stroke', color); ln.setAttribute('stroke-width', '1.5');
        ln.setAttribute('stroke-dasharray', dash); ln.setAttribute('stroke-opacity', '0.8');
        ln.setAttribute('pointer-events', 'none');
        colGroup.appendChild(ln);
      };
      if (model.get('todayDate')) evtLine(dateToLocalX(model, model.get('todayDate')), 'var(--brand-red, #DA4E55)', '4 3');
      const graph = model.graph;
      if (graph) {
        for (const e of graph.getElements()) {
          const t = e.get('type');
          if (t === 'sf.GanttMarker') { if (ganttTimelineFor(e) === model) evtLine(dateToLocalX(model, e.get('markerDate')), 'var(--brand-red, #DA4E55)', '2 3'); }
          else if (t === 'sf.GanttMilestone') { if (ganttTimelineFor(e) === model) evtLine(dateToLocalX(model, e.get('milestoneDate')), 'var(--brand-amber-line, #F6B355)', '2 3'); }
        }
      }
    },
  });

  // --- GanttGroup ---
  // Summary / parent task bar with bracket indicators on either end.
  // Visually a darker bar with small downward prongs at each end.
  joint.dia.Element.define(
    'sf.GanttGroup',
    {
      size: { width: 360, height: 24 },
      z: 1000,
      groupId: null,   // Phase 6: when set to a timeline group's id, x+width AUTO-SPAN that group's tasks
      attrs: {
        body: {
          width: 'calc(w)',
          height: 8,
          y: 0,
          fill: 'var(--gantt-phase-fill, #2A2D32)',
          stroke: 'none',
        },
        leftProng: {
          d: 'M 0 0 L 0 8 L 6 0',
          fill: 'var(--gantt-phase-fill, #2A2D32)',
          stroke: 'none',
        },
        rightProng: {
          d: 'M 0 0 L 0 8 L -6 0',
          fill: 'var(--gantt-phase-fill, #2A2D32)',
          stroke: 'none',
          transform: 'translate(calc(w), 0)',
        },
        label: {
          x: 4,
          y: 16,
          textAnchor: 'start',
          textVerticalAnchor: 'top',
          fontSize: 11,
          fontWeight: 700,
          fontFamily: 'system-ui, -apple-system, sans-serif',
          fill: 'var(--text-primary)',
          text: 'Phase',
        },
      },
      ports: {
        groups: {
          left: {
            position: { name: 'left' },
            attrs: { circle: { r: 4, magnet: true, fill: '#2A2D32', stroke: '#FFFFFF', strokeWidth: 1.5 } },
            markup: [{ tagName: 'circle', selector: 'circle' }],
          },
          right: {
            position: { name: 'right' },
            attrs: { circle: { r: 4, magnet: true, fill: '#2A2D32', stroke: '#FFFFFF', strokeWidth: 1.5 } },
            markup: [{ tagName: 'circle', selector: 'circle' }],
          },
        },
        items: [
          { id: 'port-left', group: 'left' },
          { id: 'port-right', group: 'right' },
        ],
      },
    },
    {
      markup: [
        { tagName: 'rect', selector: 'body' },
        { tagName: 'path', selector: 'leftProng' },
        { tagName: 'path', selector: 'rightProng' },
        { tagName: 'text', selector: 'label' },
      ],
    }
  );

  // Custom view for GanttGroup — when `groupId` links it to a timeline group, x+width AUTO-SPAN that group's
  // tasks. Re-derives on any member's dates/membership change, on add/remove, and snaps x/width back after a
  // user drag/resize that ISN'T our own {gantt:true} layout move (so it reads as x-locked but Y-free, like a
  // derived bar). An UNLINKED group (no groupId) is freely manual (back-compat).
  joint.shapes.sf.GanttGroupView = joint.dia.ElementView.extend({
    initialize() {
      joint.dia.ElementView.prototype.initialize.apply(this, arguments);
      const reSpan = () => { if (this.model.get('groupId')) applyGanttGroupGeometry(this.model); };
      this.listenTo(this.model, 'change:groupId', reSpan);
      this.listenTo(this.model, 'change:position change:size', (m, val, opt) => { if (!(opt && opt.gantt)) reSpan(); });
      if (this.model.graph) {
        this.listenTo(this.model.graph, 'add remove change:startDate change:endDate change:groupId', (cell) => {
          if (cell && cell.get && cell.get('type') === 'sf.GanttTask') reSpan();
        });
      }
      this.listenTo(this.model, 'change:position change:size change:groupId', () => this._clipToAxis());
    },
    update() {
      joint.dia.ElementView.prototype.update.apply(this, arguments);
      this._clipToAxis();
    },
    // A linked phase spans its tasks, so a task dated before the axis took it over the row names too: cut it at the edge
    // and start its label there. An unlinked phase sits where its author put it and is left alone.
    _clipToAxis() {
      const linked = !!this.model.get('groupId');
      const cut = clipViewToAxis(this, linked ? undefined : 0);
      const labelEl = this.el.querySelector('[joint-selector="label"]');
      const labelX = this.model.attr('label/x') ?? 4;
      if (labelEl) labelEl.setAttribute('x', String(cut && cut < this.model.size().width ? cut + 4 : labelX));
    },
  });

}
