// Gantt geometry binding: makes a task bar's x + width DERIVE from its start/end DATES (via the pure gantt-scale
// engine) against its timeline's axis. The dates become the single source of truth — edit a date (property panel /
// table / LLM-authored JSON) and the bar moves to the right column. Shared by the shapes views (live edits +
// timeline re-layout) and the load migration (migrateNodes). Back-compat: a task with no dates, or no resolvable
// timeline, keeps its manual pixel position untouched.
import { dateToX, spanWidth, xToDate, durationMinutes, repeatRuns, addMinutesISO, hasTime, parseISO, localISODateTime, leftOffset, periodsToReach, originDate, localISODate, axisEdgeDate, axisEndDate, grownPeriods, isRelativeAxis, relativeDay } from './gantt-scale.js?v=1.30.2';

/** The timeline a task belongs to: its embed parent if that's a timeline, else the SINGLE timeline in the graph (so
 *  an LLM/table needn't set embedding when there's only one). Null when ambiguous (multiple, none) and not embedded. */
export function ganttTimelineFor(task) {
  const parent = task.getParentCell && task.getParentCell();
  if (parent && parent.get('type') === 'sf.GanttTimeline') return parent;
  const graph = task.graph;
  if (!graph) return null;
  const tls = graph.getElements().filter((e) => e.get('type') === 'sf.GanttTimeline');
  return tls.length === 1 ? tls[0] : null;
}

/** The Gantt items a timeline owns by embedding (ganttTimelineFor falls back to the sole timeline only). */
export const GANTT_TIMELINE_ITEMS = new Set(['sf.GanttTask', 'sf.GanttMilestone', 'sf.GanttMarker']);

/** Phase 4.2: project the timeline's left-panel ROWS from its BARS — the bars own the record, the panel is
 *  derived. Each bound GanttTask becomes a row { id, label, color, cy } where `cy` is the bar's centre Y RELATIVE
 *  to the timeline (so the row label aligns to the bar). Sorted top-to-bottom. Returns [] when the timeline has no
 *  bars, so the caller falls back to the legacy `tasks[]` label rows (back-compat until the 4.5 migration). */
export function timelineRows(tl) {
  const graph = tl && tl.graph;
  if (!graph) return [];
  const ty = tl.position().y;
  const rows = [];
  for (const e of graph.getElements()) {
    if (e.get('type') === 'sf.GanttTask' && ganttTimelineFor(e) === tl) {
      rows.push({
        id: e.id,
        label: e.get('taskLabel') || e.attr('label/text') || 'Task',
        color: e.attr('progressBar/fill') || null,
        cy: e.position().y + e.size().height / 2 - ty,
      });
    }
  }
  rows.sort((a, b) => a.cy - b.cy);
  return rows;
}

/** The GanttTask bar CELLS bound to this timeline, sorted by `order` (orderless bars sink to the end). Phase 4.4:
 *  the task-list editor CRUDs these cells directly — bars are the source of truth. */
export function timelineBars(tl) {
  const graph = tl && tl.graph;
  if (!graph) return [];
  return graph.getElements()
    .filter(e => e.get('type') === 'sf.GanttTask' && ganttTimelineFor(e) === tl)
    .sort((a, b) => (a.get('order') ?? 1e9) - (b.get('order') ?? 1e9));
}

/** Phase 4.5b: the UNIFIED ordered ROW list — group headers interleaved with their bars, then ungrouped bars.
 *  BOTH the panel (_renderColumns) and the geometry (orderToY via barRowIndex) consume THIS, so they can never
 *  disagree. Returns [{ kind:'group'|'bar', rowIndex, id, label, color, groupId, bar? }] top-to-bottom. With no
 *  groups it is exactly the bars in `order` (rowIndex === order) → byte-identical to the pre-4.5b layout. A bar
 *  whose `groupId` references a missing group falls back to ungrouped (renders normally, never vanishes). */
export function ganttRowLayout(tl) {
  const bars = timelineBars(tl);
  const groups = ((tl && tl.get('groups')) || []).slice().sort((a, b) => (a.order ?? 1e9) - (b.order ?? 1e9));
  const byGroup = new Map();
  const ungrouped = [];
  for (const b of bars) {
    const gid = b.get('groupId') || null;
    if (gid && groups.some(g => g.id === gid)) {
      if (!byGroup.has(gid)) byGroup.set(gid, []);
      byGroup.get(gid).push(b);
    } else { ungrouped.push(b); }
  }
  const rows = [];
  let rowIndex = 0;
  const barRow = (b, gid) => ({ kind: 'bar', rowIndex: rowIndex++, id: b.id, bar: b, groupId: gid,
    label: b.get('taskLabel') || b.attr('label/text') || 'Task', color: b.attr('progressBar/fill') || null });
  for (const g of groups) {
    rows.push({ kind: 'group', rowIndex: rowIndex++, id: g.id, label: g.label, color: g.color || null, groupId: g.id });
    for (const b of (byGroup.get(g.id) || [])) rows.push(barRow(b, g.id));
  }
  for (const b of ungrouped) rows.push(barRow(b, null));
  return rows;
}

const rowIndexIn = (layout, bar) => {
  const row = layout.find(r => r.kind === 'bar' && r.id === bar.id);
  return row ? row.rowIndex : (bar.get('order') ?? 0);
};

/** The unified row index for one bar (its slot, counting the group headers above it). */
export function barRowIndex(bar, tl = ganttTimelineFor(bar)) {
  return tl ? rowIndexIn(ganttRowLayout(tl), bar) : (bar.get('order') ?? 0);
}

