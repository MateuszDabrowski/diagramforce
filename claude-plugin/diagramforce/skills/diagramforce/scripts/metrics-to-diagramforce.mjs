#!/usr/bin/env node
// metrics-to-diagramforce.mjs - a Data 360 SEMANTIC MODEL's METRICS -> a Diagramforce Data Mapping of their lineage
// (1.30.0): each metric traced through the calculated fields it is built on to the object fields they read, every line
// carrying the calculated field's formula or filter. The same conversion as the app's Load dialog: metric-lineage.js
// (asserted identical to the app's copy).
//
// Two inputs:
//   --org <alias> --model <apiName>   GETs the model with `sf api request rest` (a GET only: nothing in the org changes)
//   <model.json>                      one model's saved GET (/ssot/semantic/models/<apiName>)
//
//   node scripts/metrics-to-diagramforce.mjs --org <alias> --list                    the models' API names
//   node scripts/metrics-to-diagramforce.mjs --org <alias> --model <apiName> --list  the model's metrics
//   node scripts/metrics-to-diagramforce.mjs model.json [out.json] [--metric <apiName or label>]... [--match <regex>] [--title T]
//   node scripts/metrics-to-diagramforce.mjs --org <alias> --model <apiName> [out.json] [same flags]
//
// Without --metric or --match every metric is drawn: fine for a model of a couple of dozen, too dense for one of 171.
// The object-and-join ERD of the same model is org-to-selection.mjs plus objects-to-diagramforce.mjs.
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isSemanticModelDoc, semanticMetricList, buildMetricLineage } from './metric-lineage.js';
import { runSf, readText } from './sf-cli.js';

const die = (m) => { console.error(m); process.exit(1); };
const appVersion = (() => {
  try { return (readFileSync(new URL('../references/DIAGRAM_JSON_SPEC.md', import.meta.url), 'utf8').match(/Spec snapshot: v([\d.]+)/) || [])[1] || undefined; }
  catch { return undefined; }
})();
const API = '/services/data/v65.0/ssot/semantic/models';
/** The JSON in a saved response: from the first `{`, as the Salesforce CLI may print a banner before it. */
const parse = (text, from) => {
  const i = text.indexOf('{');
  if (i < 0) die(`${from} contains no JSON.`);
  try { return JSON.parse(text.slice(i)); } catch (e) { return die(`Could not parse ${from}: ${e.message}`); }
};

const isMain = (() => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (isMain) {
  const args = process.argv.slice(2);
  const flags = ['--org', '--model', '--metric', '--match', '--title'];
  const val = (flag) => { const i = args.indexOf(flag); return i > -1 ? args[i + 1] : null; };
  const all = (flag) => args.flatMap((a, i) => (a === flag && args[i + 1] ? [args[i + 1]] : []));
  const positional = args.filter((a, i) => !a.startsWith('--') && !flags.includes(args[i - 1]));
  const org = val('--org'), modelName = val('--model');
  if (org && positional.length > 1) die(`Pass either a saved model or --org, not both - with --org the only path is the output file (got ${positional.join(', ')}).`);
  const [inPath, outPath] = org ? [null, positional[0]] : positional;
  if (!org && !inPath) {
    die('usage: node scripts/metrics-to-diagramforce.mjs --org <alias> [--model <apiName>] --list\n'
      + '       node scripts/metrics-to-diagramforce.mjs --org <alias> --model <apiName> [out.json] [--metric <name>]... [--match <regex>] [--title T]\n'
      + '       node scripts/metrics-to-diagramforce.mjs <model.json> [out.json] [same flags]');
  }
  const get = (path) => parse(runSf(['api', 'request', 'rest', path, '-o', org], { maxBuffer: 256 * 1024 * 1024 }), path);
  if (org && !modelName) {
    if (!args.includes('--list')) die('With --org, name the model: --model <apiName> (--list prints them).');
    const list = get(API);
    console.log(`Semantic models (${(list.items || []).length}):\n${(list.items || []).map((m) => `  ${m.label} [${m.apiName}]`).join('\n')}`);
    process.exit(0);
  }
  const model = org ? get(`${API}/${encodeURIComponent(modelName)}`) : parse(readText(inPath), inPath);
  if (!isSemanticModelDoc(model)) die(`${inPath || modelName} is not one semantic model's GET (${API}/<apiName>).`);
  const metrics = semanticMetricList(model);
  if (!metrics.length) die(`${model.label || model.apiName} has no metric to trace.`);
  if (args.includes('--list')) {
    console.log(`Metrics in ${model.label || model.apiName} (${metrics.length}):\n${metrics.map((x) => `  ${x.label} [${x.apiName}] · ${x.steps} calculated field(s) deep`).join('\n')}`);
    process.exit(0);
  }
  const named = all('--metric').map((n) => {
    const hit = metrics.find((x) => x.apiName === n || x.label.toLowerCase() === n.toLowerCase());
    return hit ? hit.apiName : die(`No metric "${n}" in ${model.label || model.apiName} (--list prints them).`);
  });
  let match = null;
  try { match = val('--match') ? new RegExp(val('--match'), 'i') : null; } catch (e) { die(`--match: ${e.message}`); }
  const want = named.length || match ? metrics.filter((x) => named.includes(x.apiName) || (match && (match.test(x.label) || match.test(x.apiName)))).map((x) => x.apiName) : null;
  if (want && !want.length) die(`--match /${val('--match')}/ names no metric (--list prints them).`);
  const r = buildMetricLineage(model, { metrics: want, appVersion, title: val('--title') });
  if (r.error) die(r.error);
  const json = JSON.stringify(r.diagram, null, 2);
  if (outPath) writeFileSync(outPath, json); else console.log(json);
  const s = r.stats;
  console.error(`✓ ${r.diagram.title}\n  ${s.metrics} metric(s), ${s.calcs} calculated field(s)${s.steps > 1 ? ` in ${s.steps} steps` : ''}, ${s.fields} object field(s) from ${s.objects} object(s), ${s.lines} line(s)`
    + (s.unread ? `\n  ${s.unread} calculated field(s) read nothing the model names (a constant with no filter)` : '')
    + (!want && s.metrics > 30 ? '\n  every metric drawn: pick with --metric or --match for a readable diagram' : ''));
}
