#!/usr/bin/env node
// org-to-selection.mjs — turn raw org metadata into a DRAFT selection for objects-to-diagramforce.mjs.
//
//   node scripts/org-to-selection.mjs fields.csv --title "Sales Core" > selection.json
//   node scripts/org-to-selection.mjs ind.json cpe.json --max-fields 25 > selection.json
//
// This closes the CLI loop. You query the org, this drafts the selection, you PRUNE it, then
// objects-to-diagramforce.mjs draws it. The pruning step is yours on purpose - see below.
//
// ── Where the input comes from ──────────────────────────────────────────────────────────────────────────────
//   core sObjects (CSV, or the same query with --json instead of -r csv: the JSON the app's Load dialog reads, 1.28.0):
//     sf data query -o <org> -t -r csv -q "SELECT EntityDefinition.QualifiedApiName, QualifiedApiName, Label, \
//        DataType, ReferenceTo, RelationshipName, IsNillable FROM FieldDefinition \
//        WHERE EntityDefinition.QualifiedApiName IN ('Account','Contact')" > fields.csv
//   (Not EntityDefinitionId: for a custom object that is its 01I id, not its name. An older CSV with only that
//   column still reads, keyed by the id, and stderr says so.)
//   Data Cloud DMOs (JSON), the simplest route (1.28.0): ONE GET returns every DMO with its keys and relationships,
//   and --only picks the DMOs to draw (186 DMOs, 780 KB on the demo org):
//     sf api request rest "/services/data/v64.0/ssot/metadata?entityType=DataModelObject" -o <org> > dmos.json
//     node scripts/org-to-selection.mjs dmos.json --only ssot__Individual__dlm,ssot__ContactPointEmail__dlm
//   A Data 360 semantic model (1.30.0): one GET returns the model's objects with their dimensions and measures, its
//   logical views and its joins (many-to-one, many-to-many, one-to-one); --only takes the model's object API names:
//     sf api request rest "/services/data/v65.0/ssot/semantic/models" -o <org>                 (the model names)
//     sf api request rest "/services/data/v65.0/ssot/semantic/models/<apiName>" -o <org> > model.json
//     node scripts/org-to-selection.mjs model.json --only Opportunity,Account,Account_Contact
//   Or ONE GET per DMO - the list endpoint is paged with no page token:
//     sf api request rest "/services/data/v67.0/ssot/data-model-objects/ssot__Individual__dlm" -o <org> > ind.json
//   ...plus that DMO's relationships, which the definition does not carry (limit=500: the endpoint's
//   nextPageUrl points back at the page it came from, so one big page is the only complete read):
//     sf api request rest "/services/data/v67.0/ssot/data-model-objects/ssot__Individual__dlm/relationships?limit=500" \
//        -o <org> > ind-rel.json
//
// Format is auto-detected: JSON holding a DMO definition (the single-object response, the list's
// `dataModelObject` array, or the `/ssot/metadata` response) is Data Cloud, and several such files merge by name;
// anything else is the CSV.
//
//   OWD / sharing model (JSON), one query for every object:
//     sf data query -o <org> -t --json -q "SELECT QualifiedApiName, InternalSharingModel, \
//        ExternalSharingModel FROM EntityDefinition WHERE QualifiedApiName IN ('Account','Contact')" > owd.json
//   record counts (JSON), one REST call for every object:
//     sf api request rest "/services/data/v67.0/limits/recordCount?sObjects=Account,Contact" -o <org> > vol.json
//
// Pass either or both with `--owd owd.json` / `--volume vol.json`; objects-to-diagramforce.mjs turns them into
// badges on the cards.
//
// ── What it infers, and what it deliberately does not ───────────────────────────────────────────────────────
// INFERS (all mechanical, all things you should not hand-type):
//   · `keyType` - a field literally named `Id` is the pk; a Lookup/Master-Detail with a resolvable target is an
//     fk. NB `Id` reports its DataType as `Lookup()` with EMPTY parens, so the name is the reliable signal and
//     the type is not.
//   · `relationships` - from `ReferenceTo`, which arrives as a JSON STRING (`{"referenceTo":["Account"]}`), and
//     ONLY when the target object is also in the selection. A link to an object that is not on the canvas would
//     render as a dangling stub, so those are dropped and counted.
//   · a per-object `headerColor`, so the cards are not all one blue.
//
// PASSES THROUGH (facts the org states, which nothing can derive from field metadata - see `--owd` / `--volume`
// below): `sharing` (the org-wide default) and `records` (the row count). Merged by object name, never guessed.
//
// DOES NOT infer: WHICH objects and WHICH fields belong in the diagram. That is judgement, and it is the whole
// reason this is a draft rather than an import. 4 core objects came back as 612 fields in the org this was
// built against; the hand-built MCN Consent Data Model uses 3-14 fields per object. `--keys-only` gets you most
// of the way (keys + required), but read the result before drawing it.
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as palette from './diagram-palette.js';
import { normaliseCategory } from './mapping-convert.js';
import { readText } from './sf-cli.js';
import { objectsConverter, looksLikeFieldDefinitionJson, fieldRowsFromQuery } from './objects-convert.js';

