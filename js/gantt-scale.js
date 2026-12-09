// Pure date<->pixel mapping for the Gantt timeline axis. Zero-dependency leaf, unit-tested (tests/gantt-scale.test.js).
//
// This is the INVERSE of the column math in GanttTimelineView._renderColumns (shapes.js): the date columns are
// equal-width — colW = (width - taskListWidth) / numPeriods — starting from a SNAPPED origin (week → back to
// weekStartDay; month → 1st-of-month; day → unchanged). A task bar's absolute x is therefore
//   timeline.x + taskListWidth + periodsFromOrigin(date) * colW
// and xToDate is the inverse (for drag write-back). `t` is a plain props bag pulled from the timeline MODEL
//   { x, width, taskListWidth, numPeriods, viewMode, startDate, weekStartDay, rowsLen }
// so these functions stay pure (no JointJS, no Date.now) and testable. They return null when geometry can't be
// derived (no/invalid startDate) — the caller then falls back to the bar's manual pixel position (back-compat).
//
// HOUR VIEW (1.29.0, the Data 360 latency timeline): `viewMode: 'hour'` draws one column per hour, and a date may
// carry a time, 'YYYY-MM-DDTHH:MM' (local, no zone). Positions count WALL-CLOCK time (calendar days x 24 + the hour),
// as day view counts calendar days: a clock change neither adds nor drops a column. Drag snaps to SNAP_MINUTES. A
// date without a time is midnight, so every saved chart, and every day / week / month view, maps exactly as before.

const DAY_MS = 86400000;
export const SNAP_MINUTES = 15;   // hour view: drag, resize and drops land on quarter hours (owner, 2026-12-03)
const wrap7 = (n) => ((Number(n) % 7) + 7) % 7;
const daysInMonth = (y, m) => new Date(y, m + 1, 0).getDate();

/** Width (px) of the left task-list panel: `taskListWidth` (default 200) when the timeline draws any row, 0 when it
 *  draws none. `rowsLen` is `ganttRowLayout(tl).length` (group headers AND bars), the count the view reserves the
 *  panel by. Counting bars alone put the axis 200 px left of the drawn columns on a phases-only timeline, and the
 *  legacy `tasks[]` count reserved a panel the view never drew (review L4/L7, 2026-10-15). */
export function leftOffset(t) {
  return (t.rowsLen || 0) > 0 ? (t.taskListWidth || 200) : 0;
}

/** Pixels per period column. */
export function colWidth(t) {
  return (t.width - leftOffset(t)) / (t.numPeriods || 12);
}

/** A 'YYYY-MM-DD' or 'YYYY-MM-DDTHH:MM' string as a LOCAL Date, or null. A date alone is local midnight (the old
 *  `iso + 'T00:00:00'` idiom); a date-time without a zone is local time in every engine. */
export function parseISO(iso) {
  if (!iso || typeof iso !== 'string') return null;
  const d = new Date(iso.includes('T') ? iso : iso + 'T00:00:00');
  return isNaN(d.getTime()) ? null : d;
}
/** True when the value carries a time ('YYYY-MM-DDTHH:MM'). */
export const hasTime = (iso) => typeof iso === 'string' && /T\d{2}:\d{2}/.test(iso);
const minuteOfDay = (d) => d.getHours() * 60 + d.getMinutes();

// RELATIVE AXIS (1.30.0; owner, 2026-12-08, a plan counted from its start: an IP or a domain warm-up): `relativeAxis`
// labels the columns Day 1..n, Week 1..n or Month 1..n instead of dates. The dates stay underneath (drag, the Table
// view, dependencies and growth all keep working on them); the timeline's start is Day 1. In week view the columns then
// start on the start's own weekday, so Day 1 is always the first column. Hour view keeps its clock times.

/** The weekday a week column starts on (0-6): the timeline's `weekStartDay`, or on a relative axis its start's own. */
export function weekStartOf(t) {
  if (t.relativeAxis) { const d = parseISO(t.startDate); if (d) return d.getDay(); }
  return wrap7(t.weekStartDay ?? 1);
}
/** True when the axis counts from its start (Day 1..n) rather than showing dates. Never in hour view. */
export const isRelativeAxis = (t) => !!t?.relativeAxis && (t.viewMode || 'week') !== 'hour';

/** The snapped column origin as a local Date, or null when startDate is missing/invalid: local midnight, except in
 *  hour view, where a start with a time begins the axis at that hour. */
export function originDate(t) {
  const d = parseISO(t.startDate);
  if (!d) return null;
  const vm = t.viewMode || 'week';
  if (vm === 'hour') { d.setMinutes(0, 0, 0); return d; }
  d.setHours(0, 0, 0, 0);
  if (vm === 'week') {
    const wsd = weekStartOf(t);
    d.setDate(d.getDate() - ((d.getDay() - wsd + 7) % 7));   // back to the configured first-day-of-week
  } else if (vm === 'month') {
    d.setDate(1);
  }
  return d;
}

