// Gantt-chart property renderers (CLEANUP S2, slice 10) — renderGanttTask/Milestone/Marker/Timeline/GroupProps
// plus the timeline task editors renderTimelineTaskEditor / renderBarTaskEditor (the anchored predecessor-link +
// bar CRUD). Build via widgets + finishStandardProps (render-core) + the gantt-layout helpers, reading graph +
// the panel DOM refs + the showProperties dispatch via prctx (add/delete/reorder re-render the panel); never
// imports the facade. The showProperties() dispatch imports the five render*Props back.
import * as history from '../history.js?v=1.30.0';
import { asUndoBatch, prctx } from './context.js?v=1.30.0';
import { applyGanttGeometry, applyGanttGroupGeometry, ganttAxisOf, ganttRowLayout, ganttTaskListWidth, ganttTimelineFor, growTimelineToFitDates, orderToY, resequenceGanttOrders, timelineBars } from '../gantt-layout.js?v=1.30.0';
import { axisEndDate, isRelativeAxis, localISODate, periodsThrough, relativeDay, relativeDayISO, relativeEndDay, repeatLabel } from '../gantt-scale.js?v=1.30.0';
import { finishStandardProps } from './render-core.js?v=1.30.0';
import { addCloneBtn, addColor, addDate, field, addDeleteBtn, addNumber, addNumberWithSuffix, addOrderButtons, addSegmented, addSelect, addText, addTextarea, getActiveCell, section, toHex, typingBatch, wireColorSwatchDrag } from './widgets.js?v=1.30.0';

// A Schedule date typed in the inspector: set it, then grow the timeline to cover it (past either end), as a drag past
// the right edge does. One undo step with the date (review L5). Left growth reaches only the date typed here (a Start,
// a milestone or marker date), never another element's. `after` runs once the write is done.
// A bar, milestone or marker on an hour-view timeline (1.29.0) edits a time as well as a date.
const timeOpts = (cell) => ({ time: ganttTimelineFor(cell)?.get('viewMode') === 'hour' });
const setGanttDate = (cell, prop, after) => asUndoBatch((v) => {
  cell.set(prop, v);
  const tl = ganttTimelineFor(cell);
  if (tl) growTimelineToFitDates(tl, { leftTo: prop === 'endDate' ? null : v });
  after?.();
});

/** True when the cell's timeline counts days from its start (1.30.0, gantt-scale.js isRelativeAxis). */
const onRelativeAxis = (cell) => { const t = ganttAxisOf(cell); return !!t && isRelativeAxis(t); };
/** A day field for a relative axis: the day number a date falls on, and typing one writes the date (the dates stay the
 *  record). `end` reads and writes a bar's `endDate`, an edge, so the field shows the bar's LAST day. Returns the same
 *  { input, set } handle as addDate, so a drag updates it live. */
function addRelativeDay(parent, label, cell, prop, { end = false, after } = {}) {
  const f = field(parent, label);
  const input = document.createElement('input');
  input.type = 'number'; input.className = 'df-properties__input'; input.min = '1'; input.step = '1';
  const show = (iso) => {
    const t = ganttAxisOf(cell);
    const n = t ? (end ? relativeEndDay(t, cell.get('startDate'), iso) : relativeDay(t, iso)) : null;
    return n == null ? '' : String(n);
  };
  input.value = show(cell.get(prop));
  const commit = setGanttDate(cell, prop, after);
  input.addEventListener('change', () => {
    const t = ganttAxisOf(cell), n = Math.round(Number(input.value));
    const iso = t && Number.isFinite(n) && n >= 1 ? relativeDayISO(t, end ? n + 1 : n) : null;
    if (!iso) { input.value = show(cell.get(prop)); return; }
    commit(iso);
  });
  f.appendChild(input);
  return { input, set: (iso) => { input.value = show(iso); } };
}

