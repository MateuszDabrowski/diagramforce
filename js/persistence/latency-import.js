// latency-import.js - the Load dialog's DATA 360 LATENCY route (1.29.0): the five list GETs (data streams,
// identity resolution rulesets, calculated insights, segments, activations), pasted one after another or dropped as
// one file, become a Gantt hour view of when one record is usable (latency-convert.js, shared with the Claude
// plugin's CLI). Load asks for the record's path: the stream it arrives through, then the jobs it waits for.
import { LATENCY_REQUESTS, everyText, looksLikeLatencyJson as looksLike, splitJsonDocuments, latencySets, latencyModel, summarizeLatency, defaultPicks, buildLatencyDiagram, fmtLocal } from './latency-convert.js?v=1.29.0';
import { stripHttpPreamble } from './flow-xml.js?v=1.29.0';
import { loadJSONText } from './json-pipeline.js?v=1.29.0';
import { pctx } from './context.js?v=1.29.0';
import { showToast, buildModal } from '../feedback.js?v=1.29.0';
import { escHtml } from '../util.js?v=1.29.0';

/** The five GET commands the Load card shows and copies. */
export const LATENCY_COMMANDS = LATENCY_REQUESTS.map((r) => ({ label: r.label, command: `sf api request rest "${r.path}"` }));

export const looksLikeLatencyJson = (text) => looksLike(stripHttpPreamble(String(text || '')));
function readModel(text) {
  const sets = latencySets(splitJsonDocuments(stripHttpPreamble(String(text || ''))));
  if (!sets) throw new Error('That is not a Data 360 list response.');
  return latencyModel(sets);
}

/** What a paste holds, for the Paste pane's detected line: the five counts, or { error }. */
export function describeLatencyPayload(text) {
  try {
    const s = summarizeLatency(readModel(text));
    if (!s.streams) return { error: 'No data streams in that paste: the path starts at one. Paste the data streams response too.' };
    return s;
  } catch (e) { return { error: e.message || 'Could not read those lists.' }; }
}

// What a stage the org does not schedule can be drawn as (minutes), per kind.
const ASSUME = Object.assign(Object.create(null), { stream: [15, 60, 1440], ruleset: [1440], insight: [60, 360, 720, 1440], segment: [60, 240, 720, 1440] });