/** Periods (fractional columns) from origin to date, in the timeline's view unit. */
// Whole CALENDAR days between two local-midnight dates. Elapsed milliseconds are not days across a DST change (a 23 h
// or 25 h day), which put every bar, milestone and the today-line 1/24 of a column off the grid after the clocks
// changed (audit 2026-09-23). Plain dates: counted on their calendar fields, in UTC, where every day is 24 h.
const calendarDays = (a, b) =>
  (Date.UTC(b.getFullYear(), b.getMonth(), b.getDate()) - Date.UTC(a.getFullYear(), a.getMonth(), a.getDate())) / DAY_MS;

// Wall-clock days between two local Dates: whole calendar days plus the difference in time of day. A date-only value
// is midnight, so between two plain dates this is calendarDays exactly.
const wallDays = (a, b) => calendarDays(a, b) + (minuteOfDay(b) - minuteOfDay(a)) / 1440;

function periodsFromOrigin(origin, date, viewMode) {
  if (viewMode === 'hour') return wallDays(origin, date) * 24;
  if (viewMode === 'day') return wallDays(origin, date);
  if (viewMode === 'month') {
    const months = (date.getFullYear() - origin.getFullYear()) * 12 + (date.getMonth() - origin.getMonth());
    // month-aware fraction (a time of day counts as part of its day)
    return months + (date.getDate() - 1 + minuteOfDay(date) / 1440) / daysInMonth(date.getFullYear(), date.getMonth());
  }
  return wallDays(origin, date) / 7;   // week
}

/** Absolute canvas X for an ISO date (YYYY-MM-DD) on the timeline, or null when not derivable. */
export function dateToX(t, iso) {
  const origin = originDate(t);
  if (!origin || !iso) return null;
  const date = parseISO(iso);
  if (!date) return null;
  return (t.x || 0) + leftOffset(t) + periodsFromOrigin(origin, date, t.viewMode || 'week') * colWidth(t);
}

/** How many whole periods the axis needs so `endISO` is on it (dateToX(endISO) <= the right edge): counted from the
 *  SNAPPED origin, the columns the view draws, with a partial period rounded up. Calendar days, so a DST change adds
 *  no column. Null when either date is missing or invalid. The inverse of axisEdgeDate. Counting from the unsnapped
 *  start left a mid-month or mid-week End Date off the axis, and elapsed milliseconds added a column across the
 *  autumn clock change (review L2, L9). */
export function periodsToReach(t, endISO) {
  const origin = originDate(t);
  if (!origin || !endISO) return null;
  const end = parseISO(endISO);
  if (!end) return null;
  return Math.ceil(periodsFromOrigin(origin, end, t.viewMode || 'week'));
}

/** The `numPeriods` an axis must grow to so `endISO` is on it, or null when it already is. A date inside the last
 *  column, or exactly on the right edge, needs nothing: the old rule grew on `reach >= numPeriods`, so any date edit
 *  on a plan that filled the axis added a column and moved the End Date (review S6-3). Past the edge it is the periods
 *  to reach the date plus `spare` columns (one by default), capped at `max` and never below the current count. */
export function grownPeriods(t, endISO, max, spare = 1) {
  const reach = periodsToReach(t, endISO);
  const cur = Number(t.numPeriods) || 12;
  if (reach == null || reach <= cur) return null;
  const needed = Math.min(reach + spare, Math.max(cur, max));
  return Number.isFinite(needed) && needed > cur ? needed : null;
}

/** The date `n` whole periods after the snapped origin, as YYYY-MM-DD: the left edge of column `n`. Null when the start
 *  is missing or invalid. A starter plan dates its phases with this: counted from the UNSNAPPED start, the last phase
 *  ran up to six days past the right edge on any day but the week's first (review S6-1). */
export function periodDate(t, n) {
  const d = originDate(t);
  if (!d) return null;
  const k = Math.round(Number(n) || 0);
  const vm = t.viewMode || 'week';
  if (vm === 'hour') return toISOTime(wallAddMinutes(d, k * 60));
  if (vm === 'day') d.setDate(d.getDate() + k);
  else if (vm === 'month') d.setMonth(d.getMonth() + k);   // the origin is the 1st, so no month-end overflow
  else d.setDate(d.getDate() + k * 7);
  return toISO(d);
}

/** How many whole periods the axis needs to DRAW `endISO`'s day: the periods that reach the day after it. A timeline's
 *  End Date is inclusive (owner call, review L2, 2026-10-15): End 10 Jun in day view draws the 10 Jun column, and in
 *  week or month view the week or month it falls in. Null when either date is missing or invalid. The inverse of
 *  axisEndDate. */