/** Phase 3: this task's PREDECESSORS — derived (never stored as a `dependsOn` array) from the inbound
 *  `ganttDep` links, which ARE the source of truth. Each → { predecessorId, depType, lag, linkId }.
 *  `depType` defaults to FS, `lag` to 0. The Table view + a future critical-path read THIS. */
export function ganttDependencies(task) {
  const graph = task && task.graph;
  if (!graph) return [];
  return graph.getConnectedLinks(task, { inbound: true })
    .filter(l => l.prop('linkKind') === 'ganttDep')
    .map(l => ({
      predecessorId: l.get('source') && l.get('source').id || null,
      depType: l.prop('depType') || 'FS',
      lag: l.prop('lag') || 0,
      linkId: l.id,
    }))
    .filter(d => d.predecessorId);
}

/** The timeline-axis props bag gantt-scale needs, read from the timeline MODEL. `rowsLen` comes from the same row
 *  layout the view draws, so the axis reserves the task list exactly when the panel does. Pass the layout when the
 *  caller already built it (one layout per pass, not one per bar). */
function axisProps(tl, layout = ganttRowLayout(tl)) {
  return {
    x: tl.position().x, width: tl.size().width,
    taskListWidth: tl.get('taskListWidth'), numPeriods: tl.get('numPeriods'),
    viewMode: tl.get('viewMode'), startDate: tl.get('startDate'),
    weekStartDay: tl.get('weekStartDay'), relativeAxis: !!tl.get('relativeAxis'), rowsLen: layout.length,
  };
}

/** The axis props of a timeline (or of the timeline an element is on), for callers outside this module. */
export function ganttAxisOf(tlOrEl) {
  const tl = tlOrEl?.get?.('type') === 'sf.GanttTimeline' ? tlOrEl : ganttTimelineFor(tlOrEl);
  return tl ? axisProps(tl) : null;
}

// The caption a milestone or Day Marker shows under itself: its date ("24 Jun"), or on a relative axis its day
// ("Day 12", 1.30.0).
const CAPTION_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** The caption text for an element on a timeline and a date it carries. Empty for an unset or invalid date. */
export function ganttDateCaption(el, iso) {
  if (!iso || typeof iso !== 'string') return '';
  const t = ganttAxisOf(el);
  if (t && isRelativeAxis(t)) { const n = relativeDay(t, iso); return n == null ? '' : `Day ${n}`; }
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  const mon = m && CAPTION_MONTHS[Number(m[2]) - 1];
  return mon ? `${Number(m[3])} ${mon}` : '';
}
const syncCaption = (el, prop) => {
  const text = ganttDateCaption(el, el.get(prop));
  if (el.attr('dateLabel/text') !== text) el.attr('dateLabel/text', text);
};

/** A repeating bar's runs after the first, as segments to draw, in the BAR's own coordinates: [{ x, w, n }]. Runs closer
 *  than 2 px merge into one segment (n > 1, drawn as a band): a 15-minute CRM batch in hour view would otherwise be a
 *  solid row of overlapping ticks. Runs stop at the axis's right edge. Empty when the bar does not repeat or has no
 *  axis. Capped (1000 runs) so a 5-minute repeat on a 104-week axis stays cheap. */
export function ganttRepeatSegments(task, tl = ganttTimelineFor(task)) {
  const rep = task?.get('repeat');
  if (!tl || !rep || !(Number(rep.every) >= 5)) return [];
  const t = axisProps(tl);
  const edge = axisEdgeDate(t);
  const runs = repeatRuns(task.get('startDate'), task.get('endDate'), rep, edge);
  const x0 = task.position().x;
  const segs = [];
  for (const r of runs) {
    const x = dateToX(t, r.start), w = spanWidth(t, r.start, r.end);
    if (x == null || w == null) continue;
    const left = x - x0, right = left + Math.max(2, w);
    const last = segs[segs.length - 1];
    if (last && left - (last.x + last.w) <= 2) { last.w = Math.max(last.w, right - last.x); last.n++; }
    else segs.push({ x: left, w: right - left, n: 1 });
  }
  return segs;
}

/** Width (px) the timeline's task list takes: `taskListWidth` (default 200) when it draws any row, else 0. The ONE
 *  rule for the view, the axis and the inspector's Periods / End Date resize. */
export function ganttTaskListWidth(tl, layout = ganttRowLayout(tl)) {
  return leftOffset({ taskListWidth: tl.get('taskListWidth'), rowsLen: layout.length });
}

// A 32-tall bar is centred in a 48-tall row by +8. The header height above the first row is ganttHeaderH(tl), which
// GanttTimelineView._renderColumns reads too, so the Y-from-order geometry and the panel rows never drift apart.
export const GANTT_BAR_DY = 8;
// Phase 6: the optional "Project Summary" overview lane (Display menu toggle → timeline.showProjectSummary). When
// on it sits between the header and the first row, so the WHOLE header band — and every bar/panel-row below —
// shifts down by this much. orderToY + the view's headerH BOTH read ganttHeaderH so they never drift.
export const GANTT_SUMMARY_ROW_H = 44;

// The Timeline Summary lane stacks each GROUP in its own SUBROW (so overlapping group spans never collide) + one
// subrow for the milestone/marker glyphs. The lane grows with the group count.
export const GANTT_SUMMARY_GROUP_H = 16;    // a group subrow
export const GANTT_SUMMARY_MARKER_H = 24;   // the milestone/marker subrow (glyph + label)
/** Height of the Timeline Summary lane for `tl` — one subrow per group + the marker subrow, floored at the base. */
export function ganttSummaryLaneH(tl) {
  const n = ((tl && tl.get('groups')) || []).length;
  return Math.max(GANTT_SUMMARY_ROW_H, n * GANTT_SUMMARY_GROUP_H + GANTT_SUMMARY_MARKER_H + 8);
}