/** Ask for the record's path. Resolves the picks, or null when the user cancels. */
function choosePath(model) {
  return new Promise((resolve) => {
    let picked = null;
    const pre = defaultPicks(model);
    const now = new Date();
    const arrive = fmtLocal(new Date(now.getFullYear(), now.getMonth(), now.getDate(), 10, 15));
    const byLabel = (a, b) => a.label.localeCompare(b.label);
    const opt = (x, sel) => `<option value="${escHtml(x.id)}"${x.id === sel ? ' selected' : ''}>${escHtml(`${x.label} · ${x.kind}`)}</option>`;
    const select = (key, list, sel, none) => `<select class="df-latency-pick__select" data-key="${key}">${none ? `<option value="">${escHtml(none)}</option>` : ''}${[...list].sort(byLabel).map((x) => opt(x, sel)).join('')}</select>`;
    const row = (key, title, control) => `<div class="df-latency-pick__row" data-row="${key}"><label class="df-latency-pick__label">${title}${control}</label><p class="df-latency-pick__sched" aria-live="polite"></p></div>`;
    const ci = [...model.insights].sort(byLabel).map((x) => `<label class="df-dmo-pick__row" data-id="${escHtml(x.id)}"><input type="checkbox" value="${escHtml(x.id)}"><span class="df-dmo-pick__label">${escHtml(x.label)}</span><span class="df-dmo-pick__api">${escHtml(x.schedule.text)}</span></label>`).join('');
    const { body, footer, close } = buildModal({
      title: 'Data 360 latency timeline', className: 'df-objects-budget df-dmo-pick df-latency-pick', zIndex: 10010, width: '520px',
      bodyHtml: '<p class="df-objects-budget__intro">Follow one record through the jobs that make it usable. Pick its path: each job runs on its schedule in the org, and the record waits at each for the first run after the job before it.</p>'
        + `<div class="df-latency-pick__pair"><label class="df-latency-pick__label">Record<input type="text" class="df-latency-pick__record" value="A new lead"></label>`
        + `<label class="df-latency-pick__label">Created<input type="datetime-local" class="df-latency-pick__arrive" step="900" value="${arrive}"></label></div>`
        + row('stream', 'Data stream', select('stream', model.streams, pre.stream))
        + row('ruleset', 'Identity resolution', select('ruleset', model.rulesets, pre.ruleset, 'None'))
        + (model.insights.length ? `<div class="df-latency-pick__row" data-row="insight"><span class="df-latency-pick__label">Calculated insights the segment reads</span><div class="df-dmo-pick__list df-latency-pick__list" role="group" aria-label="Calculated insights">${ci}</div><p class="df-latency-pick__sched" aria-live="polite"></p></div>` : '')
        + row('segment', 'Segment', select('segment', model.segments, pre.segment, 'None'))
        + row('activation', 'Activation', select('activation', model.activations, pre.activation, 'None')),
      footerHtml: '<button class="df-modal__btn df-objects-budget__cancel">Cancel</button>'
        + '<button class="df-modal__btn df-modal__btn--primary df-objects-budget__ok">Draw the timeline</button>',
      onClose: () => resolve(picked),
    });
    const sel = (key) => body.querySelector(`select[data-key="${key}"]`);
    const listOf = { stream: model.streams, ruleset: model.rulesets, segment: model.segments, activation: model.activations, insight: model.insights };
    const assumeSel = (key, list) => `<select class="df-latency-pick__assume" data-assume="${key}"><option value="">not running</option>${list.map((m) => `<option value="${m}">${everyText(m)}</option>`).join('')}</select>`;
    const assumed = {};   // the user's assumption per stage, kept while they switch elements
    // Under each pick, what the org holds; a stage that does not run on its own offers an assumed schedule.
    const describe = (key) => {
      const rowEl = body.querySelector(`[data-row="${key}"]`);
      const line = rowEl?.querySelector('.df-latency-pick__sched');
      if (!line) return;
      let items = [];
      if (key === 'insight') items = [...body.querySelectorAll('.df-latency-pick__list input:checked')].map((b) => listOf.insight.find((x) => x.id === b.value));
      else { const x = listOf[key].find((e) => e.id === sel(key)?.value); if (x) items = [x]; }
      const sched = (x) => (key === 'ruleset' ? (x.auto ? { text: 'Runs automatically, at most once a day, at a varying time' } : { none: true, text: 'Does not run automatically' }) : x.schedule);
      const off = items.filter((x) => sched(x).none);
      line.innerHTML = !items.length ? ''
        : key === 'insight' ? (off.length ? `${off.length === 1 ? `${escHtml(off[0].label)} has` : `${off.length} of them have`} no schedule in the org. Draw ${off.length === 1 ? 'it' : 'them'} as ${assumeSel('insight', ASSUME.insight)}` : '')
        : key === 'activation' ? 'Runs with each publish of its segment.'
        : off.length ? `In the org: ${escHtml(sched(items[0]).text)}. Draw it as ${assumeSel(key, ASSUME[key])}`
        : `In the org: ${escHtml(sched(items[0]).text)}.`
          + (key === 'ruleset' ? ' Assume it runs at <input type="time" class="df-latency-pick__at" step="900" value="03:00">' : '');
      const a = line.querySelector('.df-latency-pick__assume');
      if (a) { a.value = assumed[key] || ''; a.addEventListener('change', () => { assumed[key] = a.value; }); }
    };
    const sync = () => {
      for (const k of ['stream', 'ruleset', 'insight', 'segment', 'activation']) describe(k);
      const act = sel('activation');
      if (act) { act.disabled = !sel('segment')?.value; if (act.disabled) act.value = ''; }
    };
    body.querySelectorAll('select[data-key]').forEach((s) => s.addEventListener('change', sync));
    body.querySelectorAll('.df-latency-pick__list input').forEach((b) => b.addEventListener('change', sync));
    sync();
    footer.querySelector('.df-objects-budget__ok').addEventListener('click', () => {
      const at = body.querySelector('.df-latency-pick__at');
      const assume = {};
      for (const a of body.querySelectorAll('.df-latency-pick__assume')) if (a.value) assume[a.dataset.assume] = Number(a.value);
      picked = {
        stream: sel('stream')?.value || null, ruleset: sel('ruleset')?.value || null,
        insights: [...body.querySelectorAll('.df-latency-pick__list input:checked')].map((b) => b.value),
        segment: sel('segment')?.value || null, activation: sel('activation')?.value || null,
        arrive: body.querySelector('.df-latency-pick__arrive')?.value || arrive,
        record: body.querySelector('.df-latency-pick__record')?.value || 'A new lead',
        rulesetAt: at?.value || '03:00', assume,
      };
      close();
    });
    footer.querySelector('.df-objects-budget__cancel').addEventListener('click', () => close());
    sel('stream')?.focus();
  });
}

/** Draw a record's path as a new Gantt tab. `picks` skips the picker (tests, and callers that know). Returns true when
 *  a tab opened. */
export async function loadLatencyTimeline(text, name, { picks } = {}) {
  let model;
  try { model = readModel(text); }
  catch (e) { showToast(e.message || 'Could not read those lists.', 'error'); return false; }
  if (!model.streams.length) { showToast('No data streams in that paste: the path starts at one. Paste the data streams response too.', 'error'); return false; }
  const pick = picks || await choosePath(model);
  if (!pick) return false;
  let diagram, stats;
  try { ({ diagram, stats } = buildLatencyDiagram(model, pick, { appVersion: pctx.appVersion, title: name || null, now: new Date() })); }
  catch (e) { showToast(e.message || 'Could not draw that path.', 'error'); return false; }
  const ok = await loadJSONText(JSON.stringify(diagram), diagram.title);
  if (!ok) return false;
  const when = (iso) => { const d = new Date(iso); return `${d.toLocaleDateString(undefined, { weekday: 'long' })} ${iso.slice(11, 16)}`; };
  const notes = [];
  if (stats.assumed.length) notes.push(`Assumed schedules, not in the org: ${stats.assumed.join(', ')}.`);
  if (stats.clipped) notes.push('The record is usable after the timeline ends (104 hours at most).');
  const head = stats.usable
    ? `Usable ${when(stats.usable)}, ${stats.wait} after it was created.`
    : `The record stops at ${stats.stops}: nothing runs there on its own. Pick an assumed schedule in Load to see the rest.`;
  showToast(head + (notes.length ? `\n${notes.join('\n')}` : ''), stats.usable ? 'success' : 'warning', { duration: 9000, multiline: !!notes.length });
  return true;
}
