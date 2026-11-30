#!/usr/bin/env node
// objects-to-diagramforce.mjs — turn a SELECTION of Salesforce objects into a Diagramforce `datamodel` diagram.
//
//   node scripts/objects-to-diagramforce.mjs selection.json [out.json]
//
// Works for BOTH core sObjects (Account, Contact, custom objects) and Data Cloud DMOs (`ssot__*__dlm`) - they
// are the same thing to this script: named objects with typed fields and relationships between them.
//
// ── The division of labour, which is the whole design ────────────────────────────────────────────────────────
// YOU (or the agent) decide WHAT goes in the diagram; this script handles HOW it is drawn. That split is
// deliberate: a mature org has hundreds of objects and `Account` alone can carry 400+ fields, so a whole-org
// dump is both unloadable (MAX_CELL_COUNT is 2000) and unreadable. "Which objects and which fields matter for
// THIS diagram" is a judgement call, and judgement is the part a CLI cannot make. The official MCN Consent Data
// Model - 21 objects, 3 to 14 fields each out of DMOs carrying up to 118 - is exactly that judgement applied by
// hand, and it is the shape this script exists to reproduce.
//
// So: query the org, pick, write a selection, run this. The mechanical parts you should NOT hand-author -
// stable field ids, field ports, ER crow's-foot markers, zone embedding, layout - are what this does.
//
// ── Selection format ────────────────────────────────────────────────────────────────────────────────────────
// {
//   "title": "MCN Consent Data Model",
//   "zones":   [ { "label": "Contact Points", "objects": ["ssot__ContactPointEmail__dlm"] } ],
//   "objects": [ { "name": "ssot__ContactPointEmail__dlm", "label": "Contact Point Email",
//                  "category": "Profile", "headerColor": "#1D73C9",
//                  "sharing": { "internal": "Private", "external": "Private" }, "records": 92,
//                  "fields": [ { "label": "Id", "apiName": "ssot__Id__c", "type": "Text",
//                                "keyType": "pk", "required": true } ] } ],
//   "relationships": [ { "from": "ssot__ContactPointEmail__dlm.ssot__PartyId__c",
//                        "to":   "ssot__Individual__dlm.ssot__Id__c" } ]
// }
//
// `sharing` and `records` are OPTIONAL and produce the badge strip above each card plus a key. `sharing.internal`
// is the org-wide default (EntityDefinition.InternalSharingModel: Private / Read / ReadSelect / ReadWrite /
// ReadWriteTransfer / FullAccess / ControlledBy...); `external` is the community-and-portal model and is shown
// only when it differs. Omit both and the output is exactly what it was before badges existed.
//
// `relationships` are ONE-to-MANY as written: `to` is the ONE end (the parent's key), `from` is the MANY end
// (the child's foreign key) - which is how a Salesforce lookup reads, so `Contact.AccountId -> Account.Id`.
//
// ── Getting the raw material out of an org ──────────────────────────────────────────────────────────────────
//   core objects:  sf data query -t -r csv -o <org> \
//                    -q "SELECT EntityDefinition.QualifiedApiName, QualifiedApiName, Label, DataType, \
//                        ReferenceTo, RelationshipName, IsNillable FROM FieldDefinition \
//                        WHERE EntityDefinition.QualifiedApiName IN ('Account','Contact')"
//                  (EntityDefinition.QualifiedApiName is what org-to-selection.mjs groups fields by; the
//                  EntityDefinitionId of a custom object is its 01I id, not its name.) `DataType` reads
//                  `Lookup(Account)` and `ReferenceTo` resolves the target, so a relationship needs no extra lookup.
//   Data Cloud:    one GET per DMO, /services/data/v67.0/ssot/data-model-objects/<name> (the list is paged
//                  with no page token). DMO definitions carry no relationships - add those by hand.
//   Both go through org-to-selection.mjs first, which drafts the selection this script draws.
//
// Emits the standard single-diagram envelope, validated by scripts/validate-diagram.mjs.
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as palette from './diagram-palette.js';
import { normaliseCategory } from './mapping-convert.js';
import { readText } from './sf-cli.js';
import { objectsConverter } from './objects-convert.js';

// The logic lives in objects-convert.js since 1.28.0, shared byte-for-byte with the app's Load route; this file is its
// CLI. `buildDiagram` keeps its signature: the version defaults to the bundled spec's.
const { buildDiagram: draw } = objectsConverter({ ...palette, normaliseCategory });

// Read the version from the bundled spec's "Spec snapshot: vX" marker rather than hardcoding it, the way
// flow-to-diagramforce.mjs already does. The hardcoded default sat at '1.21.7' through two releases and stamped
// every converted data model with a version the app had moved past - and because the caller at the bottom of
// this file never passes the argument, the default WAS the shipped value, not a fallback.
const SPEC_VERSION = (() => {
  try {
    const spec = readFileSync(new URL('../references/DIAGRAM_JSON_SPEC.md', import.meta.url), 'utf8');
    return (spec.match(/Spec snapshot: v([\d.]+)/) || [])[1] || '1';
  } catch { return '1'; }
})();
export const buildDiagram = (spec, appVersion = SPEC_VERSION) => draw(spec, appVersion);
const die = (msg) => { console.error(msg); process.exit(1); };

// ── CLI ──────────────────────────────────────────────────────────────────────
// Entry point: compare REAL paths. The module URL is symlink-resolved and percent-encoded while argv[1] is as typed,
// and on Windows it uses backslashes, so a name or URL comparison skipped main() (skill-cli-paths.test.js).
const isMain = (() => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (isMain) {
  const [inPath, outPath] = process.argv.slice(2);
  if (!inPath) die('usage: node scripts/objects-to-diagramforce.mjs <selection.json> [out.json]');
  let spec;
  try { spec = JSON.parse(readText(inPath)); }
  catch (e) { die(`Could not read ${inPath}: ${e.message}`); }
  let diagram, stats;
  try { ({ diagram, stats } = buildDiagram(spec)); } catch (e) { die(e.message); }
  const json = JSON.stringify(diagram, null, 2);
  if (outPath) writeFileSync(outPath, json); else console.log(json);
  console.error(`✓ ${diagram.title}
  objects ${stats.objects} · fields ${stats.fields} · relationships ${stats.links} · zones ${stats.zones}${
    stats.badges ? ` · badges ${stats.badges}` : ''}${
    stats.warnings.length ? `\n  warnings:\n${stats.warnings.map((w) => `    - ${w}`).join('\n')}` : ''}`);
}