/** Effective header height for a timeline: dates(48) + a band below them. With the Timeline Summary lane ON, that
 *  band IS the lane (per-group subrows). With it OFF the band is the 40px phase row ONLY when there's a description
 *  to show there — otherwise it collapses to 0 so the first row sits directly under the dates (no empty gap). */
export function ganttHeaderH(tl) {
  if (tl && tl.get('showProjectSummary')) return 48 + ganttSummaryLaneH(tl);
  const hasDesc = !!(tl && (tl.get('timelineDescription') || '').trim());
  return 48 + (hasDesc ? 40 : 0);
}

/** Issue 7: recolour every NON-manual bar bound to `tl` to its group's current colour. Covers the cases the
 *  per-task `change:groupId` listener can't see: a group's colour edited (`change:groups` on the timeline) or a
 *  fresh seed/drop. A bar with `colorManual` (user picked a colour) is left alone; an ungrouped bar is left alone. */
export function recolorGroupTasks(tl) {
  if (!tl) return;
  const groups = tl.get('groups') || [];
  for (const bar of timelineBars(tl)) {
    if (bar.get('colorManual')) continue;
    const grp = groups.find((g) => g.id === bar.get('groupId'));
    if (grp && grp.color && bar.attr('progressBar/fill') !== grp.color) bar.attr('progressBar/fill', grp.color);
  }
}

// Growth never takes a timeline past the Periods control's own maximum (also the Mermaid import's cap): a typed date
// with a wrong year would otherwise build thousands of columns.
const GANTT_MAX_PERIODS = 104;

/** Issue 5: grow a timeline so it covers every bound element's date. When a task (or milestone/marker) is dragged or
 *  resized so its end falls past the axis, extend `numPeriods` (and the timeline WIDTH by the same number of columns,
 *  so column width stays constant - the timeline physically grows to the right, it doesn't just cram more columns in).
 *  GROW-only: pulling a task back in never shrinks the timeline. The End Date moves with the right edge.
 *  `leftTo` is a date the user TYPED (a Start, a milestone or marker date: Edit Plan, the inspector): the start moves
 *  back to cover that one date (growTimelineLeft). Scanning every element instead pulled the axis back to an old Day
 *  Marker on a rename-only Save (review L5 follow-up). `spare` is the room left past the last element (grownPeriods):
 *  Week Starts passes 0, as it moves the edge by days and a spare column widened a fresh chart by two columns (review
 *  S6-6 follow-up). Returns true when it grew. */
export function growTimelineToFitDates(tl, { leftTo = null, spare = 1 } = {}) {
  if (!tl) return false;
  const start = tl.get('startDate');
  if (!start) return false;
  let maxEnd = null;
  // Real YYYY-MM-DD dates only. One "TBD" or "2026-6-30" won the STRING comparison against real dates and then set
  // numPeriods - and the timeline width, and every bar's geometry - to NaN (audit 2026-09-23).
  // A time is allowed (hour view, 1.29.0): 'YYYY-MM-DDTHH:MM' sorts after its own day, so the string max still works.
  const isDate = (iso) => typeof iso === 'string' && /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(iso) && !!parseISO(iso);
  const consider = (iso) => { if (isDate(iso) && (!maxEnd || iso > maxEnd)) maxEnd = iso; };
  const graph = tl.graph;
  if (!graph) return false;
  for (const e of graph.getElements()) {
    if (ganttTimelineFor(e) !== tl) continue;
    const t = e.get('type');
    if (t === 'sf.GanttTask') consider(e.get('endDate'));
    else if (t === 'sf.GanttMilestone') consider(e.get('milestoneDate'));
    else if (t === 'sf.GanttMarker') consider(e.get('markerDate'));
  }
  const grewLeft = !!(isDate(leftTo) && growTimelineLeft(tl, leftTo));
  if (!maxEnd) return grewLeft;
  // Counted like the columns (periodsToReach): from the SNAPPED origin, in calendar days. Elapsed milliseconds added
  // a spurious column across the autumn DST change, and the unsnapped start could leave a mid-week end off the axis.
  // Grows only when a date is PAST the right edge, then with a column of room past the last element (grownPeriods).
  const t = axisProps(tl);
  const needed = grownPeriods(t, maxEnd, GANTT_MAX_PERIODS, spare);
  if (needed == null) return grewLeft;
  const cur = tl.get('numPeriods') || 12;
  const taskListWidth = leftOffset(t);
  const colW = (tl.size().width - taskListWidth) / cur;
  // The End Date is the last day the axis draws (axisEndDate): left alone, the inspector showed the old one.
  tl.set({ numPeriods: needed, endDate: axisEndDate({ ...t, numPeriods: needed }) });
  tl.resize(Math.round(taskListWidth + needed * colW), tl.size().height);
  return true;
}

/** Review L5: a Start typed before the axis moves the timeline's start back by whole periods, so the bar is drawn on
 *  its column instead of over the task list. The right edge keeps its date: `numPeriods` and the width grow by the
 *  same count, so the column width is unchanged and every element stays on its date. Typed dates only: a drag never
 *  moves the origin. */
