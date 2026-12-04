#!/usr/bin/env node
// latency-to-diagramforce.mjs - Data 360 LATENCY -> a Diagramforce Gantt hour view of when one record is usable
// (1.29.0): the data stream it arrives through, identity resolution, calculated insights, a segment and its activation,
// each repeating on its schedule in the org, and the record's path through the first run of each. The same conversion
// as the app's Load dialog: latency-convert.js (asserted identical to the app's copy).
//
// Two inputs:
//   --org <alias>        runs the five list GETs with `sf api request rest` (GETs only: nothing in the org changes)
//   <responses.json>     the five responses saved one after another (or any of them; the data streams are required)
//
//   node scripts/latency-to-diagramforce.mjs --org <alias> --list
//   node scripts/latency-to-diagramforce.mjs --org <alias> [out.json] [--stream <name>] [--ruleset <id>] [--insight <name>]...
//        [--segment <name>] [--activation <name>] [--arrive YYYY-MM-DDTHH:MM] [--record "A new lead"] [--ruleset-at HH:MM]
//        [--assume <stream|ruleset|insight|segment>=<minutes>]... [--title T]
//   node scripts/latency-to-diagramforce.mjs responses.json [out.json] [same flags]
//
// A pick names an element by its API name, id or label (--list prints them). Without picks, the app's starting pick is
// drawn: a scheduled CRM stream, the individual ruleset, a scheduled segment and the first activation. A stage the org
// does not run stops the path, unless --assume draws it as running every so many minutes.
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { LATENCY_REQUESTS, splitJsonDocuments, latencySets, latencyModel, defaultPicks, buildLatencyDiagram, rulesetSchedule, fmtLocal } from './latency-convert.js';
import { runSf, readText } from './sf-cli.js';

const die = (m) => { console.error(m); process.exit(1); };
const appVersion = (() => {
  try { return (readFileSync(new URL('../references/DIAGRAM_JSON_SPEC.md', import.meta.url), 'utf8').match(/Spec snapshot: v([\d.]+)/) || [])[1] || undefined; }
  catch { return undefined; }
})();

/** The five lists from the org. The data streams follow their next page (200 a page); the others fit one page. */
function setsFromOrg(org) {
  const get = (path) => JSON.parse(runSf(['api', 'request', 'rest', path, '-o', org], { maxBuffer: 256 * 1024 * 1024 }));
  const docs = [];
  for (const r of LATENCY_REQUESTS) {
    let doc = get(r.path);
    docs.push(doc);
    for (let page = 0; r.key === 'streams' && doc?.nextPageUrl && page < 20; page++) { doc = get(doc.nextPageUrl); docs.push(doc); }
  }
  return latencySets(docs);
}

const isMain = (() => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (isMain) {
  const args = process.argv.slice(2);
  const flags = ['--org', '--title', '--stream', '--ruleset', '--insight', '--segment', '--activation', '--arrive', '--record', '--ruleset-at', '--assume'];
  const val = (flag) => { const i = args.indexOf(flag); return i > -1 ? args[i + 1] : null; };
  const all = (flag) => args.flatMap((a, i) => (a === flag && args[i + 1] ? [args[i + 1]] : []));
  const positional = args.filter((a, i) => !a.startsWith('--') && !flags.includes(args[i - 1]));
  const org = val('--org');
  if (org && positional.length > 1) die(`Pass either saved responses or --org, not both - with --org the only path is the output file (got ${positional.join(', ')}).`);
  const [inPath, outPath] = org ? [null, positional[0]] : positional;
  if (!org && !inPath) {
    die('usage: node scripts/latency-to-diagramforce.mjs --org <alias> [out.json] [--list] [--stream <name>] [--ruleset <id>] [--insight <name>]... [--segment <name>]\n'
      + '         [--activation <name>] [--arrive YYYY-MM-DDTHH:MM] [--record "A new lead"] [--ruleset-at HH:MM] [--assume <stage>=<minutes>]... [--title T]\n'
      + '       node scripts/latency-to-diagramforce.mjs <responses.json> [out.json] [same flags]');
  }
  let model;
  try {
    const sets = org ? setsFromOrg(org) : latencySets(splitJsonDocuments(readText(inPath)));
    if (!sets) throw new Error(`${inPath || org} holds none of the five Data 360 lists.`);
    model = latencyModel(sets);
  } catch (e) { die(e.message); }
  if (!model.streams.length) die('No data streams: the path starts at one. Save the data streams response too.');

  if (args.includes('--list')) {
    const line = (x, sched) => `  ${x.label} [${x.name || x.id}] · ${x.kind} · ${sched}`;
    console.log(`Data streams (${model.streams.length}):\n${model.streams.map((x) => line(x, x.schedule.text)).join('\n')}`);
    console.log(`Identity resolution rulesets (${model.rulesets.length}):\n${model.rulesets.map((x) => line(x, rulesetSchedule(x).text)).join('\n')}`);
    console.log(`Calculated insights (${model.insights.length}):\n${model.insights.map((x) => line(x, x.schedule.text)).join('\n')}`);
    console.log(`Segments (${model.segments.length}):\n${model.segments.map((x) => line(x, x.schedule.text)).join('\n')}`);
    console.log(`Activations (${model.activations.length}):\n${model.activations.map((x) => line(x, x.schedule.text)).join('\n')}`);
    process.exit(0);
  }

  const pre = defaultPicks(model);
  const picked = (flag, fallback) => (args.includes(flag) ? val(flag) : fallback);
  const assume = {};
  for (const a of all('--assume')) {
    const m = /^(stream|ruleset|insight|segment)=(\d+)$/.exec(a);
    if (!m || Number(m[2]) < 5) die(`--assume takes <stream|ruleset|insight|segment>=<minutes, 5 or more>, got "${a}".`);
    assume[m[1]] = Number(m[2]);
  }
  const now = new Date();
  const picks = {
    stream: picked('--stream', pre.stream), ruleset: picked('--ruleset', pre.ruleset),
    insights: all('--insight'), segment: picked('--segment', pre.segment), activation: picked('--activation', pre.activation),
    arrive: val('--arrive') || fmtLocal(new Date(now.getFullYear(), now.getMonth(), now.getDate(), 10, 15)),
    record: val('--record') || 'A new lead', rulesetAt: val('--ruleset-at') || '03:00', assume,
  };
  let diagram, stats;
  try { ({ diagram, stats } = buildLatencyDiagram(model, picks, { appVersion, title: val('--title'), now })); } catch (e) { die(e.message); }
  const json = JSON.stringify(diagram, null, 2);
  if (outPath) writeFileSync(outPath, json); else console.log(json);
  console.error(`✓ ${diagram.title}\n  ${stats.stages} stage(s), a ${stats.hours}-hour timeline from ${picks.arrive}`
    + (stats.usable ? `\n  usable ${stats.usable.replace('T', ' ')}, ${stats.wait} after it was created` : `\n  the record stops at ${stats.stops}: nothing runs there on its own (try --assume)`)
    + (stats.assumed.length ? `\n  assumed, not as in the org: ${stats.assumed.join(', ')}` : '')
    + (stats.clipped ? '\n  usable after the timeline ends (104 hours at most)' : ''));
}
