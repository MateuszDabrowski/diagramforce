#!/usr/bin/env node
// make-share-url.mjs — turn an authored Diagramforce diagram into a ONE-CLICK https://diagramforce.com/#diagram=
// link, so the user opens the diagram by clicking rather than by downloading a file and opening it via Load > File.
//
//   node scripts/make-share-url.mjs my-diagram.json
//   node scripts/make-share-url.mjs my-diagram.json --origin https://diagramforce.com
//   node scripts/make-share-url.mjs my-diagram.json --embed     # an <iframe> for docs: a read-only view (1.28.0)
//
// Zero dependencies. The app encodes with `pako.deflateRaw`; Node's built-in `zlib.deflateRawSync` accepts the
// same `dictionary` option, so no package is needed. The two compressors may emit DIFFERENT BYTES for the same
// input - deflate output is not stable across implementations - and that is fine: the app only ever INFLATES,
// and both streams inflate to the identical JSON. dev/tests/e2e/share-url-replica.spec.js proves exactly that by
// feeding this script's output through the SHIPPED decoder in a real browser.
//
// ── The one rule that matters ────────────────────────────────────────────────────────────────────────────────
// MIN, MIN_V2 and DICT_V2_TEXT below are VERBATIM COPIES of js/share-codec.js and are FROZEN. A single changed
// character produces links the app cannot decode. Never hand-edit them; dev/tests/share-codec-replica.test.js
// source-parses both files and fails if they differ by so much as whitespace. When the app ships a codec v3,
// this script gains a v3 branch and KEEPS the v2 one - every link ever emitted must stay decodable.
//
// ── Size ceiling ─────────────────────────────────────────────────────────────────────────────────────────────
// Browsers and chat clients start truncating links past roughly 8000 characters. Measured: a converted 20-element
// Salesforce Flow lands near 3300, comfortably inside; the big Data Cloud field-mapping diagrams reach 12-16k and
// do NOT fit. The script REFUSES to emit an over-length link rather than handing over one that silently breaks -
// exit code 2, with the advice to deliver the .json file instead.
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import { readText } from './sf-cli.js';

// The version this skill's bundled spec targets (its "Spec snapshot: vX" marker), read the way render-diagram.mjs
// and the converters read it. A link with no version opens behind the app's red "probably won't load" dialog.
export const SPEC_VERSION = (() => {
  try { return (readFileSync(new URL('../references/DIAGRAM_JSON_SPEC.md', import.meta.url), 'utf8').match(/Spec snapshot: v([\d.]+)/) || [])[1] || '1.0.0'; }
  catch { return '1.0.0'; }
})();

// ── FROZEN, verbatim from js/share-codec.js ──────────────────────────────────────────────────────────────────
const MIN = Object.freeze({
  // Top-level / per-cell core
  cells: 'C', graph: 'G', type: 't', position: 'p', size: 's', attrs: 'a',
  ports: 'P', parent: '!', embeds: 'E',
  id: '[', angle: ']',
  // Geometry
  width: 'w', height: 'h',
  // Link
  source: 'u', target: 'D', vertices: 'V', labels: 'L',
  router: '$', connector: 'c',
  // Ports
  groups: 'g', items: 'I', args: 'A',
  group: '=', name: '>',
  // Markup
  markup: 'm', selector: 'S', tagName: 'N',
  circle: '(', magnet: ')',
  // Attr selectors (from sf.* shape definitions)
  body: 'B', label: 'l', subtitle: 'b', headerLabel: 'H',
  accent: 'k', icon: 'O', line: 'n',
  // Common attr fields
  fill: 'f', stroke: 'R', strokeWidth: 'W',
  fontSize: 'F', fontWeight: '*', fontFamily: '%',
  textAnchor: 'X', textVerticalAnchor: 'Y',
  opacity: 'o', text: 'T',
  ref: '_', refX: 'q', refY: 'Q',
  refWidth: '~', refHeight: '|',
  rx: '.', ry: ',',
  // df-specific user-visible properties
  iconId: 'j', iconColor: 'J',
  userTextColor: 'U', customColors: 'K',
  lineStyle: '?',
  showLabels: '+', showFieldLengths: '@', keyFieldsOnly: '#',
  showAssignee: ':', showProgress: ';', showBottomLabel: '<',
  fields: '/', description: '&', color: 'M',
});

const MIN_V2 = Object.freeze({
  ...MIN,
  // Field-array keys (per-field; high frequency in Data Model / Mapping diagrams)
  apiName: 'e', keyType: 'i', fid: 'Z', required: '^', length: '`', deprecated: '-',
  // Object / link / shape props introduced after v1
  category: "'",
  mappingType: 'mt', expressionRule: 'xr', linkKind: 'lk', layerStage: 'ls',
  objectName: 'on', headerColor: 'hc', headerIcon: 'hi', connectionFrequency: 'cf',
  taskName: 'tn', taskDescription: 'td', descriptionWidth: 'dw',
  personName: 'pn', jobTitle: 'jt', tags: 'tg', raci: 'rc', vacant: 'vc',
  taskLabel: 'tl', progress: 'pg', barColor: 'bc', assignee: 'as',
});

