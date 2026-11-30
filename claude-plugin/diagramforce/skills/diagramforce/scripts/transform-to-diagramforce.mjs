#!/usr/bin/env node
// transform-to-diagramforce.mjs - a Data 360 BATCH DATA TRANSFORM -> a Diagramforce Flow diagram (1.28.2): a card per
// step (input, filter, transform, append, join, aggregate, update, output) laid out as on the transform canvas, each
// card carrying its settings. The same conversion as the app's Load dialog: transform-convert.js.
//
//   sf api request rest "/services/data/v64.0/ssot/data-transforms/<name>" -o <org> > tx.json
//   node scripts/transform-to-diagramforce.mjs tx.json out.json [--title T]
//
// List the org's transforms with `sf api request rest "/services/data/v64.0/ssot/data-transforms" -o <org>`. Only BATCH
// transforms are drawn: a STREAMING one is SQL, and a hidden system one (STL_HIDDEN) has no steps; both say so.
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { transformToDiagram } from './transform-convert.js';
import { readText } from './sf-cli.js';

const die = (m) => { console.error(m); process.exit(1); };
// The bundled spec's "Spec snapshot: vX", as the other CLIs stamp it.
const SPEC_VERSION = (() => {
  try { return (readFileSync(new URL('../references/DIAGRAM_JSON_SPEC.md', import.meta.url), 'utf8').match(/Spec snapshot: v([\d.]+)/) || [])[1] || '1'; }
  catch { return '1'; }
})();

/** The diagram for one transform GET. Exported for tests and other scripts. */
export const buildTransformDiagram = (doc, { title, appVersion = SPEC_VERSION } = {}) => transformToDiagram(doc, { title, appVersion });

const isMain = (() => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (isMain) {
  const args = process.argv.slice(2);
  const val = (flag) => { const i = args.indexOf(flag); return i > -1 ? args[i + 1] : null; };
  const [inPath, outPath] = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--title');
  if (!inPath) die('usage: node scripts/transform-to-diagramforce.mjs <transform.json> [out.json] [--title T]');
  let doc;
  // From the first `{`: the sf CLI prints its update banner before the JSON on some versions.
  try { const raw = readText(inPath); doc = JSON.parse(raw.slice(raw.indexOf('{'))); } catch (e) { die(`Could not read ${inPath}: ${e.message}`); }
  let diagram, stats;
  try { ({ diagram, stats } = buildTransformDiagram(doc, { title: val('--title') })); } catch (e) { die(e.message); }
  const json = JSON.stringify(diagram, null, 2);
  if (outPath) writeFileSync(outPath, json); else console.log(json);
  console.error(`✓ ${diagram.title}\n  ${stats.cards} steps · ${stats.links} connectors · ${stats.inputs} input(s) · ${stats.outputs} output(s)`
    + (stats.canvas ? '' : '\n  no canvas layout in the definition: steps laid out by order'));
}