export function renderGanttTaskProps(cell) {
  // Content
  const content = section(prctx.bodyEl, 'Content');
  addText(content, 'Label', cell.attr('label/text'), v => {
    cell.attr('label/text', v);
    cell.set('taskLabel', v);
    prctx.titleEl.textContent = v || '';
  });
  // Only show progress input if showProgress is enabled
  if (cell.get('showProgress') !== false) {
    addNumber(content, 'Progress (%)', cell.get('progress') ?? 0, v => {
      cell.set('progress', Math.max(0, Math.min(100, v)));
    }, { min: 0, max: 100 });
  }
  // Only show assignee input if showAssignee is enabled. Autocompletes from the assignees already used in THIS
  // diagram (issue 5) via a native <datalist>, so populating people is a couple of keystrokes.
  if (cell.get('showAssignee') !== false) {
    const f = field(content, 'Assignee');
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'df-properties__input';
    input.value = cell.get('assignee') || '';
    input.placeholder = 'Assignee';
    const others = [...new Set((cell.graph?.getElements() || [])
      .filter(e => e.get('type') === 'sf.GanttTask' && e.id !== cell.id)
      .map(e => (e.get('assignee') || '').trim()).filter(Boolean))].sort();
    if (others.length) {
      const dl = document.createElement('datalist');
      dl.id = 'df-assignee-suggestions';
      others.forEach((a) => { const o = document.createElement('option'); o.value = a; dl.appendChild(o); });
      f.appendChild(dl);
      input.setAttribute('list', dl.id);
    }
    // One undo step per typing run (asUndoBatch per `input` event was one per keystroke - review J2-7).
    const typing = typingBatch();
    input.addEventListener('input', () => { typing.touch(); cell.set('assignee', input.value); cell.attr('assigneeLabel/text', input.value); });
    input.addEventListener('blur', typing.close);
    f.appendChild(input);
  }

  // Schedule — the DATES drive the bar's position + width on the timeline (gantt-scale): editing a date moves the bar
  // to its column. A bar with no dates stays where it's dragged (back-compat). Bind a task to a timeline by dropping
  // it onto one (or by having a single timeline in the diagram).
  const schedule = section(prctx.bodyEl, 'Schedule');
  // Review L8: an End typed before its Start is saved as typed (fix either field next), but both fields say so.
  const flagSpan = () => {
    const s = cell.get('startDate'), e = cell.get('endDate');
    const bad = !!(s && e && e < s);
    for (const h of [startHandle, endHandle]) {
      // Its own class: addDate's 400 ms reject flash removes --invalid, which wiped this outline on one typo.
      h.input.classList.toggle('df-properties__input--span-invalid', bad);
      if (bad) { h.input.setAttribute('aria-invalid', 'true'); h.input.title = 'End is before Start'; }
      else { h.input.removeAttribute('aria-invalid'); h.input.removeAttribute('title'); }
    }
  };
  // On a relative axis (1.30.0) the fields take day numbers: Start day and the last day the bar covers.
  const relative = onRelativeAxis(cell);
  const startHandle = relative ? addRelativeDay(schedule, 'Start day', cell, 'startDate', { after: () => flagSpan() })
    : addDate(schedule, 'Start Date', cell.get('startDate') || '', setGanttDate(cell, 'startDate', flagSpan), timeOpts(cell));
  const endHandle = relative ? addRelativeDay(schedule, 'End day', cell, 'endDate', { end: true, after: () => flagSpan() })
    : addDate(schedule, 'End Date', cell.get('endDate') || '', setGanttDate(cell, 'endDate', flagSpan), timeOpts(cell));
  flagSpan();
  prctx.bindLiveGanttDates(cell, [{ prop: 'startDate', handle: startHandle }, { prop: 'endDate', handle: endHandle }]);   // item 1: reflect drag/resize live (on mouse-up)
  renderGanttRepeat(schedule, cell);

  // Appearance — canonical: Fill → Border → typography → custom features
  const appearance = section(prctx.bodyEl, 'Appearance');
  addColor(appearance, 'Fill', cell.attr('body/fill') || 'var(--node-bg)', v => {
    cell.attr('body/fill', v);
  });
  addColor(appearance, 'Border', cell.attr('body/stroke') || 'var(--node-border)', v => {
    cell.attr('body/stroke', v);
  });
  addColor(appearance, 'Label color', cell.get('userTextColor') || cell.attr('label/fill') || '#FFFFFF', v => {
    cell.set('userTextColor', v);
    cell.attr('label/fill', v);
    cell.attr('percentLabel/fill', v);
    cell.attr('assigneeLabel/fill', v);
  }, { defaultValue: '#FFFFFF' });
  addColor(appearance, 'Completion bar', cell.attr('progressBar/fill') || '#1D73C9', v => {
    cell.attr('progressBar/fill', v);
    cell.set('colorManual', true);   // manual colour → stops following the group (issue 6)
  }, { defaultValue: '#1D73C9' });

  finishStandardProps(cell, { sizeMode: 'pair', autoSize: true });
}

