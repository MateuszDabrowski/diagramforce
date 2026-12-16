// latency-convert.js - Data 360 LATENCY (1.29.0; Documentation/backlog/latency-timeline.md, phase 5): the five
// list GETs (data streams, identity resolution rulesets, calculated insights, segments, activations) and a record's
// path through them -> a Gantt hour view of when that record is usable. Each picked element is a row whose bar repeats
// on its schedule as configured in the org; a record arriving at a given time waits at each stage for the first run
// that starts after the previous stage is done, and the path's milestones and amber links show those runs.
//
// Shared byte-identically with the Claude plugin's CLI (scripts/latency-to-diagramforce.mjs), so IMPORT-FREE and
// throw-only (dev/tests/skill-sync.test.js). Times are wall-clock times in the runtime's own time zone: a data stream's
// UTC hours are converted on the arrival day, and every run is stepped in wall-clock time, as the app's repeat does.

export const LATENCY_API = '/services/data/v65.0/ssot';
/** The five GETs, each one page: the largest page the endpoint allows (data streams 200 a page, the others 200). */
export const LATENCY_REQUESTS = [
  { key: 'streams', label: 'Data streams', path: `${LATENCY_API}/data-streams?limit=200` },
  { key: 'rulesets', label: 'Identity resolution rulesets', path: `${LATENCY_API}/identity-resolutions` },
  { key: 'insights', label: 'Calculated insights', path: `${LATENCY_API}/calculated-insights?batchSize=200&offset=0` },
  { key: 'segments', label: 'Segments', path: `${LATENCY_API}/segments?batchSize=200` },
  { key: 'activations', label: 'Activations', path: `${LATENCY_API}/activations?batchSize=200` },
];

// How long a run takes, in minutes. The API gives last-run times, not durations, so these are editable defaults: the
// bars can be resized after the import.
export const RUN_MINUTES = Object.freeze(Object.assign(Object.create(null), { stream: 15, streaming: 5, ruleset: 60, insight: 30, segment: 30, activation: 30 }));
// The stage colours of the official template, so an import and the template read alike.
const STAGE = Object.freeze(Object.assign(Object.create(null), {
  stream: { group: 'g-ingest', label: 'Ingest', color: '#1D73C9' },
  ruleset: { group: 'g-unify', label: 'Unify', color: '#008B46' },
  insight: { group: 'g-insight', label: 'Insights', color: '#8467C9' },
  segment: { group: 'g-segment', label: 'Segment', color: '#BE5C2A' },
  activation: { group: 'g-activate', label: 'Activate', color: '#DA4E55' },
}));
const RECORD_COLOR = '#D17E0B';
const MAX_HOURS = 104;   // the Periods control's own maximum (gantt-layout.js GANTT_MAX_PERIODS)
const COL_W = 54, LIST_W = 260, ROW_H = 48, HEADER_H = 48;

// ── Reading the paste ────────────────────────────────────────────────────────────────────────────────────────────

/** JSON documents pasted one after another (the five responses), skipping any text between them, such as the banner
 *  the sf CLI prints before its output on some versions. */