export function periodsThrough(t, endISO) {
  // The End Date is a day in every view: in hour view it draws every hour of that day.
  return periodsToReach(t, addDaysISO(dateOnly(endISO), 1));
}

/** The date at the axis's right edge: the snapped origin plus `numPeriods` periods, as YYYY-MM-DD. A bar's `endDate`
 *  is an edge too, so a bar that ends here fills the last column. Null when the start is missing or invalid. */
export function axisEdgeDate(t) {
  return periodDate(t, Number(t.numPeriods) || 12);
}

/** The last day the axis draws, the day before its right edge, as YYYY-MM-DD: a timeline's End Date. Null when the
 *  start is missing or invalid. Until review L2 the End Date was the edge itself, so its own day was not drawn. */
export function axisEndDate(t) {
  // Hour view: the day of the last drawn hour (the End Date field stays a day; Periods counts the hours).
  if ((t.viewMode || 'week') === 'hour') return dateOnly(periodDate(t, (Number(t.numPeriods) || 12) - 1));
  const edge = axisEdgeDate(t);
  return edge && addDaysISO(edge, -1);
}

/** Width (px) of a [startISO, endISO] span on the timeline (clamped >= 0), or null when not derivable. */
export function spanWidth(t, startISO, endISO) {
  const a = dateToX(t, startISO), b = dateToX(t, endISO);
  if (a == null || b == null) return null;
  return Math.max(0, b - a);
}