// Repeat (1.29.0, the latency timeline's scheduled runs): the bar's dates are the first run; later runs are drawn to
// the timeline's right edge. Every N minutes, optionally within a daily window and on chosen weekdays - the cadences
// Data 360 offers (a 15-minute batch, an hourly rapid publish 06:00-22:00 on weekdays, a daily ruleset).
const REPEAT_EVERY = [[15, '15 minutes'], [30, '30 minutes'], [60, '1 hour'], [240, '4 hours'], [360, '6 hours'], [720, '12 hours'], [1440, '1 day'], [10080, '1 week']];
const REPEAT_DAYS = Object.assign(Object.create(null), { all: null, weekdays: [1, 2, 3, 4, 5], weekend: [0, 6] });
function renderGanttRepeat(parent, cell) {
  const rep = cell.get('repeat') || null;
  const every = Number(rep?.every) || 0;
  const opts = [{ value: '', label: 'Does not repeat' }, ...REPEAT_EVERY.map(([m, l]) => ({ value: String(m), label: `Every ${l}` }))];
  if (every && !REPEAT_EVERY.some(([m]) => m === every)) opts.push({ value: String(every), label: repeatLabel({ every }) });
  const write = (next) => { cell.set('repeat', next && Number(next.every) >= 5 ? next : null); prctx.showProperties(cell); };
  addSelect(parent, 'Repeat', every ? String(every) : '', opts, (v) => write(v ? { ...(rep || {}), every: Number(v) } : null));
  if (!every) return;
  // A daily window, "06:00-22:00" (blank = all day). Committed only when it reads as one; anything else is left alone.
  addText(parent, 'Between', rep.from && rep.to ? `${rep.from}-${rep.to}` : '', (v) => {
    const t = String(v || '').trim();
    if (!t) { const { from, to, ...rest } = rep; cell.set('repeat', rest); return; }
    const m = /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/.exec(t);
    if (!m || +m[1] > 23 || +m[3] > 23 || +m[2] > 59 || +m[4] > 59) return;
    const p2 = (n) => String(n).padStart(2, '0');
    cell.set('repeat', { ...cell.get('repeat'), from: `${p2(+m[1])}:${m[2]}`, to: `${p2(+m[3])}:${m[4]}` });
  }, cell, { placeholder: 'All day, or 06:00-22:00' });
  const days = Array.isArray(rep.days) ? [...rep.days].map(Number).sort().join(',') : '';
  const key = !days || days === '0,1,2,3,4,5,6' ? 'all' : days === '1,2,3,4,5' ? 'weekdays' : days === '0,6' ? 'weekend' : 'custom';
  const dayOpts = [{ value: 'all', label: 'Every day' }, { value: 'weekdays', label: 'Monday to Friday' }, { value: 'weekend', label: 'Saturday and Sunday' }];
  if (key === 'custom') dayOpts.push({ value: 'custom', label: repeatLabel({ every: 5, days: rep.days }).replace(/^every 5 min, /, '') });
  addSelect(parent, 'Days', key, dayOpts, (v) => {
    if (v === 'custom') return;
    const { days: _d, ...rest } = cell.get('repeat') || {};
    write(REPEAT_DAYS[v] ? { ...rest, days: REPEAT_DAYS[v] } : rest);
  });
}

export function renderGanttMilestoneProps(cell) {
  // Content
  const content = section(prctx.bodyEl, 'Content');
  addText(content, 'Label', cell.attr('label/text'), v => {
    cell.attr('label/text', v);
    prctx.titleEl.textContent = v || '';
  });
  prctx.bindLiveGanttDates(cell, [{ prop: 'milestoneDate', handle: onRelativeAxis(cell) ? addRelativeDay(content, 'Day', cell, 'milestoneDate')
    : addDate(content, 'Date', cell.get('milestoneDate') || '', setGanttDate(cell, 'milestoneDate'), timeOpts(cell)) }]);   // item 1: live on drag

  // Appearance
  const appearance = section(prctx.bodyEl, 'Appearance');
  addColor(appearance, 'Fill', cell.attr('body/fill') || '#F6B355', v => cell.attr('body/fill', v), { defaultValue: '#F6B355' });
  addColor(appearance, 'Border', cell.attr('body/stroke') || '#D4942A', v => cell.attr('body/stroke', v), { defaultValue: '#D4942A' });
  addColor(appearance, 'Label color', cell.attr('label/fill'), v => cell.attr('label/fill', v));

  finishStandardProps(cell, { sizeMode: 'square', squareLabel: 'Size' });
}

export function renderGanttMarkerProps(cell) {
  // Content
  const content = section(prctx.bodyEl, 'Content');
  addText(content, 'Label', cell.attr('label/text'), v => {
    cell.attr('label/text', v);
    prctx.titleEl.textContent = v || '';
  });
  // Phase 6: a date snaps the triangle to that column (data-first, like a milestone). Blank = free manual position.
  prctx.bindLiveGanttDates(cell, [{ prop: 'markerDate', handle: onRelativeAxis(cell) ? addRelativeDay(content, 'Day', cell, 'markerDate')
    : addDate(content, 'Date', cell.get('markerDate') || '', setGanttDate(cell, 'markerDate'), timeOpts(cell)) }]);   // item 1: live on drag

  // Direction toggle
  const dirRow = document.createElement('div');
  dirRow.className = 'df-prop-pair';
  const isDown = cell.get('pointDown') === true;

  const upBtn = document.createElement('button');
  upBtn.className = 'df-properties__btn df-properties__btn--order';
  upBtn.innerHTML = `<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor"><polygon points="8,2 14,14 2,14"/></svg> Point Up`;

  const downBtn = document.createElement('button');
  downBtn.className = 'df-properties__btn df-properties__btn--order';
  downBtn.innerHTML = `<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor"><polygon points="2,2 14,2 8,14"/></svg> Point Down`;

  // Issue 4: the ACTIVE direction follows the primary brand colour (blue in light, red in dark) — the SVG triangle
  // inherits via currentColor, so the selected button + its arrow read as brand; the inactive one stays muted.
  const applyDirStyle = (down) => {
    upBtn.style.color = down ? '' : 'var(--color-primary)';
    upBtn.style.borderColor = down ? '' : 'var(--color-primary)';
    upBtn.style.opacity = down ? '0.55' : '1';
    downBtn.style.color = down ? 'var(--color-primary)' : '';
    downBtn.style.borderColor = down ? 'var(--color-primary)' : '';
    downBtn.style.opacity = down ? '1' : '0.55';
  };
  applyDirStyle(isDown);
  // One batch per click: four separate writes were four undo steps, and the first undo flipped `pointDown` back while
  // the triangle still pointed the new way (review J2-7).
  upBtn.addEventListener('click', asUndoBatch(() => {
    cell.set('pointDown', false);
    cell.attr('body/refPoints', '0,1 0.5,0 1,1');
    cell.attr('label/y', 'calc(h + 4)');
    cell.attr('label/textVerticalAnchor', 'top');
    applyDirStyle(false);
  }));
  downBtn.addEventListener('click', asUndoBatch(() => {
    cell.set('pointDown', true);
    cell.attr('body/refPoints', '0,0 1,0 0.5,1');
    cell.attr('label/y', -4);
    cell.attr('label/textVerticalAnchor', 'bottom');
    applyDirStyle(true);
  }));

  dirRow.appendChild(upBtn);
  dirRow.appendChild(downBtn);
  content.appendChild(dirRow);

  // Appearance
  const appearance = section(prctx.bodyEl, 'Appearance');
  addColor(appearance, 'Fill', cell.attr('body/fill') || '#DA4E55', v => cell.attr('body/fill', v), { defaultValue: '#DA4E55' });
  addColor(appearance, 'Border', cell.attr('body/stroke') || '#B03A40', v => cell.attr('body/stroke', v), { defaultValue: '#B03A40' });
  addColor(appearance, 'Label color', cell.attr('label/fill'), v => cell.attr('label/fill', v));

  // Size & Order
  const size = section(prctx.bodyEl, 'Size & Order');
  addNumber(size, 'Size', cell.size().width, v => cell.resize(v, Math.round(v * 0.8)));
  addOrderButtons(size, cell);

  // Delete
  addCloneBtn(prctx.footerEl, cell);
  addDeleteBtn(prctx.footerEl, () => { prctx.graph.removeCells([cell]); prctx.selection.clearSelection(); });
}