export function splitJsonDocuments(text) {
  const s = String(text || '');
  const docs = [];
  let i = 0;
  while (i < s.length) {
    const start = s.slice(i).search(/[[{]/);
    if (start < 0) break;
    let j = i + start, depth = 0, inStr = false;
    for (; j < s.length; j++) {
      const c = s[j];
      if (inStr) { if (c === '\\') j++; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true;
      else if (c === '{' || c === '[') depth++;
      else if (c === '}' || c === ']') { depth--; if (depth === 0) break; }
    }
    docs.push(JSON.parse(s.slice(i + start, j + 1)));
    i = j + 1;
  }
  return docs;
}

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
/** The five lists out of the pasted documents (or a composite response holding them). Null when none is there. */
export function latencySets(docs) {
  const sets = { streams: null, rulesets: null, insights: null, segments: null, activations: null };
  const add = (key, items) => { sets[key] = [...(sets[key] || []), ...items]; };
  const take = (d) => {
    if (Array.isArray(d)) { d.forEach(take); return; }
    if (!isObj(d) || d.graph || d.diagramType) return;
    if (Array.isArray(d.compositeResponse)) { d.compositeResponse.forEach((r) => take(r?.body)); return; }
    if (Array.isArray(d.dataStreams)) add('streams', d.dataStreams.filter(isObj));
    else if (Array.isArray(d.identityResolutions)) add('rulesets', d.identityResolutions.filter(isObj));
    else if (isObj(d.collection) && Array.isArray(d.collection.items)
      && d.collection.items.every((x) => isObj(x) && ('publishScheduleInterval' in x || 'calculatedInsightStatus' in x))) add('insights', d.collection.items);
    else if (Array.isArray(d.segments) && d.segments.every((x) => isObj(x) && ('marketSegmentId' in x || 'segmentOnApiName' in x || 'publishInterval' in x))) add('segments', d.segments);
    else if (Array.isArray(d.activations) && d.activations.every((x) => isObj(x) && ('refreshType' in x || 'lastPublishStatus' in x || 'developerName' in x))) add('activations', d.activations);
  };
  docs.forEach(take);
  return Object.values(sets).some(Boolean) ? sets : null;
}

/** True when a paste holds at least one of the five lists (and no Diagramforce diagram). */
export function looksLikeLatencyJson(text) {
  const t = String(text || '').trim();
  if (!/^[\s\S]{0,4000}?[[{]/.test(t) || !/"(dataStreams|identityResolutions|segments|activations|collection)"\s*:/.test(t)) return false;
  try { return !!latencySets(splitJsonDocuments(t)); } catch { return false; }
}

// ── Schedules ────────────────────────────────────────────────────────────────────────────────────────────────────
// A schedule is { every, at, from?, to?, days?, utc?, text } (a run every `every` minutes of wall-clock time, one at the
// time of day `at`, only inside the daily window and on the listed weekdays, 0 = Sunday), { follows: 'segment' }, or
// { none: true, text } when nothing runs on its own. `text` says what the org holds, in words.

const pad = (n) => String(n).padStart(2, '0');
/** A schedule's words inside a sentence: lower case first, but an acronym ("CRM connector") stays. */
const inline = (t) => (/^[A-Z]{2}/.test(t) ? t : String(t).charAt(0).toLowerCase() + String(t).slice(1));
const hhmm = (h, m = 0) => `${pad(h)}:${pad(m)}`;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const dayIndex = (v) => { const i = WEEKDAYS.findIndex((d) => d.toLowerCase() === String(v || '').toLowerCase()); return i < 0 ? null : i; };
const norm = (v) => String(v || '').toUpperCase().replace(/[^A-Z]/g, '');
const EVERY_WORDS = Object.assign(Object.create(null), { 5: 'every 5 minutes', 15: 'every 15 minutes', 60: 'every hour', 240: 'every 4 hours', 360: 'every 6 hours', 720: 'every 12 hours', 1440: 'every 24 hours' });
export const everyText = (min) => EVERY_WORDS[min] || (min % 60 ? `every ${min} minutes` : `every ${min / 60} hours`);
const timeOf = (v) => {   // { hour, minute } or "HH:MM" -> "HH:MM", else null
  if (isObj(v) && Number.isInteger(v.hour)) return hhmm(v.hour, Number(v.minute) || 0);
  const m = /^(\d{1,2}):(\d{2})/.exec(String(v || ''));
  return m ? hhmm(Number(m[1]), Number(m[2])) : null;
};
/** The time of day of a date-time string: "2026-12-07T22:00" (no zone: the org's own wall time) or an ISO instant. */
const clockOf = (iso) => {
  const s = String(iso || '');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) return null;
  if (/(Z|[+-]\d{2}:?\d{2})$/.test(s)) { const d = new Date(s); return isNaN(d) ? null : hhmm(d.getHours(), d.getMinutes()); }
  return s.slice(11, 16);
};

const STREAM_KIND = Object.assign(Object.create(null), { SalesforceDotCom: 'CRM data stream', StreamingApp: 'web and mobile data stream', IngestApi: 'Ingestion API data stream',
  AmazonS3: 'Amazon S3 data stream', S3: 'Amazon S3 data stream', AzureBlobStorage: 'Azure Blob data stream', GoogleCloudStorage: 'Google Cloud Storage data stream',
  MarketingCloud: 'Marketing Cloud data stream', SFTP: 'SFTP data stream' });
const STREAMING = new Set(['StreamingApp', 'IngestApi', 'MobileApp', 'WebApp']);

export function streamSchedule(s) {
  const f = s?.refreshConfig?.frequency || {};
  const type = norm(f.frequencyType);
  const conn = s?.connectorInfo?.connectorType || '';
  const hours = (Array.isArray(f.hours) ? f.hours : []).filter((h) => Number.isInteger(h) && h >= 0 && h < 24).sort((a, b) => a - b);
  // The API sends its own spellings beside the documented ones (a dev org, 2026-12-03): BATCH on the CRM connector and
  // MINUTES_5 on a connector-framework stream, upper case throughout.
  const minutes = /^MINUTES?_?(\d+)$/i.exec(String(f.frequencyType || ''));
  if (minutes) { const n = Math.max(5, Number(minutes[1])); return { every: n, at: '00:00', text: `Every ${n} minutes` }; }
  if (STREAMING.has(conn) && (!type || type === 'NONE')) return { every: 5, at: '00:00', streaming: true, text: 'Streaming, in micro-batches about every 3 minutes' };
  // Zero copy: Data 360 reads the source when a job runs, so a record is there as soon as the source has it.
  if (s?.dataStreamType === 'EXTERNAL' && (!type || type === 'NONE')) return { every: 5, at: '00:00', streaming: true, text: 'Zero copy: read live from the source' };
  if (conn === 'SalesforceDotCom' && (!type || type === 'BATCH' || type === 'NONE' || type === 'MINUTELY')) return { every: 15, at: '00:00', text: 'CRM connector: a batch every 10 to 15 minutes' };
  if (type === 'MINUTELY') return { every: 15, at: '00:00', text: 'Every few minutes (cloud storage runs every 5, 15 or 30)' };
  if (type === 'HOURLY') return { every: 60, at: hhmm(0, 0), text: 'Hourly' };
  if (type === 'DAILY' || type === 'WEEKLY') {
    const h = hours.length ? hours : [0];
    // Hours evenly spread over the day (0 and 12) are one run every 24 / n hours; otherwise the first hour daily.
    const gaps = h.map((x, i) => (h[(i + 1) % h.length] - x + 24) % 24 || 24);
    const even = h.length > 1 && gaps.every((g) => g === gaps[0]);
    const every = even ? gaps[0] * 60 : 1440;
    const at = hhmm(h[0]);
    const dow = dayIndex(f.refreshDayOfWeek);
    if (type === 'WEEKLY') return { every: 1440, at, utc: true, days: dow == null ? undefined : [dow], text: `Weekly${dow == null ? '' : ` on ${WEEKDAYS[dow]}`} at ${at} UTC` };
    return { every, at, utc: true, text: `Daily at ${h.map((x) => hhmm(x)).join(', ')} UTC` };
  }
  if (type === 'MONTHLY' || type === 'MONTHLYRELATIVE') return { none: true, text: 'Monthly: longer than this timeline' };
  if (type === 'NONE') return { none: true, text: 'Not scheduled' };
  return { none: true, text: type ? `${f.frequencyType}: no schedule this timeline can read` : 'No schedule in the org' };
}

export function rulesetSchedule(r, at = '03:00') {   // a raw ruleset, or the model's (its `auto`)
  return (r?.auto ?? r?.doesRunAutomatically)
    ? { every: 1440, at, varies: true, text: 'Runs automatically, at most once a day, at a varying time' }
    : { none: true, text: 'Does not run automatically' };
}

const INTERVAL_MIN = Object.assign(Object.create(null), { ONE: 60, FOUR: 240, SIX: 360, TWELVE: 720, TWENTYFOUR: 1440 });
export function insightSchedule(ci) {
  const v = norm(ci?.publishScheduleInterval);
  const at = clockOf(ci?.publishScheduleStartDateTime) || '00:00';
  if (INTERVAL_MIN[v]) return { every: INTERVAL_MIN[v], at, text: `${everyText(INTERVAL_MIN[v]).replace(/^e/, 'E')}, from ${at}` };
  if (v === 'STREAMING') return { every: 5, at: '00:00', streaming: true, text: 'Streaming insight' };
  if (v === 'SYSTEMMANAGED') return { none: true, text: 'Managed by Data 360: no schedule to read' };
  if (v === 'EXTERNALLYMANAGED') return { none: true, text: 'Run from outside Data 360' };
  return { none: true, text: 'Not scheduled' };
}

export function segmentSchedule(seg) {
  const info = isObj(seg?.publishScheduleInfo) ? seg.publishScheduleInfo : null;
  const startAt = clockOf(seg?.publishScheduleStartDateTime);
  const freq = norm(info?.frequency);
  if (info && freq && freq !== 'NONE') {
    const iv = Number(info.interval) || null;
    const days = (Array.isArray(info.daysOfWeek) ? info.daysOfWeek : Array.isArray(info.daysOfWeek?.daysOfWeek) ? info.daysOfWeek.daysOfWeek : [])
      .map(dayIndex).filter((d) => d != null);
    const from = timeOf(info.runFrom), to = timeOf(info.runTo);
    const at = timeOf(info.timeInfo) || from || startAt || '00:00';
    const out = (every, text) => ({ every, at, ...(from && to ? { from, to } : {}), ...(days.length && days.length < 7 ? { days } : {}), rapid: every <= 240, text });
    const win = from && to ? `, ${from} to ${to}` : '';
    const on = days.length && days.length < 7 ? `, ${days.map((d) => WEEKDAYS[d].slice(0, 3)).join(' ')}` : '';
    if (freq === 'HOURLY' || freq === 'MINUTELY') return out((iv || 1) * 60, `${everyText((iv || 1) * 60).replace(/^e/, 'E')}${win}${on}`);
    if (freq === 'DAILY') { const every = iv && iv < 24 ? iv * 60 : 1440; return out(every, `${everyText(every).replace(/^e/, 'E')}${win}${on}`); }
    if (freq === 'WEEKLY') return { every: 1440, at, ...(days.length ? { days } : {}), text: `Weekly${on || ''} at ${at}` };
    return { none: true, text: 'Monthly: longer than this timeline' };
  }
  const v = norm(seg?.publishInterval);
  if (INTERVAL_MIN[v]) { const every = INTERVAL_MIN[v]; return { every, at: startAt || '00:00', rapid: every <= 240, text: `${everyText(every).replace(/^e/, 'E')}` }; }
  return { none: true, text: v === 'NOREFRESH' || !v ? "Doesn't refresh" : `${seg.publishInterval}: no schedule this timeline can read` };
}

// ── The model: what the picker lists and the build reads ─────────────────────────────────────────────────────────

const str = (v) => (v == null ? '' : String(v));
/** The five lists normalised: every element with its id, names, kind, schedule (as in the org) and last run. */
export function latencyModel(sets) {
  const s = sets || {};
  const streams = (s.streams || []).map((x) => ({
    id: str(x.recordId || x.name), name: str(x.name), label: str(x.label || x.name),
    kind: STREAM_KIND[x.connectorInfo?.connectorType] || 'data stream', connector: str(x.connectorInfo?.connectorType),
    schedule: streamSchedule(x), status: str(x.status), lastRun: str(x.lastRefreshDate), lastStatus: str(x.lastRunStatus),
  }));
  const rulesets = (s.rulesets || []).map((x) => ({
    id: str(x.id || x.rulesetId), name: str(x.rulesetId || x.id), label: str(x.label || x.rulesetId), kind: 'identity resolution',
    auto: !!x.doesRunAutomatically, object: str(x.objectApiName), status: str(x.rulesetStatus), lastRun: str(x.lastJobCompleted), lastStatus: str(x.lastJobStatus),
  }));
  const insights = (s.insights || []).map((x) => ({
    id: str(x.apiName), name: str(x.apiName), label: str(x.displayName || x.apiName), kind: 'calculated insight',
    schedule: insightSchedule(x), status: str(x.calculatedInsightStatus), lastRun: str(x.lastRunDateTime), lastStatus: str(x.lastRunStatus),
  }));
  const segments = (s.segments || []).map((x) => {
    const schedule = segmentSchedule(x);
    return { id: str(x.marketSegmentId || x.apiName), name: str(x.apiName), label: str(x.displayName || x.apiName),
      kind: schedule.rapid ? 'rapid segment' : 'segment', schedule, status: str(x.publishStatus || x.segmentStatus),
      lastRun: str(x.lastPublishedEndDateTime), lastStatus: str(x.publishStatus), on: str(x.segmentOnApiName) };
  });
  const activations = (s.activations || []).map((x) => ({
    id: str(x.id || x.developerName), name: str(x.developerName), label: str(x.name || x.developerName), kind: 'activation',
    schedule: { follows: 'segment', text: 'With each publish of its segment' }, status: str(x.status), lastRun: '', lastStatus: str(x.lastPublishStatus),
  }));
  return { streams, rulesets, insights, segments, activations };
}

/** Counts for the Paste pane's detected line. */
export function summarizeLatency(model) {
  return { streams: model.streams.length, rulesets: model.rulesets.length, insights: model.insights.length, segments: model.segments.length, activations: model.activations.length };
}

/** A starting pick: a scheduled CRM stream (else the first), the individual ruleset, no insight, a scheduled segment
 *  (else the first) and the first activation. The picker shows it; the user changes what they want. */
export function defaultPicks(model) {
  const scheduled = (x) => x && !x.schedule?.none;
  const stream = model.streams.find((x) => x.connector === 'SalesforceDotCom' && scheduled(x)) || model.streams.find(scheduled) || model.streams[0];
  const ruleset = model.rulesets.find((r) => /individual/i.test(`${r.object} ${r.label}`)) || model.rulesets[0];
  const segment = model.segments.find(scheduled) || model.segments[0];
  return { stream: stream?.id || null, ruleset: ruleset?.id || null, insights: [], segment: segment?.id || null, activation: segment ? (model.activations[0]?.id || null) : null };
}

// ── Time ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const MIN = 60000;
/** 'YYYY-MM-DDTHH:MM' (wall time) -> Date. */
export function parseLocal(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(String(iso || ''));
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0)) : null;
}
export const fmtLocal = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const clock = (d) => hhmm(d.getHours(), d.getMinutes());
const dayName = (d) => WEEKDAYS[d.getDay()];
const addMin = (d, m) => new Date(d.getTime() + m * MIN);
const toMin = (t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + (m || 0); };
const waitText = (ms) => { const m = Math.round(ms / MIN), h = Math.floor(m / 60), r = m % 60; return h ? `${h} h${r ? ` ${r} min` : ''}` : `${r} min`; };
/** A UTC time of day as the runtime's wall time on `day` (the clock change makes it depend on the date). */
function utcClockOn(at, day) {
  const [h, m] = at.split(':').map(Number);
  const d = new Date(Date.UTC(day.getFullYear(), day.getMonth(), day.getDate(), h, m || 0));
  return clock(d);
}
/** The schedule with its time of day in wall time on the arrival day. */
const localSchedule = (sch, day) => (sch?.utc ? { ...sch, at: utcClockOn(sch.at, day), utc: false } : sch);

/** The first run of `sch` that starts at or after `after` (Date), or null. Runs are at the times of day congruent to
 *  `at` modulo `every` (every one of the schedules here divides a day, or is a day), inside the window and on the days. */
export function nextRun(sch, after) {
  if (!sch || sch.none || !(sch.every > 0)) return null;
  const every = sch.every, base = toMin(sch.at || '00:00');
  const times = [];
  if (every >= 1440) times.push(base % 1440);
  else for (let t = ((base % every) + every) % every; t < 1440; t += every) times.push(t);
  const inWindow = (t) => {
    if (!sch.from || !sch.to) return true;
    const f = toMin(sch.from), to = toMin(sch.to);
    return f <= to ? t >= f && t < to : t >= f || t < to;   // an overnight window wraps
  };
  const day0 = new Date(after.getFullYear(), after.getMonth(), after.getDate());
  for (let k = 0; k < 15; k++) {
    const day = new Date(day0.getFullYear(), day0.getMonth(), day0.getDate() + k);
    if (sch.days && !sch.days.includes(day.getDay())) continue;
    for (const t of times) {
      if (!inWindow(t)) continue;
      const run = new Date(day.getFullYear(), day.getMonth(), day.getDate(), Math.floor(t / 60), t % 60);
      if (run >= after) return run;
    }
  }
  return null;
}

// ── The diagram ──────────────────────────────────────────────────────────────────────────────────────────────────

const lastRunText = (x) => {
  if (!x.lastRun) return x.lastStatus ? ` Last status: ${x.lastStatus.toLowerCase()}.` : '';
  const d = new Date(x.lastRun);
  const when = isNaN(d) ? x.lastRun : `${d.getDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()]} ${d.getFullYear()}`;
  return ` Last run ${when}${x.lastStatus ? `, ${x.lastStatus.toLowerCase()}` : ''}.`;
};

/**
 * Build the timeline. `picks`: { stream, ruleset?, insights?: [], segment?, activation?, arrive: 'YYYY-MM-DDTHH:MM',
 * record?: 'A new lead', rulesetAt?: 'HH:MM', assume?: { stream?, ruleset?, insight?, segment?: minutes } } - `assume`
 * draws a stage the org does not run as running every so many minutes (a stage with a schedule keeps its own).
 * Returns { diagram, stats }. Throws on a pick that is not in the model.
 */
export function buildLatencyDiagram(model, picks, { appVersion = '', title = null, now = null } = {}) {
  const find = (list, id, what) => {
    if (id == null || id === '') return null;
    const x = list.find((e) => e.id === id || e.name === id || e.label === id);
    if (!x) throw new Error(`No ${what} "${id}" in the paste.`);
    return x;
  };
  const stream = find(model.streams, picks.stream, 'data stream');
  if (!stream) throw new Error('Pick the data stream the record arrives through: the path starts there.');
  const arrive = parseLocal(picks.arrive);
  if (!arrive) throw new Error('The arrival time must be a date and time, YYYY-MM-DDTHH:MM.');
  const ruleset = find(model.rulesets, picks.ruleset, 'identity resolution ruleset');
  const insights = (picks.insights || []).map((id) => find(model.insights, id, 'calculated insight'));
  const segment = find(model.segments, picks.segment, 'segment');
  const activation = segment ? find(model.activations, picks.activation, 'activation') : null;
  const record = String(picks.record || 'A new lead').trim() || 'A new lead';
  const assume = picks.assume || {};
  const day = new Date(arrive.getFullYear(), arrive.getMonth(), arrive.getDate());

  // Each stage: the element, its schedule (as in the org, or assumed), its run length, and whether it was assumed.
  const stageOf = (key, el, orgSchedule) => {
    const minutes = Number(assume[key]);
    // Only a stage the org does not run takes the assumption: one with a schedule keeps it (an insight assumption
    // covers the picked insights that have none, as the picker offers it).
    const assumed = minutes >= 5 && !!orgSchedule.none;
    const sch = assumed ? { every: minutes, at: orgSchedule.at || (key === 'ruleset' ? picks.rulesetAt || '03:00' : '00:00'), text: orgSchedule.text } : orgSchedule;
    const run = key === 'stream' ? (sch.streaming ? RUN_MINUTES.streaming : RUN_MINUTES.stream) : RUN_MINUTES[key];
    return { key, el, schedule: localSchedule(sch, day), org: orgSchedule, assumed, run };
  };
  const stages = [stageOf('stream', stream, stream.schedule)];
  if (ruleset) stages.push(stageOf('ruleset', ruleset, rulesetSchedule(ruleset, picks.rulesetAt || '03:00')));
  for (const ci of insights) stages.push(stageOf('insight', ci, ci.schedule));
  if (segment) stages.push(stageOf('segment', segment, segment.schedule));
  if (activation) stages.push({ key: 'activation', el: activation, schedule: { follows: 'segment' }, org: activation.schedule, assumed: false, run: RUN_MINUTES.activation });

  // The path: each stage's first run after the stage before it is done (insights all start after unification, and the
  // segment waits for the last of them); an activation runs when its segment's publish is done.
  let ready = arrive, unified = arrive, blocked = null;
  for (const st of stages) {
    if (st.key === 'activation') { const seg = stages.find((x) => x.key === 'segment'); st.pick = seg.done; st.done = addMin(st.pick, st.run); ready = st.done; continue; }
    // A run that starts as the record is created cannot hold it: the stream takes the first run AFTER the arrival.
    // Every later stage can start the moment the one before it is done.
    const after = st.key === 'stream' ? addMin(arrive, 1) : st.key === 'insight' ? unified : ready;
    const run = st.schedule.none ? null : nextRun(st.schedule, after);
    if (!run) { blocked = { stage: st, at: after }; break; }
    st.pick = run; st.done = addMin(run, st.run);
    if (st.key === 'insight') ready = st.done > ready ? st.done : ready;   // the segment waits for the last insight
    else { ready = st.done; unified = st.done; }
  }
  const usable = blocked ? null : ready;

  // The axis starts on the hour of the arrival, so the event is the first thing on the left, and ends two hours after
  // the record is usable (a day at least, 104 hours at most).
  const axisStart = new Date(arrive.getFullYear(), arrive.getMonth(), arrive.getDate(), arrive.getHours());
  const wanted = usable ? Math.ceil((usable - axisStart) / 3600000) + 2 : 30;
  const hours = Math.min(MAX_HOURS, Math.max(24, wanted));
  const axisEnd = addMin(axisStart, hours * 60);
  const xOf = (d) => LIST_W + ((d - axisStart) / 3600000) * COL_W;   // timeline-local x

  // Rows: the stages grouped by kind, in path order, then the record's own row.
  const groups = [];
  for (const st of stages) if (!groups.some((g) => g.id === STAGE[st.key].group)) groups.push({ id: STAGE[st.key].group, label: STAGE[st.key].label, color: STAGE[st.key].color, order: groups.length });
  const rowOf = new Map();
  let row = 0;
  for (const g of groups) { row++; for (const st of stages.filter((s) => STAGE[s.key].group === g.id)) rowOf.set(st, row++); }
  const recordRow = row;
  const rowY = (r) => HEADER_H + r * ROW_H + 12;   // a 24 px milestone centred in its 48 px row (timeline-local y)

  const cells = [];
  const tl = { id: 'tl', type: 'sf.GanttTimeline', position: { x: 0, y: 0 }, size: { width: LIST_W + hours * COL_W, height: HEADER_H + (recordRow + 1) * ROW_H },
    z: 1000, startDate: fmtLocal(axisStart), viewMode: 'hour', numPeriods: hours, taskListWidth: LIST_W, rowHeight: ROW_H,
    showProjectSummary: false, timelineTitle: 'Data 360 jobs', groups, embeds: [] };
  cells.push(tl);
  const embed = (c) => { c.parent = 'tl'; tl.embeds.push(c.id); cells.push(c); return c; };
  const idOf = (st) => `${st.key}-${stages.filter((s) => s.key === st.key).indexOf(st) + 1}`;

  // A bar per stage: its first run on the axis, repeating on its schedule. An activation repeats with its segment, one
  // run length later. A stage with no schedule is an empty bar across the axis: nothing runs there on its own.
  let order = 0;
  const firstRun = (st) => {
    if (st.key === 'activation') { const seg = stages.find((x) => x.key === 'segment'); const f = seg?.first; return f ? addMin(f, seg.run) : null; }
    return st.schedule.none ? null : nextRun(st.schedule, axisStart);
  };
  for (const st of stages) {
    const color = STAGE[st.key].color;
    st.first = firstRun(st);
    const seg = stages.find((x) => x.key === 'segment');
    const sch = st.key === 'activation' ? seg?.schedule : st.schedule;
    const bar = { id: idOf(st), type: 'sf.GanttTask', order: order++, groupId: STAGE[st.key].group, taskLabel: `${st.el.label} · ${st.el.kind}`,
      attrs: { label: { text: `${st.el.label} · ${st.el.kind}` }, progressBar: { fill: color } } };
    if (st.first) {
      Object.assign(bar, { startDate: fmtLocal(st.first), endDate: fmtLocal(addMin(st.first, st.run)) });
      if (sch && !sch.none && sch.every >= 5) bar.repeat = { every: sch.every, ...(sch.from && sch.to ? { from: sch.from, to: sch.to } : {}), ...(sch.days ? { days: sch.days } : {}) };
    } else Object.assign(bar, { startDate: fmtLocal(axisStart), endDate: fmtLocal(axisEnd), progress: 0, showProgress: false });
    st.barId = bar.id;
    embed(bar);
  }
  // The record: from the run that brings it into Data 360 to the moment it is usable (or to the axis end, stopped).
  const recordFrom = stages[0].pick || arrive;
  embed({ id: 'record', type: 'sf.GanttTask', order: order++, groupId: null, colorManual: true,
    taskLabel: `${record} created ${dayName(arrive)} ${clock(arrive)}`, attrs: { label: { text: `${record} created ${dayName(arrive)} ${clock(arrive)}` }, progressBar: { fill: RECORD_COLOR } },
    startDate: fmtLocal(recordFrom), endDate: fmtLocal(usable || axisEnd), progress: 100, showProgress: false });

  // Milestones: the creation (left edge), each stage's run that picks the record up, then usable - or where it stops.
  const ms = (id, r, at, label, place = {}) => embed({ id, type: 'sf.GanttMilestone', milestoneDate: fmtLocal(at), position: { x: Math.round(xOf(at) - 12), y: rowY(r) }, attrs: { label: { text: label, ...place } } });
  // The last name sits right of its diamond, where the row is empty: above it, the path's last arrow came down through it.
  const BESIDE = { x: 'calc(w + 6)', y: 'calc(0.5 * h)', textAnchor: 'start', textVerticalAnchor: 'middle' };
  ms('p-created', recordRow, arrive, clock(arrive));
  for (const st of stages) if (st.pick) ms(`p-${idOf(st)}`, rowOf.get(st), st.pick, clock(st.pick));
  if (usable) ms('p-usable', recordRow, usable, `Usable ${clock(usable)}`, BESIDE);
  if (blocked) ms('p-stops', rowOf.get(blocked.stage), blocked.at, 'No run');

  // Amber links along the path (dashed, on the dependency tier): stream -> ruleset -> each insight -> segment -> activation
  // -> usable. Insights fan out from the stage before them and back into the segment.
  // Dependencies between the milestones: the loader gives them the stepped amber line, the dashes mark the path. The
  // dependency tier (z 1900) is set here too: without it the loader sorted the five links in reverse.
  let linkN = 0;
  const link = (a, b) => cells.push({ id: `path-${++linkN}`, type: 'standard.Link', z: 1900, linkKind: 'ganttDep', depType: 'FS', source: { id: a, port: 'port-right' }, target: { id: b, port: 'port-left' },
    attrs: { line: { strokeDasharray: '6 4' } } });
  const picked = stages.filter((s) => s.pick);
  const before2 = (st) => { const i = picked.indexOf(st); return picked.slice(0, i).filter((s) => s.key !== 'insight').pop(); };
  for (const st of picked) {
    if (st === picked[0]) continue;
    if (st.key === 'segment' && picked.some((s) => s.key === 'insight')) { for (const ci of picked.filter((s) => s.key === 'insight')) link(`p-${idOf(ci)}`, `p-${idOf(st)}`); continue; }
    const prev = before2(st);
    if (prev) link(`p-${idOf(prev)}`, `p-${idOf(st)}`);
  }
  const lastPicked = picked[picked.length - 1];
  if (usable && lastPicked) link(`p-${idOf(lastPicked)}`, 'p-usable');
  if (blocked && lastPicked) link(`p-${idOf(lastPicked)}`, 'p-stops');

  // Comments above the timeline, one per element; the first, on the creation, also covers the data stream, so the left
  // edge holds the event alone. Placed like the app's ganttCommentSpot, with heights estimated from the text.
  const said = (st) => (st.assumed ? ` Not as in the org (${inline(st.org.text)}): drawn ${everyText(st.schedule.every)}, as assumed.` : '');
  const notes = [];
  const first = stages[0];
  notes.push(['p-created', first.pick
    ? `**${record} is created ${dayName(arrive)} ${clock(arrive)}**: the moment this timeline follows. **${stream.label}** (${first.assumed ? `assumed ${everyText(first.schedule.every)}` : inline(stream.schedule.text)}) brings it into Data 360 at ${clock(first.pick)}.${said(first)}`
    : `**${record} is created ${dayName(arrive)} ${clock(arrive)}**: the moment this timeline follows. **${stream.label}** has no run on its own (${inline(stream.schedule.text)}), so it never brings the record in.`]);
  for (const st of stages.slice(1)) {
    const el = st.el, at = st.pick ? clock(st.pick) : null;
    const sched = st.key === 'activation' ? 'Runs with each publish of its segment.' : `In the org: ${inline(st.org.text)}.`;
    const path = !at ? (blocked?.stage === st ? ` Nothing runs here on its own, so the record stops here, ready from ${clock(blocked.at)}.` : '')
      : st.key === 'ruleset' ? ` The record joins a unified profile here at about ${at}.`
      : st.key === 'insight' ? ` The ${at} run is the first after the record is unified.`
      : st.key === 'segment' ? ` The ${at} publish is the first that can include the record.`
      : ` It reaches the target at ${clock(st.done)}.`;
    notes.push([st.pick ? `p-${idOf(st)}` : (blocked?.stage === st ? 'p-stops' : st.barId), `**${el.label}** · ${el.kind}. ${sched}${said(st)}${path}${lastRunText(el)}`]);
  }
  if (usable) {
    const waits = picked.map((st, i) => [st, st.pick - (i ? picked[i - 1].done : arrive)]).sort((a, b) => b[1] - a[1]);
    const longest = waits[0];
    notes.push(['p-usable', `**Usable ${dayName(usable)} ${clock(usable)}**, ${waitText(usable - arrive)} after the record was created.`
      + (longest && longest[1] > 30 * MIN ? ` The longest wait is for ${longest[0].el.label} (${longest[0].el.kind}): ${waitText(longest[1])}.` : '')]);
  }
  const placed = [];
  const xFor = (id) => {
    const c = cells.find((x) => x.id === id);
    if (c?.type === 'sf.GanttMilestone') return c.position.x + 12;
    const s = parseLocal(c?.startDate), e = parseLocal(c?.endDate);
    return s && e ? (xOf(s) + xOf(e)) / 2 : LIST_W;
  };
  const W = 240, GAP = 16;
  notes.forEach(([forId, text], i) => {
    const plain = text.replace(/\*\*/g, '');
    const h = Math.max(120, 40 + Math.ceil(plain.length / 34) * 14);   // the Note grows to fit: estimate generously
    const x = Math.round(Math.max(0, xFor(forId) - W / 2));
    let y = -40 - h;
    const clear = (r) => placed.every((p) => r.x + W + GAP <= p.x || p.x + W + GAP <= r.x || r.y + r.h + GAP <= p.y || p.y + p.h + GAP <= r.y);
    while (!clear({ x, y, h }) && y > -6000) y -= 8;
    placed.push({ x, y, h });
    cells.push({ id: `note-${i + 1}`, type: 'sf.Note', position: { x, y: Math.round(y) }, size: { width: W, height: h }, z: 2100 + i,
      comment: { for: forId, author: 'Diagramforce', createdAt: `${fmtLocal(now || day).slice(0, 10)}T00:00:00.000Z`, resolved: false, hidden: false },
      attrs: { body: { fill: '#E8F1FC', stroke: '#8AB0E6' }, fold: { fill: '#8AB0E6', stroke: '#8AB0E6' }, label: { fill: '#1D3A63' }, subtitle: { text, fill: '#29476E' } } });
  });

  // Everything from (40, 40): the comments sit above the timeline, so the timeline moves down by their height.
  const top = Math.min(0, ...placed.map((p) => p.y));
  const dy = 40 - top, dx = 40;
  for (const c of cells) if (c.position) c.position = { x: c.position.x + dx, y: c.position.y + dy };

  const stats = {
    stages: stages.length, usable: usable ? fmtLocal(usable) : null, wait: usable ? waitText(usable - arrive) : null,
    stops: blocked ? `${blocked.stage.el.label} (${blocked.stage.el.kind})` : null,
    assumed: stages.filter((s) => s.assumed).map((s) => s.el.label), hours, clipped: usable ? usable > axisEnd : false,
  };
  const diagram = { version: 1, appVersion, title: title || `Latency: ${record.toLowerCase()} through ${stream.label}`, diagramType: 'gantt', graph: { cells } };
  return { diagram, stats };
}
