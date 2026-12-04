#!/usr/bin/env node
// agents-to-diagramforce.mjs - Agentforce AGENTS -> a Diagramforce Architecture diagram, the agent map (1.29.0): each
// agent, its topics with their actions, and the flows, Apex classes and prompt templates the actions call, each drawn
// once. The same conversion as the app's Load dialog: agent-convert.js (asserted identical to the app's copy).
//
// Three inputs:
//   --org <alias>             runs AGENT_QUERY with `sf data query` (every agent; custom targets come back as record ids)
//   <agents.json>             a saved `sf data query --json` result of the same query
//   <bundle or project dir>   an agent's metadata, from `sf project retrieve start -m "GenAiPlannerBundle:<Agent>"`:
//                             a .genAiPlannerBundle / .aiAgentDefinitionVersion-meta.xml file (more files may follow:
//                             the .genAiPlugin-meta.xml of its asset-library topics), or the retrieved project folder.
//                             From a folder, asset-library topics AND actions resolve by file name, targets by name.
//
//   node scripts/agents-to-diagramforce.mjs --org <alias> [out.json] [--agent <ApiName>]... [--title T]
//   node scripts/agents-to-diagramforce.mjs agents.json [out.json] [--agent <ApiName>]... [--title T]
//   node scripts/agents-to-diagramforce.mjs force-app [out.json] --agent <ApiName> [--title T]
import { readFileSync, readdirSync, realpathSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENT_QUERY, TOPICS_QUERY, INSTRUCTIONS_QUERY, agentsFromRecords, agentRecordSets, agentsFromXml, buildAgentDiagram, summarizeAgents, splitJsonDocuments, isRecordId } from './agent-convert.js';
import { runSf, readText } from './sf-cli.js';

const die = (m) => { console.error(m); process.exit(1); };
const appVersion = (() => {
  try { return (readFileSync(new URL('../references/DIAGRAM_JSON_SPEC.md', import.meta.url), 'utf8').match(/Spec snapshot: v([\d.]+)/) || [])[1] || undefined; }
  catch { return undefined; }
})();

const query = (org, soql) => JSON.parse(runSf(['data', 'query', '--query', soql, '--json', '-o', org], { maxBuffer: 64 * 1024 * 1024 }));

/** The agents of an org with their details - every topic (one with no action too), its description, scope and
 *  instructions, each action's description - and every Apex class and flow target NAMED: the query returns them by
 *  record id, so the ids it found are looked up in ApexClass and FlowDefinitionView (an IN list per type, 200 at a
 *  time). SELECTs only: nothing in the org changes. Prompt templates cannot be queried and stay ids. */
function agentsFromOrg(org) {
  const doc = query(org, AGENT_QUERY);
  const topics = query(org, TOPICS_QUERY)?.result?.records || [];
  const instructions = query(org, INSTRUCTIONS_QUERY)?.result?.records || [];
  const ids = { '01p': new Set(), '300': new Set() };
  for (const r of doc?.result?.records || []) {
    const t = r.InvocationTarget;
    if (isRecordId(t) && ids[t.slice(0, 3)]) ids[t.slice(0, 3)].add(t);
  }
  const lists = [];
  const each = (set, build) => { const all = [...set]; for (let i = 0; i < all.length; i += 200) lists.push(query(org, build(all.slice(i, i + 200).map((x) => `'${x}'`).join(',')))); };
  each(ids['01p'], (inList) => `SELECT Id, Name, NamespacePrefix FROM ApexClass WHERE Id IN (${inList})`);
  each(ids['300'], (inList) => `SELECT DurableId, ApiName, NamespacePrefix FROM FlowDefinitionView WHERE DurableId IN (${inList})`);
  return agentsFromRecords({ actions: doc?.result?.records || [], topics, instructions, names: lists.flatMap((l) => l?.result?.records || []) });
}

/** Every file under `dir` whose name ends with `suffix`, as [baseName, path]. */
function filesBySuffix(dir, suffix, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) filesBySuffix(p, suffix, out);
    else if (name.endsWith(suffix)) out.push([name.slice(0, -suffix.length), p]);
  }
  return out;
}