export function renderGanttTimelineProps(cell) {
  const viewMode = cell.get('viewMode') || 'week';
  const periodLabel = viewMode === 'hour' ? 'hours' : viewMode === 'day' ? 'days' : viewMode === 'week' ? 'weeks' : 'months';
  // A date or Periods field commits on change, which can fire after this timeline is no longer selected (a blank
  // click clears the selection first). Re-render only while it is, or the panel re-opened empty (review J1-6).
  const rerender = () => { if (getActiveCell() === cell) prctx.showProperties(cell); };

  // Title & Description
  const titleSec = section(prctx.bodyEl, 'Content');
  addText(titleSec, 'Label', cell.get('timelineTitle') || 'Tasks', v => {
    cell.set('timelineTitle', v);
    prctx.titleEl.textContent = v || '';
  });
  addTextarea(titleSec, 'Description', cell.get('timelineDescription') || '', v => {
    cell.set('timelineDescription', v);
  });

  // End Date and Periods follow the columns the view draws: counted from the SNAPPED origin (week -> weekStartDay,
  // month -> the 1st), a partial period rounded up, so the End Date is always on the axis (review L2). The End Date
  // is INCLUSIVE, the last day the axis draws (owner call 2026-10-15), so a Periods edit and an End Date edit
  // round-trip.
  const axisOf = (startStr, periods, relative = !!cell.get('relativeAxis')) => ({ startDate: startStr, numPeriods: periods, viewMode: cell.get('viewMode') || 'week', weekStartDay: cell.get('weekStartDay'), relativeAxis: relative });
  const calcEndDate = (startStr, periods, relative) => axisEndDate(axisOf(startStr, periods, relative)) || '';
  function calcPeriods(startStr, endStr) {
    if (!startStr || !endStr) return null;
    const s = new Date(startStr.slice(0, 10) + 'T00:00:00');   // a start with a time (hour view) counts by its day
    const e = new Date(endStr + 'T00:00:00');
    if (isNaN(s.getTime()) || isNaN(e.getTime()) || e < s) return null;
    const p = periodsThrough(axisOf(startStr), endStr);
    return p == null ? null : Math.max(1, p);
  }

  // Timeline settings
  const content = section(prctx.bodyEl, 'Timeline');

  // Start Date — changing it recalculates end date from periods
  // Each timeline edit below is ONE undo step, End Date included: it was set silently, so an undo reverted the start
  // (or the periods) and left the End Date that went with the change (audit 2026-09-23).
  addDate(content, 'Start Date', cell.get('startDate') || '', v => {
    history.startBatch();
    try {
      cell.set('startDate', v);
      const end = calcEndDate(v, cell.get('numPeriods') || 12);
      if (end) cell.set('endDate', end);
    } finally { history.endBatch(); }
    rerender();
  });

  // Axis (1.30.0; owner, 2026-12-08): dates, or days / weeks / months counted from the Start Date, for a plan with no
  // calendar (an IP or a domain warm-up). The dates stay underneath. In week view the columns then start on the Start
  // Date's weekday, so the End Date moves with them. Not in hour view, which keeps its clock times.
  if (viewMode !== 'hour') {
    const unit = viewMode === 'day' ? 'Day' : viewMode === 'month' ? 'Month' : 'Week';
    addSegmented(content, 'Axis', cell.get('relativeAxis') ? 'relative' : 'dates',
      [{ value: 'dates', label: 'Dates' }, { value: 'relative', label: `${unit} 1, 2, 3` }], (v) => {
        const on = v === 'relative';
        if (!!cell.get('relativeAxis') === on) return;
        history.startBatch();
        try {
          cell.set('relativeAxis', on);
          const end = calcEndDate(cell.get('startDate'), cell.get('numPeriods') || 12, on);
          if (end) cell.set('endDate', end);
          growTimelineToFitDates(cell, { spare: 0 });
        } finally { history.endBatch(); }
        rerender();
      });
  }

  // End Date — changing it recalculates periods and resizes to keep column width constant. The task list width is
  // the view's own (ganttTaskListWidth): the legacy tasks[] test read 0 on every modern timeline, so the column width
  // took in the 200 px panel and a Periods 3 edit drew 13 px columns, or ran the axis backwards (review L2).
  // It stores the last day the axis draws, not the date typed: the 2-period minimum, the 104 maximum and a mid-period
  // date all move it. An End before the Start is refused with the invalid flash (review S4-11).
  addDate(content, 'End Date', cell.get('endDate') || calcEndDate(cell.get('startDate'), cell.get('numPeriods') || 12), v => {
    const start = cell.get('startDate');
    const p = calcPeriods(start, v);
    if (!p && start) return false;
    history.startBatch();
    try {
      if (p) {
        const oldPeriods = cell.get('numPeriods') || 12;
        const taskListW = ganttTaskListWidth(cell);
        const colW = (cell.size().width - taskListW) / oldPeriods;
        const clamped = Math.max(2, Math.min(104, p));
        cell.set('numPeriods', clamped);
        cell.resize(Math.round(taskListW + colW * clamped), cell.size().height);
        cell.set('endDate', calcEndDate(start, clamped) || v);
      } else {
        cell.set('endDate', v);   // no Start yet: nothing to measure from, keep the date as typed
      }
    } finally { history.endBatch(); }
    rerender();
  });

  // Phase 6: Today line — a date draws a full-height dashed line at that column (blank = no line).
  addDate(content, 'Today line', cell.get('todayDate') || '', v => cell.set('todayDate', v), { allowEmpty: true });

  // Periods — number input with non-editable unit suffix
  addNumberWithSuffix(content, 'Periods', cell.get('numPeriods') || 12, periodLabel, v => {
    const clamped = Math.max(2, Math.min(104, v));
    const oldPeriods = cell.get('numPeriods') || 12;
    const taskListW = ganttTaskListWidth(cell);
    const currentWidth = cell.size().width;
    const timelineW = currentWidth - taskListW;
    const colW = timelineW / oldPeriods;
    // Resize timeline to keep period width constant
    const newWidth = Math.round(taskListW + colW * clamped);
    history.startBatch();
    try {
      cell.set('numPeriods', clamped);
      cell.resize(newWidth, cell.size().height);
      const end = calcEndDate(cell.get('startDate'), clamped);
      if (end) cell.set('endDate', end);
    } finally { history.endBatch(); }
    rerender();
  });

  // ── Tasks section ──
  const tasksSec = section(prctx.bodyEl, 'Tasks');
  renderTimelineTaskEditor(tasksSec, cell);

  // Appearance
  const appearance = section(prctx.bodyEl, 'Appearance');
  addColor(appearance, 'Fill', cell.attr('body/fill') || 'var(--bg-surface-raised)', v => {
    cell.attr('body/fill', v);
  });
  addColor(appearance, 'Top row', cell.attr('topRow/fill') || 'var(--node-bg)', v => {
    cell.attr('topRow/fill', v);
  });
  addColor(appearance, 'Border', cell.attr('body/stroke') || 'var(--node-border)', v => {
    cell.attr('body/stroke', v);
    cell.attr('divider/stroke', v);
  });

  finishStandardProps(cell, { sizeMode: 'widthOnly' });
}