// The logic lives in objects-convert.js since 1.28.0, shared byte-for-byte with the app's Load route; this file is its
// CLI. The exports below are the same names this script always had, so callers and tests are unchanged.
export const {
  parseSharingModels, parseRecordCounts, dmoList, dmoRelationships, buildSelection, RECOMMENDED_MAX_FIELDS,
  parseMaxFields, parseFieldList,
} = objectsConverter({ ...palette, normaliseCategory });
const die = (m) => { console.error(m); process.exit(1); };

// ── CLI ──────────────────────────────────────────────────────────────────────
// Entry point: compare REAL paths. The module URL is symlink-resolved and percent-encoded while argv[1] is as typed,
// and on Windows it uses backslashes, so a name or URL comparison skipped main() (skill-cli-paths.test.js).
const isMain = (() => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (isMain) {
  const args = process.argv.slice(2);
  const VALUED = new Set(['--only', '--max-fields', '--fields', '--owd', '--volume', '--title']);
  const files = args.filter((a, i) => !a.startsWith('--') && !VALUED.has(args[i - 1]));
  const val = (flag) => { const i = args.indexOf(flag); return i > -1 ? args[i + 1] : null; };
  if (!files.length) die('usage: node scripts/org-to-selection.mjs <fields.csv | dmo.json [dmo-rel.json dmo2.json ...]> [--only A,B] [--keys-only]'
    + ' [--max-fields N|all] [--fields Obj.Field,Obj.Other] [--owd owd.json] [--volume counts.json] [--title T]');
  // A DMO file is JSON (the list response or one object's definition); anything else is the FieldDefinition CSV.
  // The Salesforce CLI prints warnings before JSON, so find the payload rather than trusting position.
  const dmoDocs = [], relDocs = [], csv = [], fieldJson = [];
  let truncated = 0;
  for (const file of files) {
    let raw;
    try { raw = readText(file); } catch (e) { die(`Could not read ${file}: ${e.message}`); }
    // From the first `[` OR `{`: dmoList and dmoRelationships take an array (of definitions, of pages), and slicing
    // from the first `{` made an array file fail to parse and fall through to the CSV reader. Each start is tried,
    // so a bracket in a banner line cannot hide the payload.
    let doc = null;
    for (const i of [raw.indexOf('['), raw.indexOf('{')].filter((n) => n > -1).sort((a, b) => a - b)) {
      try { doc = JSON.parse(raw.slice(i)); break; } catch { doc = null; }
    }
    const pages = doc ? [].concat(doc).filter((p) => Array.isArray(p?.relationships)) : [];
    // The FieldDefinition query run with --json (1.28.0): the same rows as the CSV, read by the app's reader.
    if (doc && looksLikeFieldDefinitionJson(JSON.stringify(doc))) fieldJson.push(doc);
    else if (doc && dmoList(doc).length) dmoDocs.push(doc);
    else if (pages.length) {
      relDocs.push(doc);
      // The endpoint pages with a nextPageUrl that points back at the same page, so a short page is lost data.
      // Each page is checked on its own: an array is one page per DMO, and summing rows across pages let one
      // DMO's complete page hide another's shortfall. A second page of the same DMO repeats the first.
      truncated += pages.filter((p) => Number(p.totalSize) > p.relationships.length).length;
    } else csv.push(raw);
  }
  if ((csv.length || fieldJson.length) && dmoDocs.length) die('Mix of FieldDefinition rows and DMO JSON - pass one kind at a time.');
  // A Data 360 semantic model (1.30.0) is read whole: its many-to-many and one-to-one joins draw only from the model.
  const semanticDocs = dmoDocs.filter((d) => Array.isArray(d?.semanticDataObjects));
  if (semanticDocs.length && dmoDocs.length > 1) die('One semantic model at a time, and not with DMO files - the model names its own objects and joins.');
  if (csv.length + fieldJson.length > 1) die('One FieldDefinition result at a time - name every object in its query\'s IN list instead.');
  if (relDocs.length && !dmoDocs.length) die('A DMO relationships file needs the DMO definitions beside it - pass both.');
  if (csv.length > 1) die('One FieldDefinition CSV at a time - name every object in its query\'s IN list instead.');
  // Several DMO files merge into one catalogue; the same DMO fetched twice counts once.
  let input;
  if (fieldJson.length) {
    try {
      const { rows, partial } = fieldRowsFromQuery(fieldJson[0]);
      if (partial) console.error(`  note: one page of a longer result (${partial.received} of ${partial.total ?? 'more'} fields) - sf data query --json fetches every page`);
      input = { fieldRows: rows };
    } catch (e) { die(e.message); }
  } else input = csv.length ? csv[0] : semanticDocs.length ? semanticDocs[0]
    : { dataModelObject: [...new Map(dmoDocs.flatMap(dmoList).map((o) => [o.name, o])).values()],
      // A `/ssot/metadata` response carries its own relationships, so the DMO files are read for them too.
      relationships: [...dmoDocs, ...relDocs].flatMap(dmoRelationships) };

  /** Read an annotation payload straight from the CLI. Sliced from the first `{` or `[` for the same reason the
   *  DMO catalogue is: `sf` prints its update banner before the JSON on some versions. */
  const annotation = (flag, parse) => {
    const path = val(flag);
    if (!path) return null;
    let text;
    try { text = readText(path); } catch (e) { return die(`Could not read ${path}: ${e.message}`); }
    const start = text.search(/[[{]/);
    if (start < 0) return die(`${path} contains no JSON - ${flag} takes the raw org response.`);
    try { return parse(JSON.parse(text.slice(start))); } catch (e) { return die(`Could not parse ${path}: ${e.message}`); }
  };

  const opts = {
    only: (val('--only') || '').split(',').map((s) => s.trim()).filter(Boolean),
    keysOnly: args.includes('--keys-only'),
    maxFields: parseMaxFields(val('--max-fields')),
    fields: (() => { try { return parseFieldList(val('--fields')); } catch (e) { die(e.message); } })(),
    sharing: annotation('--owd', parseSharingModels),
    records: annotation('--volume', parseRecordCounts),
    title: val('--title'),
  };
  // The shared converter throws where this script used to exit; the message is the same.
  let selection, stats;
  try { ({ selection, stats } = buildSelection(input, opts)); } catch (e) { die(e.message); }
  console.log(JSON.stringify(selection, null, 2));
  console.error(`✓ draft selection: ${stats.objects} objects · ${stats.fields} fields · ${stats.relationships} relationships`
    + `${stats.pinnedFields ? `\n  kept only the ${stats.pinnedFields === 1 ? 'field' : 'fields'} named in --fields`
      + ` (dropped ${stats.pinnedFields} other(s) on those objects)` : ''}`
    + `${stats.missingFields?.length ? `\n  NOT FOUND in the org: ${stats.missingFields.join(', ')}`
      + ' - check the spelling, or the field has been removed' : ''}`
    + `${stats.prunedFields ? `\n  pruned ${stats.prunedFields} field(s)` : ''}`
    + `${stats.lostToPruning ? ` - which cost ${stats.lostToPruning} relationship(s); re-run with a larger --max-fields to keep them` : ''}`
    // --only FILTERS the input, it cannot add to it: a FieldDefinition CSV holds only the objects its query named.
    + `${stats.droppedRels ? `\n  ${stats.droppedRels} relationship(s) point outside the selection and were dropped (${typeof input === 'string' || input.fieldRows
      ? 'add those objects to the FieldDefinition query\'s IN list and re-export to keep them'
      : semanticDocs.length ? 'add those objects to --only to keep them'
        : 'add those DMOs to --only, or fetch them and their /relationships, to keep them'})` : ''}`
    + `${stats.opaqueObjects?.length ? `\n  ${stats.opaqueObjects.length} object(s) named by a CustomObject id`
      + ` (${stats.opaqueObjects.join(', ')}): add EntityDefinition.QualifiedApiName to the FieldDefinition query's`
      + ' SELECT and re-export, or their cards carry the id and their relationships are dropped' : ''}`
    // Only DMO input can lack relationships: a FieldDefinition result states its lookups, and `/ssot/metadata` its own.
    + `${!csv.length && !fieldJson.length && !semanticDocs.length && !input.relationships?.length ? '\n  NO RELATIONSHIPS: a DMO definition carries none - also pass each DMO\'s'
      + ' /relationships?limit=500 response to draw them' : ''}`
    + `${truncated ? `\n  ${truncated} relationships page(s) hold fewer rows than their totalSize - re-fetch with a larger limit` : ''}`
    + `${stats.annotatedSharing ? `\n  sharing model on ${stats.annotatedSharing} object(s)` : ''}`
    + `${stats.annotatedRecords ? `\n  record count on ${stats.annotatedRecords} object(s)` : ''}`
    + `${stats.unmatched?.length ? `\n  NOT ANNOTATED: ${stats.unmatched.join(', ')}`
      + ' - the object is missing from the --owd / --volume payload, so it gets no badge' : ''}`
    + `\n  REVIEW BEFORE DRAWING - which objects and fields belong is a judgement this cannot make.`);
}