function growTimelineLeft(tl, minStart) {
  const t = axisProps(tl);
  const origin = originDate(t), wanted = originDate({ ...t, startDate: minStart });
  if (!origin || !wanted || wanted >= origin) return false;
  const cur = tl.get('numPeriods') || 12;
  const vm = t.viewMode || 'week';
  const iso = vm === 'hour' ? localISODateTime : localISODate;   // hour view starts on an hour, not at midnight
  const back = Math.min(periodsToReach({ ...t, startDate: iso(wanted) }, iso(origin)), GANTT_MAX_PERIODS - cur);
  if (!(back > 0)) return false;
  const newStart = new Date(origin);
  if (vm === 'hour') newStart.setHours(newStart.getHours() - back);
  else if (vm === 'day') newStart.setDate(newStart.getDate() - back);
  else if (vm === 'month') newStart.setMonth(newStart.getMonth() - back);
  else newStart.setDate(newStart.getDate() - 7 * back);
  const taskListWidth = ganttTaskListWidth(tl);
  const colW = (tl.size().width - taskListWidth) / cur;
  tl.set({ startDate: iso(newStart), numPeriods: cur + back });
  tl.resize(Math.round(taskListWidth + (cur + back) * colW), tl.size().height);
  return true;
}

/** Absolute canvas Y a bar should sit at for a given `order` row index (timeline-relative + the timeline's y). */
export function orderToY(tl, order) {
  const rowHeight = Math.max(tl.get('rowHeight') || 48, 48);
  return tl.position().y + ganttHeaderH(tl) + order * rowHeight + GANTT_BAR_DY;
}

/** Live drag column snap (item 3): snap an absolute x (a bar's left edge, or a milestone/marker centre) to the
 *  nearest period-column boundary on tl's axis. Returns the snapped x (same space as input), or null (no axis). */
export function snapGanttX(tl, x) {
  if (!tl) return null;
  const t = axisProps(tl);
  const iso = xToDate(t, x);
  if (!iso) return null;
  const sx = dateToX(t, iso);
  return sx == null ? null : Math.round(sx);
}

/** Live drag ROW snap: the absolute Y of the nearest row CENTRE to `centreY`, so a dragged milestone / day marker
 *  lines up on a task row instead of floating between rows. Clamped to the existing rows. Null when no rows. */
export function snapGanttRowCentreY(tl, centreY) {
  if (!tl) return null;
  const rows = ganttRowLayout(tl);
  if (!rows.length) return null;
  const rowHeight = Math.max(tl.get('rowHeight') || 48, 48);
  const top0 = tl.position().y + ganttHeaderH(tl);   // top of row 0
  let idx = Math.round((centreY - top0 - rowHeight / 2) / rowHeight);
  idx = Math.max(0, Math.min(rows.length - 1, idx));
  return top0 + idx * rowHeight + rowHeight / 2;
}

/** Reorder-drag drop target (items 1-2): from the pointer's ABSOLUTE y over a timeline, the row slot the dragged
 *  bar would drop into. Returns { groupId, dropY, lineLocalY, slot, moved } — `groupId` is the group the slot
 *  falls in (inherited from the row just above, so dropping into a group's region joins it; null = ungrouped
 *  tail), `dropY` is the ABSOLUTE y to park the bar at so resequenceGanttOrders sorts it into that slot,
 *  `lineLocalY` is the timeline-local y to draw the drop line, and `moved` is false when the slot is the bar's
 *  CURRENT position (a pure horizontal drag → keep the bar's group + order, never reassign). Null when no rows. */
export function ganttDropTarget(tl, pointerY, draggedBar) {
  const rows = ganttRowLayout(tl);
  if (!rows.length) return null;
  const rowHeight = Math.max(tl.get('rowHeight') || 48, 48);
  const headerLocal = ganttHeaderH(tl);
  const localY = pointerY - tl.position().y;
  const minSlot = rows[0].kind === 'group' ? 1 : 0;   // can't insert above a leading group header
  let slot = Math.round((localY - headerLocal) / rowHeight);
  slot = Math.max(minSlot, Math.min(rows.length, slot));
  const lineLocalY = headerLocal + slot * rowHeight;
  // A real move? The dragged bar currently occupies some rowIndex; inserting at its own slot or the one just below
  // is a no-op. On a no-op, KEEP the bar's group (the row-above heuristic would wrongly reassign at a group edge).
  const cur = draggedBar ? rows.find(r => r.kind === 'bar' && r.id === draggedBar.id) : null;
  const curIdx = cur ? cur.rowIndex : -1;
  const moved = !(slot === curIdx || slot === curIdx + 1);
  let groupId;
  if (!moved && draggedBar) groupId = draggedBar.get('groupId') || null;
  else { const above = slot > 0 ? rows[slot - 1] : null; groupId = above ? (above.groupId ?? null) : null; }
  return { groupId, dropY: tl.position().y + lineLocalY, lineLocalY, slot, moved };
}

/** Where in the group `order` sequence a NEW group dropped at absolute `pointerY` should land — the count of group
 *  headers above the drop row. Default (dropped below everything) → groups.length (appended LAST). Lets a Project
 *  Phase drop insert at a specific place yet append at the bottom by default. */
export function ganttGroupInsertOrder(tl, pointerY) {
  const rows = ganttRowLayout(tl);
  const rowHeight = Math.max(tl.get('rowHeight') || 48, 48);
  const localY = pointerY - tl.position().y;
  const slot = Math.max(0, Math.min(rows.length, Math.round((localY - ganttHeaderH(tl)) / rowHeight)));
  let groupsAbove = 0;
  for (let i = 0; i < slot && i < rows.length; i++) if (rows[i].kind === 'group') groupsAbove++;
  return groupsAbove;
}

/** Issue 6: the TIMELINE-LOCAL Y of the insertion line for a phase/group drop at `pointerY` - the top edge of the
 *  slot the group would land in (slot 0 = above the first row), so the drop-target bar previews exactly where it goes. */
export function ganttGroupInsertSlotY(tl, pointerY) {
  const rows = ganttRowLayout(tl);
  const rowHeight = Math.max(tl.get('rowHeight') || 48, 48);
  const localY = pointerY - tl.position().y;
  const slot = Math.max(0, Math.min(rows.length, Math.round((localY - ganttHeaderH(tl)) / rowHeight)));
  return ganttHeaderH(tl) + slot * rowHeight;
}