export function renderGanttGroupProps(cell) {
  // Content
  const content = section(prctx.bodyEl, 'Content');
  addText(content, 'Label', cell.attr('label/text'), v => {
    cell.attr('label/text', v);
    prctx.titleEl.textContent = v || '';
  });

  // Phase 6: link this summary bar to a timeline GROUP → it auto-spans that group's tasks (x+width derived).
  const tl = ganttTimelineFor(cell);
  const groups = (tl && tl.get('groups')) || [];
  const linkedId = cell.get('groupId') || '';
  const opts = [{ value: '', label: 'None (manual width)' }, ...groups.map(g => ({ value: String(g.id), label: g.label || 'Group' }))];
  addSelect(content, 'Spans group', linkedId, opts, v => {
    cell.set('groupId', v || null);
    if (v) applyGanttGroupGeometry(cell);   // snap to the group's span immediately
    prctx.showProperties(cell);                   // re-render (the Width control hides when linked)
  });

  // Appearance
  const appearance = section(prctx.bodyEl, 'Appearance');
  addColor(appearance, 'Bar color', cell.attr('body/fill') || '#2A2D32', v => {
    cell.attr('body/fill', v);
    cell.attr('leftProng/fill', v);
    cell.attr('rightProng/fill', v);
  }, { defaultValue: '#2A2D32' });
  addColor(appearance, 'Label color', cell.attr('label/fill'), v => cell.attr('label/fill', v));

  // Width is manual only when UNLINKED; a linked group's width spans its tasks (derived).
  finishStandardProps(cell, { sizeMode: 'none', sizeExtras: (s) => {
    if (!cell.get('groupId')) addNumber(s, 'Width', cell.size().width, w => cell.resize(w, cell.size().height));
  } });
}