const DICT_V2_TEXT =
  // Type strings (all shapes, incl. v1.15.0 additions) — least-frequent first
  '"t":"sf.GanttMarker""t":"sf.GanttTimeline""t":"sf.GanttGroup""t":"sf.GanttMilestone""t":"sf.GanttTask"' +
  '"t":"sf.SequenceFragment""t":"sf.SequenceActivation""t":"sf.SequenceActor""t":"sf.SequenceParticipant"' +
  '"t":"sf.BpmnPool""t":"sf.BpmnSubprocess""t":"sf.BpmnGateway""t":"sf.BpmnTask""t":"sf.BpmnEvent"' +
  '"t":"sf.TaskGroup""t":"sf.Task""t":"sf.OrgPerson""t":"sf.Note""t":"sf.TextLabel""t":"sf.Zone""t":"sf.Container""t":"sf.SimpleNode""t":"sf.DataObject"' +
  // Data-Cloud value patterns (mapping links + layer zones)
  '"lk":"mapping""mt":"Standard""mt":"Formula""ls":"source""ls":"dlo""ls":"dmo""ls":"activation"' +
  // Field-row patterns — the dominant content of a slimmed Data Model share
  '"t":"Text""t":"Number""t":"Date""t":"Boolean""t":"Id""^":false,"-":false}"i":"pk""i":"fk""i":"fqk"' +
  // Icon placeholder wrapper (Q2 — every stripped icon shares this exact prefix)
  'data:image/svg+xml,<svg data-icon-id="' +
  // Link source/target wrappers
  '"u":{"[":"' + '"},"D":{"[":"' + '"},"';
const DICT_V2 = Buffer.from(DICT_V2_TEXT, 'utf8');
// ── end frozen block ─────────────────────────────────────────────────────────────────────────────────────────

const own = (table, k) => Object.prototype.hasOwnProperty.call(table, k);

/** Rename long JSON keys to their single-char codes. Same walker as the app's: OWN keys of the table only (a key
 *  named `toString` must not come back as the text of a function), and `__proto__` is never assigned. */
function remapKeys(value, table) {
  if (Array.isArray(value)) return value.map((v) => remapKeys(v, table));
  if (value && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value)) {
      if (k === '__proto__') continue;
      out[own(table, k) ? table[k] : k] = remapKeys(value[k], table);
    }
    return out;
  }
  return value;
}

// v3 (app 1.24.4+): v2 with an escape for keys that ARE a short code - `t`, `on`, `as` - which v2 would expand into
// the wrong long key on open. Written only when a diagram has such a key, so every other link stays v2, byte for
// byte. Mirrors js/share-codec.js; share-codec-replica.test.js pins the escape character.
const ESC_V3 = '\u0001';
const CODES_V2 = new Set(Object.values(MIN_V2));
const needsEscapeV3 = (k) => (CODES_V2.has(k) && !own(MIN_V2, k)) || k.startsWith(ESC_V3);
function hasCodecCollision(value) {
  if (Array.isArray(value)) return value.some(hasCodecCollision);
  if (value && typeof value === 'object') return Object.keys(value).some((k) => k !== '__proto__' && (needsEscapeV3(k) || hasCodecCollision(value[k])));
  return false;
}
function minifyV3(value) {
  if (Array.isArray(value)) return value.map(minifyV3);
  if (value && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value)) {
      if (k === '__proto__') continue;
      out[needsEscapeV3(k) ? ESC_V3 + k : (own(MIN_V2, k) ? MIN_V2[k] : k)] = minifyV3(value[k]);
    }
    return out;
  }
  return value;
}