/** Position + size a GanttTask bar from its dates (x/width) and its `order` row index (Y). Returns true when it
 *  derived geometry, false when it left the bar's manual pixels alone (no dates / no timeline / unparseable). The
 *  `{ gantt:true }` change opt marks these as layout-driven so the drag write-back can tell them from a user move.
 *  Phase 4.3: the Y derives from `order` (snaps to a row slot); an orderless bar keeps its manual Y (back-compat
 *  until the 4.5 migration assigns order). */
export function applyGanttGeometryWithLayout(task, tl, layout) {
  const start = task.get('startDate'), end = task.get('endDate');
  if (!start || !end || !tl) return false;
  const t = axisProps(tl, layout);
  const x = dateToX(t, start);
  const w = spanWidth(t, start, end);
  if (x == null || w == null) return false;
  const order = task.get('order');
  const y = (order != null) ? orderToY(tl, rowIndexIn(layout, task)) : task.position().y;
  task.position(Math.round(x), Math.round(y), { gantt: true });
  task.resize(Math.max(8, Math.round(w)), task.size().height, { gantt: true });
  return true;
}
export function applyGanttGeometry(task, tl = ganttTimelineFor(task)) {
  return tl ? applyGanttGeometryWithLayout(task, tl, ganttRowLayout(tl)) : false;
}

/** Re-derive every dated bar that belongs to `tl` — called when the timeline's axis (start / viewMode / numPeriods /
 *  width / groups) changes, so the bars track the ruler. Builds the row layout and the axis bag ONCE (avoids O(n^2)):
 *  a pass moves bars, never the timeline or its row count, so both stay valid for the whole loop. */
export function layoutTimelineTasks(tl) {
  const graph = tl.graph;
  if (!graph) return;
  const layout = ganttRowLayout(tl);
  const t = axisProps(tl, layout);
  for (const e of graph.getElements()) {
    const type = e.get('type');
    if (type === 'sf.GanttTask' && ganttTimelineFor(e) === tl) applyGanttGeometryWithLayout(e, tl, layout);
    // Milestones + dated markers track the same axis (dates → x), so a ruler change slides them too.
    // Their caption follows the axis too: a date, or Day N on a relative axis (1.30.0).
    else if (type === 'sf.GanttMilestone' && ganttTimelineFor(e) === tl) { applyGanttMilestoneGeometry(e, tl, t); syncCaption(e, 'milestoneDate'); }
    else if (type === 'sf.GanttMarker' && ganttTimelineFor(e) === tl) { applyGanttMarkerGeometry(e, tl, t); syncCaption(e, 'markerDate'); }
    // A linked summary bar spans its group's tasks (date-based → order-independent vs the bars above).
    else if (type === 'sf.GanttGroup' && ganttTimelineFor(e) === tl) applyGanttGroupGeometry(e, tl, t);
  }
}

/** The timeline's bars in their CURRENT visual (Y) order, GROUP-AWARE (sorted by Y within each group, groups by
 *  their order, then ungrouped by Y) — the canonical `order` sequence the panel + geometry agree on. Shared by the
 *  drag re-sequence and the load back-fill so both assign identical orders. */
function ganttBarsByVisualOrder(tl, bars) {
  const groups = ((tl && tl.get('groups')) || []).slice().sort((a, b) => (a.order ?? 1e9) - (b.order ?? 1e9));
  const byY = (gid) => bars.filter(b => (b.get('groupId') || null) === gid).sort((a, b) => a.position().y - b.position().y);
  const seq = [];
  for (const g of groups) seq.push(...byY(g.id));
  seq.push(...bars.filter(b => { const gid = b.get('groupId') || null; return !gid || !groups.some(g => g.id === gid); }).sort((a, b) => a.position().y - b.position().y));
  return seq;
}

/** Phase 4.3: after a VERTICAL drag, re-sequence the timeline's bars' `order` from their CURRENT Y, then snap each
 *  back to its slot. Phase 4.5b: GROUP-AWARE — bars sort by Y WITHIN their group (then group order), so a small
 *  vertical nudge never jumps groups; group reassignment-by-drag is a later increment. No-op for an orderless
 *  (legacy) timeline. */
export function resequenceGanttOrders(tl) {
  const bars = timelineBars(tl);
  if (!bars.length || bars.every(b => b.get('order') == null)) return;
  const seq = ganttBarsByVisualOrder(tl, bars);
  seq.forEach((b, i) => { if (b.get('order') !== i) b.set('order', i); });
  const layout = ganttRowLayout(tl);
  seq.forEach(b => applyGanttGeometryWithLayout(b, tl, layout));
}

/** Load heal: a GanttTask with NO `order` keeps its MANUAL Y (applyGanttGeometryWithLayout), but the panel places
 *  its row by `order`-sorted `ganttRowLayout` — so an orderless bar paints in the WRONG row vs its label. Stencil
 *  drops produce orderless bars, and a chart built that way scatters. This assigns every bound bar an `order` from
 *  its CURRENT visual (Y) position — preserving the author's layout — whenever ANY bar lacks one, so every bar then
 *  snaps to its panel row. No-op once every bar already has an order. Returns true when it back-filled. */
export function backfillGanttOrders(tl) {
  const bars = timelineBars(tl);
  if (!bars.length || bars.every(b => b.get('order') != null)) return false;
  ganttBarsByVisualOrder(tl, bars).forEach((b, i) => b.set('order', i));
  return true;
}