export function renderTimelineTaskEditor(parent, cell) {
  // Phase 4.6: bars + groups[] are the ONLY model — every timeline reaches here with bars (fresh seed / stencil
  // drop) or gets migrated to bars on load, and an empty timeline still gets the +Task / +Group buttons. The
  // legacy tasks[] editor is gone.
  renderBarTaskEditor(parent, cell);
}

// Phase 4.4/4.5b.2: CRUD the BAR cells (sf.GanttTask) + the timeline's groups[] — both are the source of truth.
// The editor list mirrors the unified ganttRowLayout (group headers interleaved with their bars), so the panel
// (the 4.2 subscription) and the editor agree. A bar is dragged onto a group header to JOIN it; deleting a group
// ORPHANS its bars to ungrouped (never deletes the user's scheduled cells). Group reordering is deferred.
export function renderBarTaskEditor(parent, cell) {
  const listEl = document.createElement('div');
  listEl.className = 'df-timeline-task-list';

  // A bar row's drag data is "bar:<id>". It used to be the row INDEX, but rows are numbered in the grouped layout
  // order while the handlers indexed the order-sorted bar list; once `order` interleaved across groups, a drag moved
  // or regrouped a different bar (review J2-5). The prefix also rejects a drop of dragged text or a file (J2-8).
  const barFromDrag = (data) => (data.startsWith('bar:') ? timelineBars(cell).find(b => b.id === data.slice(4)) : null);

  // Drop a dragged BAR onto this group → set its groupId.
  function assignBarToGroup(data, groupId) {
    const moved = barFromDrag(data);
    if (!moved || (moved.get('groupId') || null) === (groupId || null)) return;
    history.startBatch();
    try { moved.set('groupId', groupId); resequenceGanttOrders(cell); } finally { history.endBatch(); }
    rebuild();
  }

  // Issue 5: reorder a GROUP (drag it by its handle) — insert it before `beforeGroupId` (null = the end) and renumber
  // every group's `order`; its tasks follow because the layout sorts groups by order.
  function reorderGroup(fromId, beforeGroupId) {
    if (!fromId || fromId === beforeGroupId) return;
    let gs = (cell.get('groups') || []).slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    const fromIdx = gs.findIndex(g => g.id === fromId);
    if (fromIdx < 0) return;
    const [moved] = gs.splice(fromIdx, 1);
    let to = beforeGroupId ? gs.findIndex(g => g.id === beforeGroupId) : gs.length;
    if (to < 0) to = gs.length;
    gs.splice(to, 0, moved);
    gs = gs.map((g, idx) => ({ ...g, order: idx }));
    history.startBatch();
    try { cell.set('groups', gs); resequenceGanttOrders(cell); } finally { history.endBatch(); }
    rebuild();
  }

  // A drag handle that carries `dragData` ("group:<id>"); the group rows use it, the bar rows build their own.
  const DRAG_SVG = '<svg viewBox="0 0 10 14" fill="currentColor"><circle cx="3" cy="2" r="1.2"/><circle cx="7" cy="2" r="1.2"/><circle cx="3" cy="7" r="1.2"/><circle cx="7" cy="7" r="1.2"/><circle cx="3" cy="12" r="1.2"/><circle cx="7" cy="12" r="1.2"/></svg>';
  function makeDragHandle(dragData, row) {
    const h = document.createElement('span');
    h.className = 'df-timeline-task-drag';
    h.innerHTML = DRAG_SVG;
    h.draggable = true;
    h.addEventListener('dragstart', (evt) => { evt.dataTransfer.effectAllowed = 'move'; evt.dataTransfer.setData('text/plain', dragData); row.style.opacity = '0.4'; });
    h.addEventListener('dragend', () => { row.style.opacity = ''; listEl.querySelectorAll('.df-timeline-task-row--drag-over').forEach(r => r.classList.remove('df-timeline-task-row--drag-over')); });
    return h;
  }

  function renderGroupRow(group) {
    const row = document.createElement('div');
    row.className = 'df-timeline-task-row df-timeline-task-row--group';

    // A bar dropped onto the group header joins the group; a GROUP dropped here reorders before this group.
    row.addEventListener('dragover', (evt) => { evt.preventDefault(); evt.dataTransfer.dropEffect = 'move'; row.classList.add('df-timeline-task-row--drag-over'); });
    row.addEventListener('dragleave', () => row.classList.remove('df-timeline-task-row--drag-over'));
    row.addEventListener('drop', (evt) => {
      evt.preventDefault();
      row.classList.remove('df-timeline-task-row--drag-over');
      const data = evt.dataTransfer.getData('text/plain');
      if (data.startsWith('group:')) reorderGroup(data.slice(6), group.id);
      else assignBarToGroup(data, group.id);
    });

    // Drag handle → reorder this group among the groups (issue 5).
    row.appendChild(makeDragHandle('group:' + group.id, row));

    // Colour → groups[i].color (immutable rewrite; the panel header indicator reads it).
    const colorBtn = document.createElement('input');
    colorBtn.type = 'color';
    colorBtn.className = 'df-timeline-task-color';
    colorBtn.value = toHex(group.color || '#5B5FC7');
    // A colour drag is ONE undo step (wireColorSwatchDrag, as addColor does). asUndoBatch per `input` event made one
    // step per event, so a few seconds of dragging pushed the earlier history off the stack (review J2-7).
    wireColorSwatchDrag(colorBtn, (v) => {
      const gs = (cell.get('groups') || []).map(g => g.id === group.id ? { ...g, color: v } : g);
      cell.set('groups', gs);
    });
    row.appendChild(colorBtn);

    // Label → groups[i].label. One undo step per typing run.
    const labelInput = document.createElement('input');
    labelInput.type = 'text';
    labelInput.className = 'df-properties__input df-timeline-task-label';
    labelInput.value = group.label || '';
    labelInput.placeholder = 'Group name';
    const groupTyping = typingBatch();
    labelInput.addEventListener('input', () => {
      groupTyping.touch();
      const gs = (cell.get('groups') || []).map(g => g.id === group.id ? { ...g, label: labelInput.value } : g);
      cell.set('groups', gs);
    });
    labelInput.addEventListener('blur', groupTyping.close);
    row.appendChild(labelInput);

    // Delete → ORPHAN the group's bars to ungrouped (keep the scheduled cells), then drop the group.
    const delBtn = document.createElement('button');
    delBtn.className = 'df-field-delete';
    delBtn.textContent = '×';
    delBtn.title = 'Remove group (keeps its tasks)';
    delBtn.addEventListener('click', () => {
      history.startBatch();
      try {
        timelineBars(cell).filter(b => b.get('groupId') === group.id).forEach(b => b.set('groupId', null));
        cell.set('groups', (cell.get('groups') || []).filter(g => g.id !== group.id));
        resequenceGanttOrders(cell);
      } finally { history.endBatch(); }
      rebuild();
    });
    row.appendChild(delBtn);

    listEl.appendChild(row);
  }

  function renderBarRow(bar, i) {
    const row = document.createElement('div');
    row.className = 'df-timeline-task-row df-timeline-task-row--task';
    row.dataset.index = i;

    // Drag handle → reorder among bars (rewrite `order` + re-layout); the drag data is "bar:<id>" (barFromDrag).
    const dragHandle = document.createElement('span');
    dragHandle.className = 'df-timeline-task-drag';
    dragHandle.innerHTML = '<svg viewBox="0 0 10 14" fill="currentColor"><circle cx="3" cy="2" r="1.2"/><circle cx="7" cy="2" r="1.2"/><circle cx="3" cy="7" r="1.2"/><circle cx="7" cy="7" r="1.2"/><circle cx="3" cy="12" r="1.2"/><circle cx="7" cy="12" r="1.2"/></svg>';
    dragHandle.draggable = true;
    dragHandle.addEventListener('dragstart', (evt) => {
      evt.dataTransfer.effectAllowed = 'move';
      evt.dataTransfer.setData('text/plain', 'bar:' + bar.id);
      row.style.opacity = '0.4';
    });
    dragHandle.addEventListener('dragend', () => {
      row.style.opacity = '';
      listEl.querySelectorAll('.df-timeline-task-row--drag-over').forEach(r => r.classList.remove('df-timeline-task-row--drag-over'));
    });
    row.appendChild(dragHandle);

    row.addEventListener('dragover', (evt) => { evt.preventDefault(); evt.dataTransfer.dropEffect = 'move'; row.classList.add('df-timeline-task-row--drag-over'); });
    row.addEventListener('dragleave', () => row.classList.remove('df-timeline-task-row--drag-over'));
    row.addEventListener('drop', (evt) => {
      evt.preventDefault();
      row.classList.remove('df-timeline-task-row--drag-over');
      const data = evt.dataTransfer.getData('text/plain');
      if (data.startsWith('group:')) { reorderGroup(data.slice(6), bar.get('groupId') || null); return; }   // group → before this task's group
      const from = barFromDrag(data);
      // The bars in ROW order (the grouped layout the rows are numbered by), so the indexes match what the user sees.
      const barRows = () => ganttRowLayout(cell).filter(r => r.kind === 'bar');
      const rowBars = () => barRows().map(r => r.bar);
      const ordered = rowBars();
      const fromIdx = from ? ordered.indexOf(from) : -1;
      const toIdx = ordered.indexOf(bar);
      if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return;
      // The group the drop target is drawn in (null = the ungrouped tail, which a dangling groupId falls into too).
      const groupOf = (b) => barRows().find(r => r.bar === b)?.groupId ?? null;
      const toGroup = groupOf(bar);
      const [moved] = ordered.splice(fromIdx, 1);
      ordered.splice(toIdx > fromIdx ? toIdx : toIdx + 1, 0, moved);   // insert AFTER the drop target (matches the below-indicator)
      history.startBatch();
      try {
        // A drop on a bar in another group joins that group, as the canvas drag does (ganttDropTarget). The bar
        // view then takes the group's colour, in this same undo step (review J2-5, owner call 2026-10-15).
        if (groupOf(moved) !== toGroup) moved.set('groupId', toGroup);
        ordered.forEach((b, idx) => { if (b.get('order') !== idx) b.set('order', idx); });
        // Renumber from the grouped layout so `order` stays contiguous per group, the shape every other reader assumes.
        const seq = rowBars();
        seq.forEach((b, idx) => { if (b.get('order') !== idx) b.set('order', idx); });
        seq.forEach(b => applyGanttGeometry(b, cell));
      } finally { history.endBatch(); }
      rebuild();
    });

    // Colour → the bar's progress fill (the panel row dot reads the same attr).
    const colorBtn = document.createElement('input');
    colorBtn.type = 'color';
    colorBtn.className = 'df-timeline-task-color';
    colorBtn.value = toHex(bar.attr('progressBar/fill') || '#1D73C9');
    wireColorSwatchDrag(colorBtn, (v) => { bar.attr('progressBar/fill', v); bar.set('colorManual', true); });   // one step per drag
    row.appendChild(colorBtn);

    // Label → taskLabel + the rendered on-bar text. Don't rebuild on input (keeps focus while typing). One undo step
    // per typing run.
    const labelInput = document.createElement('input');
    labelInput.type = 'text';
    labelInput.className = 'df-properties__input df-timeline-task-label';
    labelInput.value = bar.get('taskLabel') || bar.attr('label/text') || '';
    labelInput.placeholder = 'Task name';
    const barTyping = typingBatch();
    labelInput.addEventListener('input', () => { barTyping.touch(); bar.set('taskLabel', labelInput.value); bar.attr('label/text', labelInput.value); });
    labelInput.addEventListener('blur', barTyping.close);
    row.appendChild(labelInput);

    // Delete → remove the bar CELL + close the order gap.
    const delBtn = document.createElement('button');
    delBtn.className = 'df-field-delete';
    delBtn.textContent = '×';
    delBtn.title = 'Remove';
    delBtn.addEventListener('click', () => {
      history.startBatch();
      try { prctx.graph.removeCells([bar]); resequenceGanttOrders(cell); } finally { history.endBatch(); }
      rebuild();
    });
    row.appendChild(delBtn);

    listEl.appendChild(row);
  }

  function rebuild() {
    listEl.innerHTML = '';
    // Mirror the unified layout: group headers interleaved with their bars (bar rows carry their bar index).
    let barIdx = 0;
    ganttRowLayout(cell).forEach((lr) => {
      if (lr.kind === 'group') {
        const group = (cell.get('groups') || []).find(g => g.id === lr.id);
        if (group) renderGroupRow(group);
      } else {
        renderBarRow(lr.bar, barIdx++);
      }
    });

    const btnRow = document.createElement('div');
    btnRow.className = 'df-timeline-task-actions';

    // + Group → append a group header to groups[]. Bars are dragged onto it to join.
    const addGroupBtn = document.createElement('button');
    addGroupBtn.className = 'df-properties__btn df-properties__btn--add-field';
    addGroupBtn.textContent = '+ Group';
    addGroupBtn.addEventListener('click', asUndoBatch(() => {
      const gs = [...(cell.get('groups') || [])];
      gs.push({ id: 'g' + Date.now() + '_' + gs.length, label: 'New Group', color: '#5B5FC7', order: gs.length });
      cell.set('groups', gs);
      rebuild();
    }));
    btnRow.appendChild(addGroupBtn);

    // + Task → a dated bar (next order, start → +7 days), embedded in the timeline. One undo.
    const addTaskBtn = document.createElement('button');
    addTaskBtn.className = 'df-properties__btn df-properties__btn--add-field';
    addTaskBtn.textContent = '+ Task';
    addTaskBtn.addEventListener('click', () => {
      const order = timelineBars(cell).length;
      const startStr = cell.get('startDate') || localISODate(new Date());
      const ed = new Date(startStr + 'T00:00:00'); ed.setDate(ed.getDate() + 7);
      history.startBatch();
      try {
        const bar = new joint.shapes.sf.GanttTask({ order, groupId: null, taskLabel: 'New Task', startDate: startStr, endDate: localISODate(ed), attrs: { label: { text: 'New Task' } } });
        prctx.graph.addCell(bar);
        cell.embed(bar);
        if (!applyGanttGeometry(bar, cell)) bar.position(cell.position().x + (cell.get('taskListWidth') || 200), orderToY(cell, order), { gantt: true });
      } finally { history.endBatch(); }
      rebuild();
    });
    btnRow.appendChild(addTaskBtn);
    listEl.appendChild(btnRow);
  }

  rebuild();
  parent.appendChild(listEl);
}
