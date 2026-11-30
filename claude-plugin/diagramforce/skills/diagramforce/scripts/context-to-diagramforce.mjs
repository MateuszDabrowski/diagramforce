#!/usr/bin/env node
// context-to-diagramforce.mjs - a Salesforce CONTEXT DEFINITION (Revenue Cloud / Industries Context Service) -> a
// Diagramforce Data Mapping diagram (1.28.0): the objects each chosen mapping reads, the context nodes with every
// attribute's tags, and a connector per attribute mapping. The same conversion as the app's Load dialog:
// context-convert.js translates, mapping-convert.js draws.
//
//   sf api request rest "/services/data/v64.0/connect/context-definitions/SalesTransactionContext__stdctx" -o <org> > ctx.json
//   node scripts/context-to-diagramforce.mjs ctx.json --list                     # the mappings, with what each draws
//   node scripts/context-to-diagramforce.mjs ctx.json out.json                   # the definition's default mapping
//   node scripts/context-to-diagramforce.mjs ctx.json out.json --mappings QuoteEntitiesMapping,OrderEntitiesMapping
//
// List the org's definitions with `sf api request rest "/services/data/v64.0/connect/context-definitions" -o <org>`.
// Several mappings at once show every object that feeds an attribute (Quote and Order into the same sales transaction).
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DF_COLORS } from './diagram-palette.js';
import { buildDiagram as buildMappingDiagram } from './mapping-convert.js';
import { describeContextDefinition, contextMaps, defaultContextMapping } from './context-convert.js';
import { readText } from './sf-cli.js';

const die = (m) => { console.error(m); process.exit(1); };
// The bundled spec's "Spec snapshot: vX", as the other CLIs stamp it: without it the drawer falls back to an old version.
const SPEC_VERSION = (() => {
  try { return (readFileSync(new URL('../references/DIAGRAM_JSON_SPEC.md', import.meta.url), 'utf8').match(/Spec snapshot: v([\d.]+)/) || [])[1] || '1'; }
  catch { return '1'; }
})();

/** The diagram for the named mappings (or the default one). Exported for tests and other scripts. */
export function buildContextDiagram(doc, { mappings, title, appVersion = SPEC_VERSION } = {}) {
  const cm = contextMaps(doc, { mappings });
  const { diagram, stats } = buildMappingDiagram(cm.maps, {
    title: title || cm.title, appVersion, fieldTypes: cm.fieldTypes,
    stageOf: (n) => (cm.contextNames.has(n) ? 'context' : 'source'),
    stages: [{ key: 'context', label: 'Context Definition', color: DF_COLORS.purple, generic: true }],
  });
  return { diagram, stats: { ...cm.stats, links: stats.fieldLinks ?? null } };
}

const isMain = (() => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (isMain) {
  const args = process.argv.slice(2);
  const val = (flag) => { const i = args.indexOf(flag); return i > -1 ? args[i + 1] : null; };
  const [inPath, outPath] = args.filter((a, i) => !a.startsWith('--') && !['--mappings', '--title'].includes(args[i - 1]));
  if (!inPath) die('usage: node scripts/context-to-diagramforce.mjs <context-definition.json> [out.json] [--mappings A,B] [--title T] [--list]');
  let doc;
  try { const raw = readText(inPath); doc = JSON.parse(raw.slice(raw.indexOf('{'))); } catch (e) { die(`Could not read ${inPath}: ${e.message}`); }
  let desc;
  try { desc = describeContextDefinition(doc); } catch (e) { die(e.message); }
  if (args.includes('--list')) {
    console.log(`${desc.name}: ${desc.nodes} nodes, ${desc.attributes} attributes. Default mapping: ${defaultContextMapping(desc) || 'none'}`);
    for (const m of desc.mappings) {
      console.log(`  ${m.name}${m.isDefault ? ' (default)' : ''}: ${m.rows ? `${m.objects.length} objects into ${m.nodes} nodes, ${m.rows} attributes - ${m.objects.join(', ')}` : 'maps no attributes'}`);
    }
    process.exit(0);
  }
  const mappings = (val('--mappings') || '').split(',').map((s) => s.trim()).filter(Boolean);
  const unknown = mappings.filter((n) => !desc.mappings.some((m) => m.name === n));
  if (unknown.length) die(`No mapping named ${unknown.join(', ')} - run with --list to see them.`);
  let diagram, stats;
  try { ({ diagram, stats } = buildContextDiagram(doc, { mappings, title: val('--title') })); } catch (e) { die(e.message); }
  const json = JSON.stringify(diagram, null, 2);
  if (outPath) writeFileSync(outPath, json); else console.log(json);
  console.error(`✓ ${diagram.title}\n  ${stats.objects} objects into ${stats.nodes} context nodes · ${stats.rows} attribute mappings · ${stats.mappings} mapping(s)`);
}