/** Derive a bar's { start, end } ISO dates from its CURRENT x/width — the inverse of applyGanttGeometry. Used by the
 *  drag/resize write-back (drop a bar a column over → it re-dates) and the load back-fill. Null when there's no
 *  resolvable timeline/axis. */
export function deriveGanttDates(task, tl = ganttTimelineFor(task)) {
  if (!tl) return null;
  const t = axisProps(tl);
  const start = xToDate(t, task.position().x);
  const end = xToDate(t, task.position().x + task.size().width);
  return (start && end) ? { start, end } : null;
}

/** A date read from a DROP point can fall before the axis (xToDate does not clamp): a 240 px bar dropped on the first
 *  column started 90 px over the task list (review S6-2). These move it onto the axis start, the snapped origin, and
 *  a span keeps its duration, as a drag never moves the start. `toEnd` also moves a date past the right edge back onto
 *  that edge (axisEdgeDate, the day after the End Date), for an element added OFF its timeline: a quick add at a
 *  canvas centre far right of the sole timeline grew it up to 104 columns to reach that point (review S6-2
 *  follow-up). Unchanged when the timeline has no axis. */
export function clampGanttDateToAxis(tl, iso, { toEnd = false } = {}) {
  const t = tl && axisProps(tl);
  const o = t && originDate(t);
  const first = o && ((t.viewMode === 'hour' && (o.getHours() || o.getMinutes())) ? localISODateTime(o) : localISODate(o));
  if (first && iso && iso < first) return first;
  const last = toEnd && first && axisEdgeDate(t);
  return last && iso && iso > last ? last : iso;
}
export function clampGanttSpanToAxis(tl, span, { toEnd = false } = {}) {
  // Minutes, not days (hour view, 1.29.0): a 30-minute bar kept its 0 whole days and collapsed.
  const dur = durationMinutes(span.start, span.end);
  let start = clampGanttDateToAxis(tl, span.start);
  const last = toEnd && dur != null && tl && axisEdgeDate(axisProps(tl));
  if (last && addMinutesISO(start, dur) > last) start = clampGanttDateToAxis(tl, addMinutesISO(last, -dur));
  if (start === span.start) return span;
  return { start, end: dur == null ? span.end : addMinutesISO(start, dur) };
}

/** Dates for a bar that was MOVED (not resized): the new start from its x, and the SAME duration as before. Reading
 *  the end back from the pixel width changed short tasks: a bar is drawn at least 8 px wide, so a 0-day task in week
 *  view (or a 2-day one in month view) came back from a one-column drag with a longer span (audit 2026-09-23). */
export function deriveGanttMove(task, tl = ganttTimelineFor(task)) {
  const d = deriveGanttDates(task, tl);
  if (!d) return null;
  const was = task.get('startDate');
  // Day, week and month views snap to days: a bar with a time keeps its time of day on the new day (hour view, 1.29.0).
  const start = (hasTime(was) && !hasTime(d.start)) ? `${d.start}T${was.slice(11, 16)}` : d.start;
  const dur = durationMinutes(was, task.get('endDate'));
  return dur == null ? { start, end: d.end } : { start, end: addMinutesISO(start, dur) };
}

/** Load-migration back-fill (Phase 2): a DATELESS bar bound to a timeline gains start/end dates DERIVED from its
 *  current pixels — so an old (pre-dates) Gantt diagram becomes real schedule DATA (for the Table view / LLM)
 *  WITHOUT moving the bar on screen. No-op if it's already dated or has no resolvable timeline. Returns true when it
 *  back-filled. Called only from migrateNodes (under the load guard → no history / no markDirty). */
export function backfillGanttDates(task, tl = ganttTimelineFor(task)) {
  if (task.get('startDate') && task.get('endDate')) return false;
  const d = deriveGanttDates(task, tl);
  if (!d) return false;
  task.set({ startDate: d.start, endDate: d.end });
  return true;
}

/** A milestone is a point-in-time marker: its `milestoneDate` is the source of truth, just like a bar's start/end.
 *  Position the diamond so its CENTRE sits on that date's column; Y stays MANUAL (the user picks the row). Returns
 *  true when it derived geometry. {gantt:true} marks the move layout-driven so the drag write-back ignores it. */
export function applyGanttMilestoneGeometry(ms, tl = ganttTimelineFor(ms), t = tl && axisProps(tl)) {
  const date = ms.get('milestoneDate');
  if (!date || !tl) return false;
  const x = dateToX(t, date);
  if (x == null) return false;
  ms.position(Math.round(x - ms.size().width / 2), ms.position().y, { gantt: true });
  return true;
}

/** Inverse of applyGanttMilestoneGeometry: a milestone's `milestoneDate` from its current CENTRE x — used by the
 *  drag write-back (drag the diamond a column over → it re-dates). Null when there's no resolvable timeline/axis. */
export function deriveGanttMilestoneDate(ms, tl = ganttTimelineFor(ms)) {
  if (!tl) return null;
  return xToDate(axisProps(tl), ms.position().x + ms.size().width / 2) || null;
}

/** Phase 6: a GanttMarker triangle is a point-in-time marker too — its `markerDate` drives the column (centre on
 *  the date); Y stays manual. Mirrors applyGanttMilestoneGeometry. */
export function applyGanttMarkerGeometry(mk, tl = ganttTimelineFor(mk), t = tl && axisProps(tl)) {
  const date = mk.get('markerDate');
  if (!date || !tl) return false;
  const x = dateToX(t, date);
  if (x == null) return false;
  mk.position(Math.round(x - mk.size().width / 2), mk.position().y, { gantt: true });
  return true;
}
/** Inverse: a marker's `markerDate` from its current CENTRE x (drag write-back). */
export function deriveGanttMarkerDate(mk, tl = ganttTimelineFor(mk)) {
  if (!tl) return null;
  return xToDate(axisProps(tl), mk.position().x + mk.size().width / 2) || null;
}