const pad2 = (n) => String(n).padStart(2, '0');
const toISO = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const toISOTime = (d) => `${toISO(d)}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
/** The date part of a value: 'YYYY-MM-DD'. */
export const dateOnly = (iso) => (typeof iso === 'string' ? iso.slice(0, 10) : iso);
// `minutes` of WALL-CLOCK time after `d`: whole days on the calendar, then the time of day, so 24 h after 10:00 is
// 10:00 the next day even across a clock change (the grid's own arithmetic).
function wallAddMinutes(d, minutes) {
  const total = minuteOfDay(d) + Math.round(minutes);
  const days = Math.floor(total / 1440), rest = total - days * 1440;
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, Math.floor(rest / 60), rest % 60);
}

/** Inverse of dateToX: the ISO date (YYYY-MM-DD) at absolute canvas X, snapped to whole days. For drag write-back. */
export function xToDate(t, x) {
  const origin = originDate(t);
  if (!origin) return null;
  const cw = colWidth(t);
  if (!(cw > 0)) return null;
  const cols = ((x || 0) - (t.x || 0) - leftOffset(t)) / cw;
  const d = new Date(origin);
  const vm = t.viewMode || 'week';
  if (vm === 'hour') {   // quarter hours, as a date-time
    const steps = 60 / SNAP_MINUTES;
    return toISOTime(wallAddMinutes(d, (Math.round(cols * steps) / steps) * 60));
  }
  if (vm === 'day') d.setDate(d.getDate() + Math.round(cols));
  else if (vm === 'week') d.setDate(d.getDate() + Math.round(cols * 7));
  else {   // month: advance whole months, then the day-fraction within the landed month
    const whole = Math.floor(cols);
    d.setMonth(d.getMonth() + whole);
    d.setDate(Math.round((cols - whole) * daysInMonth(d.getFullYear(), d.getMonth())) + 1);
  }
  return toISO(d);
}

// Phase 5 (Table view): pure whole-day arithmetic on YYYY-MM-DD strings, parsed at LOCAL midnight (the
// gantt-layout ISO idiom) so there's no UTC off-by-one. `durationDays` = end − start in days (a bar's span);
// `addDaysISO` = start + N days, the inverse used when the table edits Duration.
export function durationDays(startISO, endISO) {
  const m = durationMinutes(startISO, endISO);
  return m == null ? null : Math.round(m / 1440);
}
/** Days after a date, keeping its time of day when it has one. */
export function addDaysISO(startISO, days) {
  if (!startISO) return startISO;
  const d = parseISO(startISO);
  if (!d) return startISO;
  d.setDate(d.getDate() + Math.round(Number(days) || 0));
  return hasTime(startISO) ? toISOTime(d) : toISO(d);
}
/** On a relative axis: the day a date falls on, counted from the axis's first day (Day 1), or null. A time of day
 *  counts within its day. */
export function relativeDay(t, iso) {
  const o = originDate(t), d = parseISO(iso);
  if (!o || !d) return null;
  return Math.floor(wallDays(o, d)) + 1;
}
/** The last day a bar covers, counted as `relativeDay` does: its `endDate` is an edge (the day after its last day), so
 *  the day before it, and never before the bar's own first day. */
export function relativeEndDay(t, startISO, endISO) {
  const s = relativeDay(t, startISO), e = relativeDay(t, endISO);
  if (e == null) return s;
  const last = hasTime(endISO) ? e : e - 1;
  return s == null ? last : Math.max(s, last);
}
/** The date of relative day `n` ('YYYY-MM-DD'), the inverse of `relativeDay`. Null without a start. */
export function relativeDayISO(t, n) {
  const o = originDate(t);
  if (!o || !Number.isFinite(Number(n))) return null;
  o.setDate(o.getDate() + Math.round(Number(n)) - 1);
  return toISO(o);
}

/** Wall-clock minutes from one value to another (dates are midnight). Null when either is missing or invalid. */
export function durationMinutes(startISO, endISO) {
  const s = parseISO(startISO), e = parseISO(endISO);
  if (!s || !e) return null;
  return Math.round(wallDays(s, e) * 1440);
}
/** `minutes` of wall-clock time after a value. A date stays a date when the result lands on midnight and the input
 *  had no time, so a whole-day move of a plain-date bar writes plain dates, as before. */
export function addMinutesISO(startISO, minutes) {
  const d = parseISO(startISO);
  if (!d) return startISO;
  const r = wallAddMinutes(d, Number(minutes) || 0);
  return !hasTime(startISO) && minuteOfDay(r) === 0 ? toISO(r) : toISOTime(r);
}

/** A Date as its LOCAL calendar day, 'YYYY-MM-DD'. `toISOString().slice(0, 10)` is the UTC day: for a date built at
 *  local midnight it is the PREVIOUS day in every UTC+ zone, so a timeline's End Date came out a day early in Warsaw,
 *  Tokyo or Sydney and the saved value depended on where its author sat (audit 2026-09-23). */
export function localISODate(d) { return toISO(d); }
/** A Date as its LOCAL date and time, 'YYYY-MM-DDTHH:MM' (hour view). */
export function localISODateTime(d) { return toISOTime(d); }

// ── Repeating bars (1.29.0, the latency timeline's scheduled runs) ────────────────────────────────────────────────
// A bar's `repeat` = { every: minutes, from?: 'HH:MM', to?: 'HH:MM', days?: [0-6, Sunday = 0] }. Its own start/end is
// the FIRST run; it repeats every `every` minutes of WALL-CLOCK time (a daily 02:00 run stays at 02:00 across a clock
// change), keeping the runs that start inside the daily window [from, to) (an overnight window, 22:00-06:00, wraps)
// and on the listed weekdays. Every 5 minutes at least.
const hhmm = (v) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(v || '')); return m ? Math.min(1439, +m[1] * 60 + +m[2]) : null; };
/** The runs AFTER the first, up to (not including) `untilISO`: [{ start, end }] as 'YYYY-MM-DDTHH:MM'. At most `cap`. */
export function repeatRuns(startISO, endISO, repeat, untilISO, cap = 1000) {
  const every = Math.round(Number(repeat?.every) || 0);
  const s = parseISO(startISO), u = parseISO(untilISO);
  const dur = durationMinutes(startISO, endISO);
  if (!s || !u || dur == null || every < 5) return [];
  const from = hhmm(repeat.from), to = hhmm(repeat.to);
  const inWindow = (m) => (from == null || to == null || from === to) ? true : from < to ? (m >= from && m < to) : (m >= from || m < to);
  const days = Array.isArray(repeat.days) && repeat.days.length ? new Set(repeat.days.map(Number)) : null;
  const out = [];
  for (let k = 1; k <= 20000 && out.length < cap; k++) {
    const t = wallAddMinutes(s, k * every);
    if (t >= u) break;
    if (!inWindow(minuteOfDay(t)) || (days && !days.has(t.getDay()))) continue;
    out.push({ start: toISOTime(t), end: toISOTime(wallAddMinutes(t, Math.max(0, dur))) });
  }
  return out;
}
/** Plain words for a repeat: "every 6 h, 06:00-22:00, Mon-Fri". '' when it does not repeat. */
export function repeatLabel(repeat) {
  const every = Math.round(Number(repeat?.every) || 0);
  if (every < 5) return '';
  const unit = every % 10080 === 0 ? `${every / 10080} wk` : every % 1440 === 0 ? `${every / 1440} d` : every % 60 === 0 ? `${every / 60} h` : `${every} min`;
  const parts = [`every ${unit}`];
  if (hhmm(repeat.from) != null && hhmm(repeat.to) != null && repeat.from !== repeat.to) parts.push(`${repeat.from}-${repeat.to}`);
  const d = Array.isArray(repeat.days) ? [...new Set(repeat.days.map(Number))].sort().join(',') : '';
  if (d === '1,2,3,4,5') parts.push('Mon-Fri');
  else if (d === '0,6') parts.push('Sat-Sun');
  else if (d && d !== '0,1,2,3,4,5,6') parts.push(d.split(',').map((x) => ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][x]).join(' '));
  return parts.join(', ');
}