const bytesToUrlSafe = (bytes) =>
  Buffer.from(bytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** Encode a SHARE-DATA object to `v2.<base64url>` — the app's encodeShareV2, in Node. */
export function encodeShareV2(data) {
  const json = JSON.stringify(remapKeys(data, MIN_V2));
  return 'v2.' + bytesToUrlSafe(deflateRawSync(Buffer.from(json, 'utf8'), { dictionary: DICT_V2, level: 9 }));
}

/** Encode to `v3.<base64url>` — the app's encodeShareV3, in Node. */
export function encodeShareV3(data) {
  const json = JSON.stringify(minifyV3(data));
  return 'v3.' + bytesToUrlSafe(deflateRawSync(Buffer.from(json, 'utf8'), { dictionary: DICT_V2, level: 9 }));
}

/** v2 unless a key would collide with a short code, then v3 — the app's encodeShare. */
export function encodeShare(data) {
  return hasCodecCollision(data) ? encodeShareV3(data) : encodeShareV2(data);
}

/** The FILE envelope the skill authors is NOT the SHARE envelope the codec takes. buildShareURL() in
 *  js/persistence/share-orchestration.js builds `{ v, av, name, type, mappingMode, graph }` - different key
 *  names from the file's `{ version, appVersion, title, diagramType, graph }`, and getting this wrong yields a
 *  link that decodes to an empty diagram rather than an error. Exported so the test can assert the mapping. */
export function fileToShareData(file) {
  return {
    v: 1,
    av: file.appVersion ? String(file.appVersion) : SPEC_VERSION,   // stamped when missing, like render-diagram.mjs
    name: String(file.title || 'Diagram'),   // a numeric title would reach the app as a numeric tab name
    type: file.diagramType || 'architecture',
    mappingMode: !!file.mappingMode,
    // No slimForShare pass: that strips load-reconstructable data (default ports, baked icon artwork) which
    // authored JSON does not carry in the first place. Skipping it costs a few percent of payload, never
    // correctness - the app rebuilds those on load either way.
    // A FLAT file (top-level `cells`, no `graph`) validates and opens in the app, which rewraps it
    // (json-pipeline.js), so take the same rule. Reading only `graph` linked such a file to an empty tab.
    graph: file.graph || (Array.isArray(file.cells) ? { cells: file.cells } : { cells: [] }),
  };
}

const MAX_URL = 8000;   // past this, browsers and chat clients start truncating

/** The iframe for a share link: the same address with `?embed`, the app's read-only viewer (js/embed.js, 1.28.0). A
 *  VERBATIM copy of `embedCode` in js/persistence/share-orchestration.js (dev/tests/skill-sync.test.js compares the two),
 *  so a page Claude writes embeds exactly what the app's Share pane hands out. */
export function embedCode(url, title) {
  const src = String(url).replace('#', '?embed#');
  const attr = (v) => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  return `<iframe src="${attr(src)}" title="${attr(title || 'Diagram')}" width="100%" height="600" `
    + 'style="border:0" loading="lazy" allowfullscreen></iframe>';
}

export function makeShareUrl(file, origin = 'https://diagramforce.com/') {
  const url = `${origin.replace(/\/*$/, '/')}#diagram=${encodeShare(fileToShareData(file))}`;
  return { url, length: url.length, fits: url.length <= MAX_URL };
}

// ── CLI ──────────────────────────────────────────────────────────────────────
// Entry point: compare REAL paths. The module URL is symlink-resolved and percent-encoded while argv[1] is as typed,
// and on Windows it uses backslashes, so a name or URL comparison skipped main() (skill-cli-paths.test.js).
const isMain = (() => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (isMain) {
  const args = process.argv.slice(2);
  // `--origin <url>` takes a value, which is not the file wherever the flag sits.
  const file = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--origin');
  const oi = args.indexOf('--origin');
  const origin = oi > -1 ? args[oi + 1] : 'https://diagramforce.com/';
  if (!file) {
    console.error('Usage: node scripts/make-share-url.mjs <diagram.json> [--origin https://diagramforce.com] [--embed]');
    process.exit(1);
  }
  let parsed;
  try {
    parsed = JSON.parse(readText(file));
  } catch (err) {
    console.error(`Could not read ${file}: ${err.message}`);
    process.exit(1);
  }
  if (parsed.schema === 'diagramforce-export' || parsed.schema === 'diagramforce-templates') {
    console.error('That is a multi-diagram bundle. A share link carries ONE diagram - export a single one first.');
    process.exit(1);
  }
  // A link to no cells opens an empty tab, which the user would read as a broken diagram.
  const cells = fileToShareData(parsed).graph?.cells;
  if (!Array.isArray(cells) || !cells.length) {
    console.error(`${file} has no cells - a link would open an empty diagram. Put them in "graph": { "cells": [...] }.`);
    process.exit(1);
  }
  // stderr, so stdout stays the bare URL a caller can capture.
  if (!parsed.appVersion) console.error(`⚠ ${file}: no appVersion - the link carries ${SPEC_VERSION} (add "appVersion" to the file)`);
  const { url, length, fits } = makeShareUrl(parsed, origin);
  if (!fits) {
    console.error(`Too large for a link: ${length} chars (ceiling ${MAX_URL}).`);
    console.error('Hand the user the .json file instead and tell them to open it via Load > File, or drop it on the app.');
    process.exit(2);
  }
  // --embed: the read-only view as an iframe, for a Confluence, Notion or SharePoint page or any HTML the user publishes.
  if (args.includes('--embed')) {
    console.log(embedCode(url, parsed.name || parsed.title));
    console.error(`✓ embed code, link ${length} chars (ceiling ${MAX_URL}). The page shows the diagram read-only, fitted to the frame.`);
  } else {
    console.log(url);
    console.error(`✓ ${length} chars (ceiling ${MAX_URL})`);
  }
}