/** A retrieved project folder -> the agents' XML text and the asset-library actions by name. */
function readProject(dir, agentNames) {
  const planners = [...filesBySuffix(dir, '.genAiPlannerBundle'), ...filesBySuffix(dir, '.aiAgentDefinitionVersion-meta.xml')];
  if (!planners.length) die(`No .genAiPlannerBundle or .aiAgentDefinitionVersion-meta.xml under ${dir}. Retrieve the agent first: sf project retrieve start -m "GenAiPlannerBundle:<Agent>"`);
  const wanted = agentNames.length ? planners.filter(([n]) => agentNames.some((a) => n === a || n.startsWith(`${a}#`))) : planners;
  if (!wanted.length) die(`No agent named ${agentNames.join(', ')} under ${dir}. Found: ${planners.map(([n]) => n).join(', ')}`);
  const plugins = filesBySuffix(dir, '.genAiPlugin-meta.xml').map(([, p]) => readText(p));
  const functions = {};
  for (const [name, p] of filesBySuffix(dir, '.genAiFunction-meta.xml')) {
    const x = readText(p);
    const tag = (t) => (x.match(new RegExp(`<${t}>([^<]*)</${t}>`)) || [])[1] || null;
    functions[name] = { label: tag('masterLabel'), targetType: tag('invocationTargetType'), target: tag('invocationTarget') };
  }
  return { text: [...wanted.map(([, p]) => readText(p)), ...plugins].join('\n'), functions };
}

const isMain = (() => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (isMain) {
  const args = process.argv.slice(2);
  const flags = ['--org', '--title', '--agent'];
  const val = (flag) => { const i = args.indexOf(flag); return i > -1 ? args[i + 1] : null; };
  const agentNames = args.flatMap((a, i) => (a === '--agent' && args[i + 1] ? [args[i + 1]] : []));
  const positional = args.filter((a, i) => !a.startsWith('--') && !flags.includes(args[i - 1]));
  const org = val('--org');
  if (org && positional.length > 1) die(`Pass either a saved query result or --org, not both - with --org the only path is the output file (got ${positional.join(', ')}).`);
  const [inPath, outPath] = org ? [null, positional[0]] : positional;
  if (!org && !inPath) {
    die('usage: node scripts/agents-to-diagramforce.mjs --org <alias> [out.json] [--agent <ApiName>]... [--title T]\n'
      + '       node scripts/agents-to-diagramforce.mjs <agents.json | agent.genAiPlannerBundle | project dir> [out.json] [--agent <ApiName>]... [--title T]');
  }
  let model;
  try {
    if (org) model = agentsFromOrg(org);
    else if (existsSync(inPath) && statSync(inPath).isDirectory()) { const { text, functions } = readProject(inPath, agentNames); model = agentsFromXml(text, { functions }); }
    else {
      const raw = readText(inPath);
      const t = raw.trimStart();
      // A saved composite response, or query results one after another (splitJsonDocuments also skips the update
      // banner the sf CLI prints before the JSON on some versions).
      if (t.startsWith('<')) model = agentsFromXml(t);
      else { const sets = agentRecordSets(splitJsonDocuments(raw)); if (!sets) throw new Error(`${inPath} holds no agent query result.`); model = agentsFromRecords(sets); }
    }
  } catch (e) { die(e.message); }
  const summary = summarizeAgents(model);
  // From a query, --agent picks by API name; from files each agent is named by its label.
  const only = agentNames.length && model.source === 'query' ? agentNames : null;
  if (only) { const missing = only.filter((n) => !summary.some((s) => s.name === n)); if (missing.length) die(`No agent ${missing.join(', ')} in the query. Agents: ${summary.map((s) => s.name).join(', ')}`); }
  let diagram, stats;
  try { ({ diagram, stats } = buildAgentDiagram(model, { appVersion, title: val('--title'), only })); } catch (e) { die(e.message); }
  const json = JSON.stringify(diagram, null, 2);
  if (outPath) writeFileSync(outPath, json); else console.log(json);
  console.error(`✓ ${diagram.title}\n  ${stats.agents} agent(s) · ${stats.topics} topic(s) · ${stats.actions} action(s) · ${stats.targets} target(s), ${stats.standard} standard action(s) without one`
    + (stats.idTargets ? `\n  ${stats.idTargets} custom target(s) by record id${stats.named ? ' (prompt templates cannot be queried)' : ': run with --org to name Apex and flows, or append their name lists'}` : '')
    + (stats.unresolvedTopics ? `\n  ${stats.unresolvedTopics} asset-library topic(s) named only: retrieve GenAiPlugin metadata into the same folder` : '')
    + (stats.unresolvedActions ? `\n  ${stats.unresolvedActions} asset-library action(s) without a target: retrieve GenAiFunction metadata into the same folder` : '')
    + (stats.skipped ? `\n  ${stats.skipped} action(s) belong to no agent and are not drawn` : ''));
}