/** Phase 6: the TIMELINE-LOCAL x (relative to the timeline's own origin, so the view can draw in its SVG coords)
 *  for a date on the axis. Used by GanttTimelineView to draw the `todayDate` line + the GanttGroup span. Null when
 *  unparseable / no axis. */
export function dateToLocalX(tl, date) {
  if (!tl || !date) return null;
  const x = dateToX(axisProps(tl), date);
  return x == null ? null : x - tl.position().x;
}

/** Phase 6: a GanttGroup summary bar LINKED to a timeline group (its `groupId`) AUTO-SPANS that group's tasks —
 *  x+width derive from the earliest task's left edge to the latest task's right edge (date-based via dateToX /
 *  spanWidth, so it never depends on bar-processing order). Y stays MANUAL (the user's row). Returns true when it
 *  spanned; false (manual pixels kept) for an UNLINKED group (no groupId, back-compat), no dated members, or no
 *  axis. */
export function applyGanttGroupGeometry(grp, tl = ganttTimelineFor(grp), t = tl && axisProps(tl)) {
  const gid = grp.get('groupId');
  if (!gid || !tl) return false;
  let left = null, right = null;
  for (const b of timelineBars(tl)) {
    if ((b.get('groupId') || null) !== gid) continue;
    // A repeating bar is a schedule, not a piece of work: it has no span or "% done" to roll up, so its first run
    // made the group bar claim a span nothing fills (owner's latency timeline, 2026-12-03). All-repeating → no bar.
    if (Number(b.get('repeat')?.every) >= 5) continue;
    const s = b.get('startDate'), e = b.get('endDate');
    if (!s || !e) continue;
    const x = dateToX(t, s), w = spanWidth(t, s, e);
    if (x == null || w == null) continue;
    // Round per-bar exactly as applyGanttGeometryWithLayout does (round(x), round(w)) so the group's edges
    // COINCIDE with the member bars' rendered edges instead of drifting a pixel.
    const barLeft = Math.round(x), barRight = Math.round(x) + Math.round(w);
    if (left == null || barLeft < left) left = barLeft;
    if (right == null || barRight > right) right = barRight;
  }
  if (left == null || right == null) return false;
  grp.position(left, grp.position().y, { gantt: true });
  grp.resize(Math.max(8, right - left), grp.size().height, { gantt: true });
  return true;
}

/** Phase 6: the auto summary bar a GROUP ROW draws in the timeline area — the span of every dated task in the
 *  group (min left → max right) plus the duration-weighted % progress across them, in TIMELINE-LOCAL x (so the
 *  view can draw in its own SVG coords). Null when the group has no dated tasks. Mirrors applyGanttGroupGeometry's
 *  per-bar rounding so the summary edges coincide with the member bars. */
export function ganttGroupSummary(tl, gid) {
  if (!tl || !gid) return null;
  const t = axisProps(tl);
  const tx = tl.position().x;
  let left = null, right = null, totalW = 0, doneW = 0;
  for (const b of timelineBars(tl)) {
    if ((b.get('groupId') || null) !== gid) continue;
    // A repeating bar is a schedule, not a piece of work: it has no span or "% done" to roll up, so its first run
    // made the group bar claim a span nothing fills (owner's latency timeline, 2026-12-03). All-repeating → no bar.
    if (Number(b.get('repeat')?.every) >= 5) continue;
    const s = b.get('startDate'), e = b.get('endDate');
    if (!s || !e) continue;
    const x = dateToX(t, s), w = spanWidth(t, s, e);
    if (x == null || w == null) continue;
    const barLeft = Math.round(x), barW = Math.max(0, Math.round(w)), barRight = barLeft + barW;
    if (left == null || barLeft < left) left = barLeft;
    if (right == null || barRight > right) right = barRight;
    totalW += barW;
    doneW += barW * (Math.max(0, Math.min(100, Number(b.get('progress')) || 0)) / 100);
  }
  if (left == null) return null;
  return { x0: left - tx, x1: right - tx, progress: totalW > 0 ? Math.round((doneW / totalW) * 100) : 0 };
}

/** Phase 4.5 / 4.5b.3 load migration: a LEGACY `tasks[]` timeline (label rows, no bound bars) becomes real bars —
 *  one per task row, embedded + dated (a staggered 1-period span from the timeline start, today-fallback) +
 *  ordered — and its legacy GROUP rows become `groups[]` (the task rows carry their `groupId` onto the bar). So old
 *  diagrams (flat OR grouped) get the unified bar+group behaviour, and 4.6 can drop the `tasks[]` fallback.
 *  IDEMPOTENT (skips the moment any bar is bound → re-load never duplicates), and NO-MOVE (only ever CREATES on a
 *  0-bar timeline; existing bars/timelines untouched). `tasks[]` is then CLEARED, and so is a stale one beside bars:
 *  nothing reads it once bars exist, and a kept copy recreated every deleted bar on the next load (review L7).
 *  Called only from migrateNodes (under the load guard → no history / no markDirty). Returns the bars created. */
export function migrateGanttTimeline(tl) {
  if (!tl || tl.get('type') !== 'sf.GanttTimeline' || !tl.graph) return [];
  const tasks = tl.get('tasks') || [];
  if (timelineBars(tl).length > 0) {                                  // (b)+(c): already has bars → skip (idempotent)
    if (tasks.length) tl.set('tasks', []);
    return [];
  }
  const taskRows = tasks.filter(r => r && r.type !== 'group');
  if (!taskRows.length) return [];

  // 4.5b.3: legacy group ROWS → groups[] (preserve order). A task row's `groupId` already references a group
  // row's id, so the created bar's groupId binds to the right new group. Set once (no-dirty under the load guard).
  const groupRows = tasks.filter(r => r && r.type === 'group');
  if (groupRows.length && !(tl.get('groups') || []).length) {
    tl.set('groups', groupRows.map((g, gi) => ({ id: g.id, label: g.label || 'Group', color: g.color || '#5B5FC7', order: gi })));
  }

  const vm = tl.get('viewMode') || 'week';
  const base = new Date((tl.get('startDate') || localISODate(new Date())) + 'T00:00:00');   // empty startDate → today
  const span = (k) => {
    const s = new Date(base), e = new Date(base);
    if (vm === 'day')        { s.setDate(base.getDate() + k);     e.setDate(base.getDate() + k + 1); }
    else if (vm === 'month') { s.setMonth(base.getMonth() + k);   e.setMonth(base.getMonth() + k + 1); }
    else                     { s.setDate(base.getDate() + k * 7); e.setDate(base.getDate() + (k + 1) * 7); }
    return { start: localISODate(s), end: localISODate(e) };
  };

  const created = [];
  taskRows.forEach((row, k) => {
    const label = row.label || 'Task';
    const { start, end } = span(k);
    const bar = new joint.shapes.sf.GanttTask({
      order: k, groupId: row.groupId || null, taskLabel: label, startDate: start, endDate: end,
      attrs: { label: { text: label }, progressBar: { fill: row.color || '#1D73C9' } },
    });
    tl.graph.addCell(bar);
    tl.embed(bar);
    if (!applyGanttGeometry(bar, tl)) bar.position(tl.position().x + (tl.get('taskListWidth') || 200), orderToY(tl, k), { gantt: true });
    created.push(bar);
  });
  tl.set('tasks', []);
  return created;
}

/** Load heal (review L2, 2026-10-15): a timeline's End Date is the last day its axis draws (axisEndDate). It was the
 *  right edge, and before that the date typed or the unsnapped start plus the periods, so a saved End Date can be a
 *  day or more past the drawn axis. The axis itself comes from `startDate` + `numPeriods`, never `endDate`, so an
 *  old save draws the same columns; this only re-derives the field from them. No-op without a valid start. Called
 *  only from migrateNodes (under the load guard: no history, no markDirty). Returns true when it changed the date. */
export function healTimelineEndDate(tl) {
  if (!tl || tl.get('type') !== 'sf.GanttTimeline') return false;
  const end = axisEndDate(axisProps(tl));
  if (!end || tl.get('endDate') === end) return false;
  tl.set('endDate', end);
  return true;
}

/** Pasted / duplicated / template-dropped Gantt bars arrive with their source's `order`, and nothing re-laid the
 *  timeline: two bars claimed one row, every label below it sat a row off its bar, and the copy floated off its row
 *  and dates until a drag or a reload (audit 2026-09-23). Bind each new bar to its timeline and re-sequence by
 *  position. `cellJsons` are the inserted cells' JSON (only their `type`/`id` are read). Call inside the insert's
 *  history batch. */
export function reslotInsertedGanttBars(graph, cellJsons) {
  const timelines = new Set();
  for (const json of cellJsons || []) {
    if (!json || json.type !== 'sf.GanttTask') continue;
    const cell = graph.getCell(json.id);
    const tl = cell && ganttTimelineFor(cell);
    if (!tl) continue;
    if (!cell.get('parent')) tl.embed(cell);
    timelines.add(tl);
  }
  for (const tl of timelines) resequenceGanttOrders(tl);
}

/** The Clone and Cmd+D half of the above (review D4, 2026-10-15; insertSubtreeClones in js/clipboard.js runs it for
 *  each cloned root). A cloned bar, milestone or marker whose timeline was not copied arrives unparented, so with more
 *  than one timeline ganttTimelineFor could not find its timeline: embed it in its SOURCE's timeline first (unless the
 *  clone already sits in a cloned one). A bar then re-slots; a milestone or marker is dated where it landed
 *  (redateGanttPoint). No-op for any other type. Call inside the clone's history batch. */
export function reslotClonedGanttItem(source, clone) {
  const type = clone?.get('type');
  if (!GANTT_TIMELINE_ITEMS.has(type) || !clone.graph) return;
  const tl = source?.getParentCell?.();
  if (!clone.get('parent') && tl && tl.get('type') === 'sf.GanttTimeline') tl.embed(clone);
  if (type === 'sf.GanttTask') reslotInsertedGanttBars(clone.graph, [{ type, id: clone.id }]);
  else redateGanttPoint(clone);
}

/** A milestone or day marker that arrives at an offset (a Clone or Cmd+D copy) takes the date where it sits, centres on
 *  that date's column and snaps to the nearest row centre, as a dragged one does; a date past the right edge grows the
 *  timeline, as a drag does. A cloned point kept its source's date while it sat a width to the right, off the column
 *  its dashed line marks (port 1d4edbe1b). */
export function redateGanttPoint(el, tl = ganttTimelineFor(el)) {
  if (!tl) return;
  const isMs = el.get('type') === 'sf.GanttMilestone';
  const d = isMs ? deriveGanttMilestoneDate(el, tl) : deriveGanttMarkerDate(el, tl);
  if (d) el.set(isMs ? 'milestoneDate' : 'markerDate', d);
  growTimelineToFitDates(tl);
  if (isMs) applyGanttMilestoneGeometry(el, tl); else applyGanttMarkerGeometry(el, tl);
  const sy = snapGanttRowCentreY(tl, el.position().y + el.size().height / 2);
  if (sy != null) el.position(el.position().x, Math.round(sy - el.size().height / 2), { gantt: true });
}
