// objects-convert.js - Salesforce objects -> a Diagramforce data model (ERD). Shared VERBATIM with
// claude-plugin/diagramforce/skills/diagramforce/scripts/objects-convert.js (dev/tests/skill-sync.test.js enforces
// byte-identity): the app's Load route (Paste / File / drop, 1.28.0) and the Claude plugin's CLI (org-to-selection.mjs,
// then objects-to-diagramforce.mjs) draw the same diagram from the same org metadata.
//
// IMPORT-FREE, like every converter shared with the plugin: the app rewrites each of its imports with a `?v=` cache
// key, so a shared file cannot import anything. The palette and the Data Cloud category normaliser are INJECTED by the
// host instead (objectsConverter at the bottom), so nothing here restates a colour.
//
// Two halves, each in its own scope because the two scripts they came from (until 1.28.0) reuse names such as `die`:
//   selectionApi - FieldDefinition rows (the sf CLI's CSV, or its --json / a REST /query response) or Data Cloud DMO
//                  definitions -> objects, fields, keys and relationships, ranked and capped
//   drawingApi   - a selection -> the diagram: cards, ports, field-to-field ER links, zones, badges, layout
// Each half keeps the header and comments it had as a script, history and measurements included.

/** The FieldDefinition columns both readers need. `EntityDefinition.QualifiedApiName`, not `EntityDefinitionId`: for a
 *  custom object the id is its 01I id, while ReferenceTo names targets by API name. */
export const FIELD_DEFINITION_FIELDS = 'EntityDefinition.QualifiedApiName, QualifiedApiName, Label, DataType, ReferenceTo, '
  + 'RelationshipName, IsNillable';
/** The one query an in-app import needs, for the named objects. */
export const fieldDefinitionQuery = (objects) => `SELECT ${FIELD_DEFINITION_FIELDS} FROM FieldDefinition `
  + `WHERE EntityDefinition.QualifiedApiName IN (${objects.map((o) => `'${o}'`).join(', ')})`;

/** The object that holds `records`: a REST /query response itself, or the sf CLI's `result`. */
function bodyOf(doc) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return null;
  if (Array.isArray(doc.records)) return doc;
  if (doc.result && Array.isArray(doc.result.records)) return doc.result;
  return null;
}
const recordsOf = (doc) => (Array.isArray(doc) ? doc : bodyOf(doc)?.records || null);
/** A FieldDefinition record: typed so by the API, or carrying the columns the query asks for. In JSON the object's
 *  name arrives NESTED (`EntityDefinition: { QualifiedApiName }`), where the CSV flattens it to one dotted column. */
const isFieldDefinitionRecord = (r) => !!r && typeof r === 'object' && !Array.isArray(r)
  && (r.attributes?.type === 'FieldDefinition'
    || (typeof r.QualifiedApiName === 'string' && 'DataType' in r
      && (typeof r.EntityDefinition?.QualifiedApiName === 'string' || typeof r['EntityDefinition.QualifiedApiName'] === 'string')));

/**
 * Is this text a FieldDefinition query result? Strict, because it runs in the Load dialog's detection chain ahead of
 * the generic Diagramforce describer: EVERY record must be a FieldDefinition, and anything carrying `graph` /
 * `diagramType` falls through. Accepts the sf CLI's `--json` output, a REST /query response (Workbench's REST
 * Explorer, no CLI) and a bare array of records.
 */
export function looksLikeFieldDefinitionJson(text) {
  const t = String(text || '').trim();
  if (t[0] !== '{' && t[0] !== '[') return false;
  let doc;
  try { doc = JSON.parse(t); } catch { return false; }
  if (!doc || typeof doc !== 'object' || doc.graph || doc.diagramType) return false;
  const recs = recordsOf(doc);
  return !!recs && recs.length > 0 && recs.every(isFieldDefinitionRecord);
}

/**
 * FieldDefinition rows, flattened to the CSV's column names so one reader serves both (`{ rows, partial }`). `partial`
 * is `{ received, total }` when the payload is one page of a longer result (a REST response with `done: false`; the sf
 * CLI fetches every page). Throws a message fit for a toast.
 */
export function fieldRowsFromQuery(doc) {
  if (doc && typeof doc === 'object' && !Array.isArray(doc) && doc.status && doc.message) {
    throw new Error(`The sf CLI returned an error: ${doc.message}`);
  }
  const recs = recordsOf(doc);
  if (!recs || !recs.length || !recs.some(isFieldDefinitionRecord)) {
    throw new Error(`Not a FieldDefinition query result. Run: sf data query --json --query "${fieldDefinitionQuery(['Account', 'Contact'])}"`);
  }
  const rows = recs.filter(isFieldDefinitionRecord).map((r) => ({
    'EntityDefinition.QualifiedApiName': r.EntityDefinition?.QualifiedApiName ?? r['EntityDefinition.QualifiedApiName'],
    QualifiedApiName: r.QualifiedApiName, Label: r.Label, DataType: r.DataType, ReferenceTo: r.ReferenceTo,
    RelationshipName: r.RelationshipName, IsNillable: r.IsNillable,
  }));
  const body = bodyOf(doc);
  const partial = body && body.done === false
    ? { received: recs.length, total: Number.isFinite(body.totalSize) ? body.totalSize : null } : null;
  return { rows, partial };
}

/** The one GET that returns EVERY Data Cloud DMO with its fields, primary keys and relationships (1.28.0). Measured on
 *  the demo org 2026-11-29: 186 DMOs, 3,023 fields, 256 relationships, 780 KB, 3 s - and every relationship's both
 *  ends are inside the response, so a diagram of any pick draws its lines. `entityName=` narrows it to ONE DMO; a
 *  comma-separated list fails with "DMO with developerName 'a,b' not found". */
export const DMO_METADATA_PATH = '/services/data/v64.0/ssot/metadata?entityType=DataModelObject';

/** The entities of a `/ssot/metadata` response, or null. A Data Cloud metadata entity has a name and a field list; the
 *  response wraps them in `metadata`. */
const metadataEntities = (doc) => (doc && typeof doc === 'object' && !Array.isArray(doc) && Array.isArray(doc.metadata)
  && doc.metadata.length && doc.metadata.every((m) => m && typeof m.name === 'string' && Array.isArray(m.fields))
  ? doc.metadata : null);

/**
 * Is this text a Data Cloud `/ssot/metadata` response for DMOs? Strict, for the same reason as the FieldDefinition test
 * above: every entity must carry a name and fields, at least one must be a DMO (`__dlm`, or the relationship and key
 * lists only a DMO entity has), and anything carrying `graph` / `diagramType` falls through.
 */
export function looksLikeDmoMetadataJson(text) {
  const t = String(text || '').trim();
  if (t[0] !== '{') return false;
  let doc;
  try { doc = JSON.parse(t); } catch { return false; }
  if (!doc || doc.graph || doc.diagramType) return false;
  const ents = metadataEntities(doc);
  return !!ents && ents.some((m) => /__dlm$/i.test(m.name) || Array.isArray(m.relationships) || Array.isArray(m.primaryKeys));
}

// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// selectionApi - was org-to-selection.mjs (its header follows)
// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// org-to-selection.mjs — turn raw org metadata into a DRAFT selection for objects-to-diagramforce.mjs.
//
//   node scripts/org-to-selection.mjs fields.csv --title "Sales Core" > selection.json
//   node scripts/org-to-selection.mjs ind.json cpe.json --max-fields 25 > selection.json
//
// This closes the CLI loop. You query the org, this drafts the selection, you PRUNE it, then
// objects-to-diagramforce.mjs draws it. The pruning step is yours on purpose - see below.
//
// ── Where the input comes from ──────────────────────────────────────────────────────────────────────────────
//   core sObjects (CSV):
//     sf data query -o <org> -t -r csv -q "SELECT EntityDefinition.QualifiedApiName, QualifiedApiName, Label, \
//        DataType, ReferenceTo, RelationshipName, IsNillable FROM FieldDefinition \
//        WHERE EntityDefinition.QualifiedApiName IN ('Account','Contact')" > fields.csv
//   (Not EntityDefinitionId: for a custom object that is its 01I id, not its name. An older CSV with only that
//   column still reads, keyed by the id, and stderr says so.)
//   Data Cloud DMOs (JSON), ONE GET per DMO - the list endpoint is paged with no page token:
//     sf api request rest "/services/data/v67.0/ssot/data-model-objects/ssot__Individual__dlm" -o <org> > ind.json
//   ...plus that DMO's relationships, which the definition does not carry (limit=500: the endpoint's
//   nextPageUrl points back at the page it came from, so one big page is the only complete read):
//     sf api request rest "/services/data/v67.0/ssot/data-model-objects/ssot__Individual__dlm/relationships?limit=500" \
//        -o <org> > ind-rel.json
//
// Format is auto-detected: JSON holding a DMO definition (the single-object response, or the list's
// `dataModelObject` array) is Data Cloud, and several such files merge by name; anything else is the CSV.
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
function selectionApi({ DF_ACCENT_CYCLE, normaliseCategory }) {

  const die = (m) => { throw new Error(m); };   // the CLI turns the throw into an exit

  /** Minimal RFC4180-ish CSV reader - the Salesforce CLI quotes any field containing a comma or a quote, and
   *  `ReferenceTo` always does, so a naive split on ',' corrupts every row that has a relationship. */
  function parseCsv(text) {
    const rows = [];
    let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
        else cell += c;
      } else if (c === '"') q = true;
      else if (c === ',') { row.push(cell); cell = ''; }
      else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
      else if (c !== '\r') cell += c;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    const head = rows.shift() || [];
    return rows.filter((r) => r.length && r.some(Boolean))
      .map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), r[i] ?? ''])));
  }

  // One accent per object, cycled by index. INJECTED, not restated: each host passes js/persistence/diagram-palette.js
  // in (objectsConverter below), so this shared file needs no import and keeps no copy of a colour.
  // The previous eight were chosen for variety alone and five of them failed the both-themes contrast rule -
  // #321D71 at 1.28:1 on the dark canvas being the one the owner caught in a screenshot. It matters twice over,
  // because objects-to-diagramforce.mjs paints each RELATIONSHIP in its child card's headerColor: an unreadable
  // header is an unreadable connector, and a connector is 2px of it.
  const PALETTE = DF_ACCENT_CYCLE.slice(0, 8);

  // ── Annotations: what the org SAYS about an object, as opposed to what it can be derived to be ──────────────
  // Both readers below take the RAW org response, unedited. That is the point: the moment an agent has to reshape
  // a payload by hand it can quietly get a value wrong, and neither of these is checkable from the diagram. They
  // are also strictly separate flags because they are strictly separate calls - one SOQL over EntityDefinition
  // for the sharing models, one REST call for the counts - and an author often wants only one of them.
  //
  // Provenance keys (`__source`, `__note`) are skipped rather than rejected, so a saved payload can carry a note
  // about when and from which org it was pulled. Nothing else is invented: an object with no entry gets no badge
  // and is NAMED on stderr, because "the OWD query missed this object" and "this object has no OWD" look identical
  // on the canvas otherwise.

  /**
   * `--owd <file>` -> Map<objectNameLower, { internal, external }>.
   *
   * Accepts the raw `sf data query --json` envelope, a bare `{ records: [...] }`, or a plain
   * `{ "Account": { "internal": "ReadWrite", "external": "Read" } }` map - the last being the same shape the
   * merged selection carries, so a hand-written annotation file and a hand-written selection read alike.
   */
  function parseSharingModels(raw) {
    const out = new Map();
    const add = (name, internal, external) => {
      if (!name || !internal) return;
      out.set(String(name).toLowerCase(),
        { internal: String(internal), ...(external ? { external: String(external) } : {}) });
    };
    const rows = raw?.result?.records || raw?.records || (Array.isArray(raw) ? raw : null);
    if (rows) {
      for (const r of rows) add(r.QualifiedApiName || r.name, r.InternalSharingModel, r.ExternalSharingModel);
      return out;
    }
    for (const [name, v] of Object.entries(raw || {})) {
      if (name.startsWith('__')) continue;
      if (typeof v === 'string') add(name, v);
      else add(name, v?.internal ?? v?.InternalSharingModel, v?.external ?? v?.ExternalSharingModel);
    }
    return out;
  }

  /**
   * `--volume <file>` -> Map<objectNameLower, recordCount>.
   *
   * The documented source is `/limits/recordCount?sObjects=A,B,C`, which returns every object in ONE call -
   * versus one `SELECT COUNT()` per object. They do not measure quite the same thing: recordCount reads the org's
   * storage stats and counts every row, `SELECT COUNT()` respects sharing and any filter you write, so on `User`
   * they differ by the inactive and integration users (185 vs 113 in the org this was built against). A plain
   * `{ "Account": 92 }` map is therefore accepted too - that is the escape hatch for an author who wants the
   * queried number rather than the stored one.
   */
  function parseRecordCounts(raw) {
    const out = new Map();
    const add = (name, n) => {
      const v = Number(n);
      if (name && Number.isFinite(v)) out.set(String(name).toLowerCase(), v);
    };
    if (Array.isArray(raw?.sObjects)) { for (const s of raw.sObjects) add(s.name, s.count); return out; }
    for (const [name, v] of Object.entries(raw || {})) {
      if (name.startsWith('__')) continue;
      add(name, v && typeof v === 'object' ? (v.records ?? v.count) : v);
    }
    return out;
  }

  /** `{"referenceTo":["Account"]}` -> 'Account'. Tolerates the null form and any non-JSON surprise. */
  function refTarget(raw) {
    if (!raw) return null;
    try {
      const v = typeof raw === 'string' ? JSON.parse(raw) : raw;   // CSV: a JSON string; --json / REST: the object
      const list = Array.isArray(v) ? v : v?.referenceTo;
      return Array.isArray(list) && list.length ? list[0] : null;
    } catch { return null; }
  }

  /** FieldDefinition rows -> objects. The object's NAME comes from `EntityDefinition.QualifiedApiName`:
   *  `EntityDefinitionId` is the durable id, which is the API name only for a standard object. For a custom object it
   *  is the CustomObject id (`01I...`), while ReferenceTo names targets by API name, so keyed by it a custom object's
   *  relationships, `--only`, `--fields` and badges all missed. The id is the fallback for an older saved query. */
  function fromFieldDefinition(rows) {
    const byObj = new Map();
    for (const r of rows) {
      const obj = r['EntityDefinition.QualifiedApiName'] || r.EntityDefinitionId || r.EntityDefinition || r.SobjectType;
      const api = r.QualifiedApiName;
      if (!obj || !api) continue;
      if (!byObj.has(obj)) byObj.set(obj, []);
      const dt = r.DataType || '';
      const target = refTarget(r.ReferenceTo);
      // `Id` reports DataType `Lookup()` - empty parens - so the NAME is what identifies a primary key here.
      const keyType = api === 'Id' ? 'pk' : (target && /^(Lookup|Master-Detail)/i.test(dt) ? 'fk' : null);
      byObj.get(obj).push({
        label: r.Label || api, apiName: api, type: api === 'Id' ? 'ID' : dt, keyType,
        ...(String(r.IsNillable).toLowerCase() === 'false' ? { required: true } : {}),
        ...(target ? { _refs: [{ obj: target, field: 'Id' }] } : {}),
      });
    }
    return [...byObj].map(([name, fields]) => ({ name, label: name, fields }));
  }

  /** Data Cloud DMO definitions -> objects. Takes the LIST response (`{ dataModelObject: [...] }`), the SINGLE-object
   *  response of `/ssot/data-model-objects/<name>` (the object itself), or an array of either. The list is paged
   *  (200 of demo org's 1162, no page token), so one GET per wanted DMO is the reliable route. */
  function dmoList(json) {
    if (Array.isArray(json)) return json.flatMap(dmoList);
    if (!json || typeof json !== 'object') return [];
    if (Array.isArray(json.dataModelObject)) return json.dataModelObject;
    if (isSemanticModel(json)) return semanticObjects(json);
    // `/ssot/metadata?entityType=DataModelObject` (1.28.0): `displayName` for the label, `primaryKeys` for the key, and
    // the field's `businessType` (TEXT, NUMBER, PERCENT, DATE_TIME...) is the type a reader knows; `type` is storage.
    const ents = metadataEntities(json);
    if (ents) {
      return ents.map((m) => ({
        name: m.name, label: m.displayName || m.name, category: m.category,
        primaryKeys: (m.primaryKeys || []).map((k) => k?.name).filter(Boolean),
        _complete: true,   // its relationships are in the same response, so no field-name guess is needed
        fields: m.fields.filter((f) => f?.name).map((f) => ({ name: f.name, label: f.displayName || f.name,
          type: String(f.businessType || f.type || '').replace(/_/g, '') })),
      }));
    }
    return json.name && Array.isArray(json.fields) ? [json] : [];
  }

  /** The relationships of `/ssot/data-model-objects/<name>/relationships` - one page, or an array of pages. A DMO
   *  DEFINITION carries no relationship at all, so before 1.25.3 every Data Cloud ERD came out with none and the
   *  skill told the agent to draw them by hand. The org has them: 47 for Contact Point Email on the demo org,
   *  145 for Individual, each naming its source and target object AND field. */
  function dmoRelationships(json) {
    if (Array.isArray(json)) return json.flatMap(dmoRelationships);
    if (isSemanticModel(json)) return semanticRelationships(json);
    // `/ssot/metadata` lists each relationship under BOTH of its DMOs (512 rows for 256 on the demo org), from the
    // many side to the one side's key, so keep one of each. NTOONE is the API's word for many-to-one.
    const ents = metadataEntities(json);
    if (ents) {
      const seen = new Map();
      for (const r of ents.flatMap((m) => m.relationships || [])) {
        if (!r?.fromEntity || !r?.toEntity || !r?.fromEntityAttribute || !r?.toEntityAttribute) continue;
        const key = [r.fromEntity, r.fromEntityAttribute, r.toEntity, r.toEntityAttribute].join('\u0000').toLowerCase();
        if (seen.has(key)) continue;
        seen.set(key, { sourceObject: { name: r.fromEntity }, sourceField: { name: r.fromEntityAttribute },
          targetObject: { name: r.toEntity }, targetField: { name: r.toEntityAttribute },
          cardinality: /^N(TO)?ONE$|^MANYTOONE$/i.test(String(r.cardinality || '').replace(/[_\s-]/g, '')) ? 'ManyToOne' : 'OneToOne' });
      }
      return [...seen.values()];
    }
    if (!json || typeof json !== 'object' || !Array.isArray(json.relationships)) return [];
    return json.relationships.filter((r) => r?.sourceObject?.name && r?.targetObject?.name
      && r?.sourceField?.name && r?.targetField?.name);
  }

  // ── Data 360 semantic model (1.30.0; owner, 2026-12-06: "build for 1.30" after the prototype) ──────────────────
  // `GET /ssot/semantic/models/<apiName>`: the objects an analytics model joins (each a DMO, its fields the model's
  // dimensions and measures) and the joins it defines, which are not the DMO relationships: on the demo org's C360
  // model 31 of 71 repeat one, 19 are joins the DMO model does not have (many-to-many into Account Contact, Lead
  // one-to-one to the contact points) and 21 go through logical views. Read here as DMO-shaped entities, so the DMO
  // picker, its field budgets and the ERD drawer serve it unchanged.
  const isSemanticModel = (json) => !!json && typeof json === 'object' && Array.isArray(json.semanticDataObjects)
    && Array.isArray(json.semanticRelationships);
  const semanticJoins = (m) => (m.semanticRelationships || []).filter((r) => r && r.isEnabled !== false
    && r.leftSemanticDefinitionApiName && r.rightSemanticDefinitionApiName && Array.isArray(r.criteria));
  const SEMANTIC_CARDINALITY = Object.assign(Object.create(null), { ManyToOne: 'ManyToOne', OneToMany: 'OneToMany',
    ManyToMany: 'ManyToMany', OneToOne: 'OneToOne' });
  function semanticRelationships(m) {
    const out = [];
    for (const r of semanticJoins(m)) {
      for (const c of r.criteria) {
        if (!c?.leftSemanticFieldApiName || !c?.rightSemanticFieldApiName) continue;
        // One-to-many reads the other way round: the many side is the source, as in every relationship drawn here.
        const flip = r.cardinality === 'OneToMany';
        const [a, af, b, bf] = flip
          ? [r.rightSemanticDefinitionApiName, c.rightSemanticFieldApiName, r.leftSemanticDefinitionApiName, c.leftSemanticFieldApiName]
          : [r.leftSemanticDefinitionApiName, c.leftSemanticFieldApiName, r.rightSemanticDefinitionApiName, c.rightSemanticFieldApiName];
        out.push({ sourceObject: { name: a }, sourceField: { name: af }, targetObject: { name: b }, targetField: { name: bf },
          cardinality: flip ? 'ManyToOne' : SEMANTIC_CARDINALITY[r.cardinality] || 'ManyToOne' });
      }
    }
    return out;
  }
  function semanticObjects(m) {
    // The API marks no key (`isPrimaryKey` is false throughout), so the joins say it: the one side of a many-to-one,
    // both sides of a one-to-one.
    const keys = new Map(), named = new Map();
    const put = (map, o, f) => { if (!map.has(o)) map.set(o, new Set()); map.get(o).add(f); };
    for (const r of semanticRelationships(m)) {
      put(named, r.sourceObject.name, r.sourceField.name); put(named, r.targetObject.name, r.targetField.name);
      if (r.cardinality === 'ManyToOne' || r.cardinality === 'OneToOne') put(keys, r.targetObject.name, r.targetField.name);
      if (r.cardinality === 'OneToOne') put(keys, r.sourceObject.name, r.sourceField.name);
    }
    // A calculated field a join uses (a date key into a Date Dimension view: `Lead_Created_Date_Value_clc`) is a field
    // of the object it joins; the model lists it apart, with its formula.
    const calcs = new Map([...(m.semanticCalculatedDimensions || []), ...(m.semanticCalculatedMeasurements || [])]
      .filter((c) => c?.apiName).map((c) => [c.apiName, c]));
    const fieldsOf = (o) => {
      const own = new Set();
      const fields = [];
      const add = (f) => { if (f.name && !own.has(f.name)) { own.add(f.name); fields.push(f); } };
      for (const d of o.semanticDimensions || []) add({ name: d.apiName, label: d.label || d.apiName, type: d.dataType || '' });
      for (const x of o.semanticMeasurements || []) add({ name: x.apiName, label: x.label || x.apiName, type: x.aggregationType ? `Measure (${x.aggregationType})` : 'Measure' });
      for (const f of named.get(o.apiName) || []) {
        if (!own.has(f) && calcs.has(f)) add({ name: f, label: calcs.get(f).label || f, type: `Calculated ${calcs.get(f).dataType || ''}`.trim() });
      }
      return fields;
    };
    const objects = (m.semanticDataObjects || []).filter((o) => o?.apiName).map((o) => ({
      name: o.apiName, label: o.label || o.apiName, group: 'Objects', primaryKeys: [...(keys.get(o.apiName) || [])], _complete: true,
      fields: fieldsOf(o),
    }));
    // A logical view (a custom SQL view, a hard join of objects) is a join's end in 21 of C360's 71; the model GET lists
    // no fields for it, so its card holds the fields its joins name.
    const have = new Set(objects.map((o) => o.name));
    for (const v of m.semanticLogicalViews || []) {
      if (!v?.apiName || have.has(v.apiName)) continue;
      objects.push({ name: v.apiName, label: `${v.label || v.apiName} (view)`, group: 'Logical views',
        primaryKeys: [...(keys.get(v.apiName) || [])], _complete: true,
        fields: [...(named.get(v.apiName) || [])].map((f) => ({ name: f, label: f, type: '' })) });
    }
    return objects;
  }

  function fromDataCloud(json) {
    // Each MANY-TO-ONE relationship is a foreign key on its SOURCE field. A field can carry several: `ssot__PartyId__c`
    // points at Individual AND Account. The same pair arrives more than once under different relationship names
    // (`..._N_1` and `..._N_1_1645552383231`), so refs are keyed by target. Every relationship carries its cardinality:
    // since 1.30.0 the drawer has one-to-one ends (a bar at both) and many-to-many ends (a crow's foot at both). Until
    // then a DMO ONE-TO-ONE (11 of 464 on the demo org, all into UnifiedLink / IdentityLink DMOs) was counted and left
    // out, as a 1:1 drawn as N:1 states a cardinality the org does not have; now it draws as what it is.
    const refs = new Map();
    const semantic = isSemanticModel(json);
    const joinEnds = new Set();   // a many-to-many's far field: a join field, kept with the keys ("Keys only")
    for (const r of dmoRelationships(json)) {
      if (semantic && r.cardinality === 'ManyToMany') joinEnds.add(`${r.targetObject.name}.${r.targetField.name}`.toLowerCase());
      const key = `${r.sourceObject.name}.${r.sourceField.name}`.toLowerCase();
      if (!refs.has(key)) refs.set(key, new Map());
      refs.get(key).set(`${r.targetObject.name}.${r.targetField.name}`.toLowerCase(),
        { obj: r.targetObject.name, field: r.targetField.name, ...(r.cardinality && r.cardinality !== 'ManyToOne' ? { card: r.cardinality } : {}) });
    }
    const objects = dmoList(json).map((o) => ({
      name: o.name, label: o.label || o.name,
      // The card's vocabulary is Profile / Engagement / Other (spec §2). A DMO can say more (RELATED,
      // SEGMENT_MEMBERSHIP), so take mapping-convert's rule: anything else is Other. UNASSIGNED stays unset.
      category: o.category && o.category !== 'UNASSIGNED' ? normaliseCategory(o.category) || undefined : undefined,
      fields: (o.fields || []).map((f) => {
        const out = refs.get(`${o.name}.${f.name}`.toLowerCase());
        // The `/ssot/metadata` response names each DMO's key (`SourceRecordId__c` on a unified link, a custom DMO's own
        // id, three columns on 31 demo org DMOs) and carries every relationship, so there it is the whole truth.
        const pks = o.primaryKeys?.length ? new Set(o.primaryKeys.map((k) => String(k).toLowerCase())) : null;
        return {
          label: f.label || f.name, apiName: f.name, type: f.type,
          // `ssot__Id__c` is the key and `...Id__c` names a foreign key by convention - except `KQ_...Id__c`, the
          // Text KEY QUALIFIER beside an id (`KQ_PartyId__c` qualifies `ssot__PartyId__c`). Counted as keys they took
          // the fk budget alphabetically, ahead of the `ssot__PartyId__c` that carries the relationship.
          keyType: (pks ? pks.has(String(f.name).toLowerCase()) : /^ssot__Id__c$/i.test(f.name)) ? 'pk'
            : out || joinEnds.has(`${o.name}.${f.name}`.toLowerCase()) || (!o._complete && /Id__c$/i.test(f.name) && !/^KQ_/i.test(f.name)) ? 'fk' : null,
          ...(out ? { _refs: [...out.values()] } : {}),
          ...(joinEnds.has(`${o.name}.${f.name}`.toLowerCase()) ? { _joinEnd: true } : {}),
        };
      }),
    }));
    return objects;
  }

  function buildSelection(input, opts = {}) {
    // A CSV string, FieldDefinition rows from fieldRowsFromQuery (the sf CLI's --json or a REST /query response, 1.28.0),
    // or Data Cloud DMO definitions (one DMO's GET, the list, or the `/ssot/metadata` response with every DMO).
    let objects = typeof input === 'string' ? fromFieldDefinition(parseCsv(input))
      : Array.isArray(input?.fieldRows) ? fromFieldDefinition(input.fieldRows)
        : fromDataCloud(input);

    if (opts.only?.length) {
      const want = new Set(opts.only.map((s) => s.toLowerCase()));
      objects = objects.filter((o) => want.has(o.name.toLowerCase()));
    }
    if (!objects.length) die('No objects matched. Check --only against the names in the input.');

    const inSel = new Set(objects.map((o) => o.name.toLowerCase()));
    const relationships = [];
    let droppedRels = 0;
    for (const o of objects) {
      for (const f of o.fields) {
        for (const ref of f._refs || []) {
          // Only draw a relationship whose TARGET is on the canvas. Anything else is a dangling stub.
          if (inSel.has(String(ref.obj).toLowerCase())) {
            relationships.push({ from: `${o.name}.${f.apiName}`, to: `${ref.obj}.${ref.field}`, ...(ref.card ? { cardinality: ref.card } : {}) });
          } else droppedRels++;
        }
      }
    }
    const drawsHere = (f) => (f._refs || []).some((ref) => inSel.has(String(ref.obj).toLowerCase()));

    // WHICH plain fields survive was arbitrary - source order, which for FieldDefinition means the system audit
    // columns come first. A four-object Sales Core draft led every card with `Deleted (IsDeleted)` and
    // `Compare Name (CompareName)`, which is not what anyone opens a data model to learn.
    //
    // Ranking by "required" then fixed that badly in a different way: on a STANDARD object nearly every system
    // boolean is non-nillable, so `required` promoted them wholesale. Measured on Account/Case/Contact/Opportunity
    // at 25 fields, the non-key rows after `Name` were MayEdit, IsLocked, IsExcludedFromRealign, IsActive,
    // IsPartner, IsCustomerPortal... - reported as "really, really random in terms of usefulness, with Checkboxes
    // taking most of the fields".
    //
    // So the top of the plain band is now a CURATED list per standard object: the fields on its standard page
    // layout, the ones an architect opens a data model expecting to see. Below that, ordering is ALPHABETICAL
    // rather than source order - source order for FieldDefinition is effectively arbitrary, and "bad but
    // predictable" beats "random".
    const SYSTEM_FIELD = /^(IsDeleted|SystemModstamp|LastModifiedDate|LastModifiedById|CreatedDate|CreatedById|LastViewedDate|LastReferencedDate|LastActivityDate|MasterRecordId|OwnerId|CleanStatus|JigsawCompanyId|Jigsaw|PhotoUrl|ConnectionReceivedId|ConnectionSentId|CompareName|IsPersonAccount|RecordTypeId)$/i;
    // Access/derived flags every standard object carries. They are non-nillable, so without this they outrank real
    // business fields; and none of them is a fact about the DATA MODEL - they are per-user, per-request state.
    const SYSTEM_FLAG = /^(MayEdit|IsLocked|UserRecordAccessId|IsExcludedFromRealign|IsExcludedFromTerritory2Filter|LastCURequestDate|LastCUUpdateDate|IsPriorityRecord|HasPrivacyHold|IsEmailBounced|IsSelfServiceClosed|IsClosedOnCreate|HasCommentsUnreadByOwner|HasSelfServiceComments|IsVisibleInSelfService)$/i;

    // The standard page layout, roughly, for the objects a Salesforce data model is usually ABOUT. Order inside
    // each list is the priority order. Not exhaustive on purpose - it only has to beat "alphabetical" for the
    // objects people actually draw, and anything unlisted simply falls through to the bands below.
    const KEY_FIELDS = Object.assign(Object.create(null), {
      account: ['Name', 'Type', 'Industry', 'AnnualRevenue', 'NumberOfEmployees', 'Rating', 'Phone', 'Website',
        'BillingCity', 'BillingCountry', 'ShippingCity', 'AccountSource', 'Description', 'ParentId', 'OwnerId'],
      contact: ['Name', 'FirstName', 'LastName', 'Email', 'Phone', 'MobilePhone', 'Title', 'Department',
        'AccountId', 'MailingCity', 'MailingCountry', 'LeadSource', 'Birthdate', 'Description', 'OwnerId'],
      opportunity: ['Name', 'AccountId', 'StageName', 'Amount', 'CloseDate', 'Probability', 'Type', 'LeadSource',
        'ForecastCategoryName', 'NextStep', 'CampaignId', 'Description', 'OwnerId'],
      case: ['CaseNumber', 'Subject', 'Status', 'Priority', 'Origin', 'Type', 'Reason', 'AccountId', 'ContactId',
        'Description', 'ClosedDate', 'IsEscalated', 'SuppliedEmail', 'OwnerId'],
      lead: ['Name', 'FirstName', 'LastName', 'Company', 'Title', 'Email', 'Phone', 'Status', 'LeadSource',
        'Industry', 'Rating', 'AnnualRevenue', 'NumberOfEmployees', 'IsConverted', 'OwnerId'],
      user: ['Name', 'Username', 'Email', 'Alias', 'IsActive', 'ProfileId', 'UserRoleId', 'Department', 'Title',
        'ManagerId'],
      campaign: ['Name', 'Type', 'Status', 'StartDate', 'EndDate', 'BudgetedCost', 'ActualCost', 'ExpectedRevenue',
        'NumberOfLeads', 'IsActive', 'OwnerId'],
      task: ['Subject', 'Status', 'Priority', 'ActivityDate', 'WhoId', 'WhatId', 'Description', 'OwnerId'],
      event: ['Subject', 'StartDateTime', 'EndDateTime', 'Location', 'WhoId', 'WhatId', 'Description', 'OwnerId'],
      product2: ['Name', 'ProductCode', 'Family', 'Description', 'IsActive'],
      asset: ['Name', 'AccountId', 'ContactId', 'Product2Id', 'SerialNumber', 'Status', 'InstallDate',
        'UsageEndDate'],
      order: ['OrderNumber', 'AccountId', 'Status', 'Type', 'EffectiveDate', 'EndDate', 'TotalAmount', 'OwnerId'],
      contract: ['ContractNumber', 'AccountId', 'Status', 'StartDate', 'ContractTerm', 'EndDate', 'OwnerId'],
      quote: ['Name', 'OpportunityId', 'Status', 'ExpirationDate', 'TotalPrice', 'GrandTotal'],
    });

    const rankFor = (objectName) => {
      const curated = KEY_FIELDS[String(objectName || '').toLowerCase()] || [];
      const priority = new Map(curated.map((n, i) => [n.toLowerCase(), i]));
      return (f) => {
        if (f.keyType === 'pk') return [0, 0];
        if (/^Name$/i.test(f.apiName)) return [1, 0];
        // A foreign key that points at an object ON THE CANVAS draws a relationship. One that points outside the
        // selection draws NOTHING - it is a field named `WhoId` with no arrow - yet it competes for the same
        // one-third fk budget. Measured on a 4-object Sales+Service selection: 84 lookups, of which only 19 point
        // into the selection. Ranking them together let the 65 useless ones crowd out the 19 that are the entire
        // point of an ERD, and the 25-field cap cost 10 of the 20 relationships. Splitting the rank keeps them.
        if (f.keyType === 'fk' && drawsHere(f)) return [2, 0];
        if (f.keyType) return [3, 0];                          // a key, but one that draws no line here
        if (SYSTEM_FIELD.test(f.apiName) || SYSTEM_FLAG.test(f.apiName)) return [8, 0];   // plumbing, last
        // A DMO's `KQ_` key qualifiers are plumbing too: Account carries seven, and as `__c` fields they ranked as
        // this org's own additions and took 7 of a 25-field card.
        if (/^KQ_/i.test(f.apiName)) return [8, 0];
        const p = priority.get(String(f.apiName).toLowerCase());
        if (p !== undefined) return [4, p];                    // on this object's standard layout, in ITS order
        if (/__c$/i.test(f.apiName)) return [5, 0];            // this org's own additions
        if (f.required) return [6, 0];
        return [7, 0];
      };
    };
    for (const o of objects) {
      // Per-object, because the curated priority list is per-object. Ties break ALPHABETICALLY rather than by
      // source order: FieldDefinition's order is effectively arbitrary, so source order made two runs of the same
      // selection disagree about which fields survived a cap. Bad but predictable beats random.
      const rank = rankFor(o.name);
      o.fields = o.fields
        .map((f) => ({ f, r: rank(f) }))
        .sort((a, b) => a.r[0] - b.r[0] || a.r[1] - b.r[1]
          || String(a.f.apiName).localeCompare(String(b.f.apiName), 'en', { numeric: true }))
        .map((x) => x.f);
    }

    // Pruning. Keys + required is the useful default shape for an ERD: it is what a relationship diagram is ABOUT,
    // and it turns a 150-field object into something a reader can take in.
    let prunedFields = 0;
    const missingFields = [];
    if (opts.keysOnly) {
      for (const o of objects) {
        const keep = o.fields.filter((f) => f.keyType || f.required);
        prunedFields += o.fields.length - keep.length;
        o.fields = keep;
      }
    }
    // The app's smallest choice (1.28.0): each object's key and the lookups that draw a line in THIS diagram - its
    // skeleton. `keysOnly` (keys + required) suits the CLI, where Claude prunes next, but in Salesforce every checkbox
    // and audit column is required: on the demo org's Account, Contact, Opportunity and Case it kept 185 of 584
    // fields, more than the 25-per-object cap's 100.
    if (opts.linkedKeysOnly) {
      for (const o of objects) {
        const keep = o.fields.filter((f) => f.keyType === 'pk' || drawsHere(f) || f._joinEnd);
        prunedFields += o.fields.length - keep.length;
        o.fields = keep;
      }
    }
    // An EXPLICIT field list wins over the cap, for the objects it names. This is the "I know which fields I care
    // about" case - a mapping discussion, a specific integration contract - where any automatic ranking is a
    // guess at something the reader has already decided. The pk is kept regardless: relationships point AT it, so
    // dropping it would silently delete the arrows into that object.
    // Objects the list does not mention are untouched, and still take the cap.
    let pinnedFields = 0;
    if (opts.fields?.size) {
      for (const o of objects) {
        const want = opts.fields.get(o.name.toLowerCase());
        if (!want) continue;
        const keep = o.fields.filter((f) => f.keyType === 'pk' || want.has(String(f.apiName).toLowerCase()));
        // Name what was ASKED FOR and does not exist, rather than quietly drawing a smaller card: a typo in a
        // field name is otherwise indistinguishable from the field having been removed from the org.
        const got = new Set(keep.map((f) => String(f.apiName).toLowerCase()));
        for (const w of want) if (!got.has(w)) missingFields.push(`${o.name}.${w}`);
        pinnedFields += o.fields.length - keep.length;
        o.fields = keep;
        o._pinned = true;
      }
    }
    if (opts.maxFields) {
      for (const o of objects) {
        if (o._pinned) continue;   // an explicit list is not a suggestion
        if (o.fields.length <= opts.maxFields) continue;
        // KEYS FIRST STARVES THE CARD. The obvious ordering - every key, then whatever fits - produces a card
        // that is nothing but Lookups, because a standard Salesforce object has dozens of them (Account carries
        // ~15) and they consume the whole budget before a single business field is reached. Measured against
        // the official MCN Consent Data Model, that is backwards: 105 of its 169 fields carry NO key at all,
        // 43 are fk and 21 are pk. A reader identifies a record by its NAME, not by its MasterRecordId.
        //
        // So: the pk always survives (it is what relationships point at), foreign keys take at most a THIRD of
        // what is left, and plain fields fill the rest. Either side backfills when the other runs short, so a
        // pure-lookup junction object still fills its card.
        const pk = o.fields.filter((f) => f.keyType === 'pk');
        const fk = o.fields.filter((f) => f.keyType && f.keyType !== 'pk');
        const plain = o.fields.filter((f) => !f.keyType);
        const budget = Math.max(0, opts.maxFields - pk.length);
        const fkTake = Math.min(fk.length, Math.max(1, Math.floor(budget / 3)));
        const plainTake = Math.min(plain.length, budget - fkTake);
        // Backfill: whichever side had less than its share hands the slack to the other.
        const slack = budget - fkTake - plainTake;
        const keep = [...pk, ...fk.slice(0, fkTake + Math.min(slack, fk.length - fkTake)),
          ...plain.slice(0, plainTake)];
        prunedFields += o.fields.length - keep.length;
        // Re-order to the source order so the card does not read as three shuffled blocks.
        const kept = new Set(keep);
        o.fields = o.fields.filter((f) => kept.has(f));
      }
    }

    // Merge the annotations onto the objects that SURVIVED pruning, so the counts on stderr describe the diagram
    // that will actually be drawn rather than the draft before `--only`.
    const unmatched = [];
    let annotatedSharing = 0, annotatedRecords = 0;
    for (const o of objects) {
      const key = String(o.name).toLowerCase();
      const sharing = opts.sharing?.get(key);
      const records = opts.records?.get(key);
      if (sharing) { o.sharing = sharing; annotatedSharing++; }
      else if (opts.sharing?.size) unmatched.push(`${o.name} (no sharing model)`);
      if (records !== undefined) { o.records = records; annotatedRecords++; }
      else if (opts.records?.size) unmatched.push(`${o.name} (no record count)`);
    }

    objects.forEach((o, i) => {
      o.headerColor = o.headerColor || PALETTE[i % PALETTE.length];
      o.fields.forEach((f) => { delete f._refs; delete f._joinEnd; });
      delete o._pinned;   // internal marker - never reaches the emitted selection
    });

    // A relationship whose field got pruned would be skipped by the drawer with a warning; drop it here instead
    // so the draft is internally consistent.
    const has = (ref) => {
      const i = ref.lastIndexOf('.');
      const o = objects.find((x) => x.name.toLowerCase() === ref.slice(0, i).toLowerCase());
      return !!o && o.fields.some((f) => f.apiName === ref.slice(i + 1));
    };
    const kept = relationships.filter((r) => has(r.from) && has(r.to));
    const lostToPruning = relationships.length - kept.length;

    return {
      selection: { title: opts.title || 'Imported Data Model', objects, relationships: kept },
      stats: {
        objects: objects.length,
        fields: objects.reduce((n, o) => n + o.fields.length, 0),
        relationships: kept.length,
        droppedRels, prunedFields, lostToPruning, pinnedFields, missingFields,
        annotatedSharing, annotatedRecords, unmatched,
        // Objects still keyed by a CustomObject id: the CSV lacked EntityDefinition.QualifiedApiName.
        opaqueObjects: objects.map((o) => o.name).filter((n) => /^01I[A-Za-z0-9]{12,15}$/.test(n)),
      },
    };
  }

  /**
   * The RECOMMENDED cap - a number for SKILL.md to quote, not a default this script applies.
   *
   * The script stays uncapped when nobody says otherwise, because it does not know what the diagram is for and a
   * silent cap would delete fields the reader never heard about. The soft default lives one layer up, in the
   * skill instructions, where the reader's own words are available to override it.
   *
   * 25 is a working compromise, not a discovered constant. The org this was built against returns 612 fields for
   * 4 core objects (Account alone has ~120 with ~27 lookups), and the hand-built MCN Consent Data Model - the
   * reference for what a good ERD looks like here - uses 3-14 fields per object. So the honest range is "a couple
   * of dozen": low enough that a card is readable at fit-to-screen, high enough that the pk, the Name, the
   * on-canvas lookups and a useful slice of business fields all survive the ranking. Below ~15 the lookups start
   * starving out the business fields; above ~40 the cards stop being scannable.
   */
  const RECOMMENDED_MAX_FIELDS = 25;

  /** `--max-fields` -> a cap. Absent (or `all`/`0`) = no cap: this script does not impose one, so a diagram is
   *  never quietly smaller than the org. `--fields` beats any cap for the objects it names. */
  function parseMaxFields(raw) {
    if (raw == null) return 0;
    if (/^(all|none|unlimited)$/i.test(String(raw).trim())) return 0;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  }

  /** `--fields Account.Name,Account.Industry,Contact.Email` -> Map<objectLower, Set<fieldLower>>.
   *  Unqualified entries are rejected loudly rather than guessed at: `Name` exists on most objects, so applying
   *  it to all of them would silently reshape cards the reader never mentioned. */
  function parseFieldList(raw) {
    if (!raw) return null;
    const map = new Map();
    const bad = [];
    for (const entry of String(raw).split(',').map((s) => s.trim()).filter(Boolean)) {
      const dot = entry.lastIndexOf('.');
      if (dot < 1 || dot === entry.length - 1) { bad.push(entry); continue; }
      const obj = entry.slice(0, dot).toLowerCase(), field = entry.slice(dot + 1).toLowerCase();
      if (!map.has(obj)) map.set(obj, new Set());
      map.get(obj).add(field);
    }
    // THROWS rather than exiting. `die` calls process.exit, which is right for a CLI and wrong for a function the
    // app and the tests import - it takes the whole process down with no stack and no way to assert on it. The CLI
    // catches this below and dies there, where exiting is the correct behaviour.
    if (bad.length) throw new Error(`--fields needs Object.Field, got: ${bad.join(', ')}`);
    return map;
  }
  return { parseCsv, parseSharingModels, parseRecordCounts, dmoList, dmoRelationships, buildSelection, RECOMMENDED_MAX_FIELDS,
    parseMaxFields, parseFieldList };
}

// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// drawingApi - was objects-to-diagramforce.mjs (its header follows)
// ════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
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
function drawingApi({ DF_COLORS, DF_SEVERITY_RAMP, DF_NEUTRAL_LINK, onAccentInk }) {

  // Verbatim from js/er-markers.js. A pure ER relationship carries NO `linkKind` - its absence is what marks it as
  // one (a `linkKind` of 'mapping' would make it a Data Cloud field mapping instead), and the app does not derive
  // these markers on load, so they are authored here.
  const ER_ONE = 'M -12 -8 L -12 8 M -12 0 L 0 0';
  const ER_MANY = 'M -12 -8 L 0 0 L -12 8 M 0 0 L -12 0';
  // A relationship takes the accent of the object it BELONGS TO - the MANY end, the child that carries the
  // foreign key - so a card and every arrow leaving it read as one thing. Colouring by the `to` end was measured
  // and rejected: 47 of 126 relationships in a 21-object model land on `User.Id`, so keying off the parent gives
  // one colour to exactly the bundle it is supposed to separate.
  // The palette blue remains the fallback for a selection that names no headerColor - the same default a card
  // takes. It is `DF_COLORS.blue` (#1D73C9, unchanged by the both-themes palette work: 4.63 light / 3.60 dark).
  // A selection MAY still name any headerColor it likes; org-to-selection.mjs only ever writes palette values,
  // but a hand-edited selection is not policed here - the rule lives in DIAGRAM_JSON_SPEC.md for that author.
  const LINK_COLOR = DF_COLORS.blue;

  // Card geometry. Height is the app's own DataObject sizing rule (32 + 22 per field + 18, js/shapes/data-object.js),
  // which it re-measures on load: the old 44 + 22n + 12 shrank every card 6 px on open, so a zone sized around the
  // authored cards re-fitted on the first nudge (the same fix mapping-convert.js took).
  // 480 wide, measured off the official data model rather than chosen: an ERD card carries `Label (ApiName)`
  // plus a type column, and at 260 (the DATA MAPPING width) every row truncates mid-name.
  const CARD_W = 480, HEADER_H = 32, ROW_H = 22, TOGGLE_H = 18;
  // COL_GAP: 128 px between columns, the app's DATAMODEL_COLUMN_GAP (1.25.8). A link turns 32 px out of a field row,
  // so in a gap under 128 the turns of two neighbouring columns crowd onto the same lines.
  const COL_GAP = 128, ROW_GAP = 80;
  const LEFT_MARGIN = 40;

  const die = (msg) => { throw new Error(msg); };   // the CLI turns the throw into an exit

  // ── OWD + record-volume badges ───────────────────────────────────────────────────────────────────────────────
  // Drawn ONLY when the selection carries `sharing` / `records` (org-to-selection.mjs `--owd` / `--volume`), so an
  // ERD that says nothing about access is byte-identical to what this script drew before badges existed.
  //
  // WHY A SEPARATE CELL AND NOT THE CARD. Every place on sf.DataObject that could hold this is already spoken for:
  // `objectName` and `attrs.headerLabel.text` are the object's IDENTITY - the properties panel, the table view and
  // the CSV export all key off them, so appending "(Private)" corrupts a round-trip that has to stay lossless; a
  // `fields[]` row would export as a field the org does not have; and `category` has a platform-enforced Data Cloud
  // vocabulary (Profile / Engagement / Other) that DMO diagrams depend on. A df.Pill is a first-class shape in
  // every stencil, so the badge is also something the reader can move, delete or recolour without touching schema.
  //
  // THE RAMP is DF_SEVERITY_RAMP, in order of EXPOSURE: Private is the org sharing nothing by default, FullAccess
  // is every user already holding the record with rights to approve it. It is the palette's ramp and not a local
  // one for the reason the palette argues - a second set of colours is a second set to keep in contrast - and
  // every rung therefore clears 3:1 on both canvases, which matters here because a badge floats on bare canvas
  // above its card rather than on the card's own fill.
  const OWD_COLOR = Object.assign(Object.create(null), {
    Private: DF_SEVERITY_RAMP[0],
    Read: DF_SEVERITY_RAMP[1],
    // ReadSelect is "Public Read Only" wearing the API's name for it on a handful of objects. Same rung.
    ReadSelect: DF_SEVERITY_RAMP[1],
    ReadWrite: DF_SEVERITY_RAMP[2],
    ReadWriteTransfer: DF_SEVERITY_RAMP[3],
    FullAccess: DF_SEVERITY_RAMP[4],
  });
  // ControlledByCampaign / ControlledByParent / ControlledByLeadOrContact... are NOT a rung on that ramp: access is
  // INHERITED from a parent record rather than granted at org level, so the object has no exposure of its own to
  // rank. Off-ramp indigo says "different kind of answer" instead of implying a severity it does not have.
  const INHERIT_COLOR = DF_COLORS.indigo;
  // The count is data, not a judgement, so it gets the palette's deliberately-plain neutral - chroma 4. A coloured
  // volume badge would read as a second severity scale and there is no such thing as a dangerous row count.
  const VOLUME_COLOR = DF_NEUTRAL_LINK;
  /** An unrecognised model (`None`, or a value newer than this map) still gets drawn, in the neutral, and warned
   *  about. Dropping it would be indistinguishable on the canvas from the object having no OWD at all. */
  const owdColor = (v) => (/^ControlledBy/i.test(String(v)) ? INHERIT_COLOR : (OWD_COLOR[v] || VOLUME_COLOR));

  // Mirrors df.Pill._fitWidth (js/shapes/core.js) EXACTLY: max(h, round(len * fontSize * 0.62) + round(h * 0.55)).
  // The shape counts a CJK character as a full em (textUnits); every pill and legend text here is ASCII, where that
  // count is the length.
  // The shape re-fits at CONSTRUCTION, so a width authored to any other formula is silently overwritten on load -
  // and because the strip is right-aligned to the card edge, one wrong width shifts every pill beside it. Same
  // discipline the card height above already applies, and the reason both are stated rather than guessed.
  const PILL_H = 22, PILL_FS = 12, PILL_GAP = 8, PILL_LIFT = 6;
  const SELF_LOOP_CLEAR = 34;   // a top self-loop rises ~32px above its card (measured on the render CLI's output)
  const pillWidth = (txt) =>
    Math.max(PILL_H, Math.round(String(txt).length * PILL_FS * 0.62) + Math.round(PILL_H * 0.55));

  /** Mirrors df.Legend._fitWidth: a fixed 28px swatch lead, ~0.6em per char, 10px trailing, min 48. */
  const LEGEND_H = 26, LEGEND_FS = 13, LEGEND_STEP = 28;
  const legendWidth = (txt) => Math.max(48, 28 + Math.round(String(txt).length * LEGEND_FS * 0.6) + 10);

  const pill = (id, x, y, text, fill) => ({
    id, type: 'df.Pill',
    position: { x, y },
    size: { width: pillWidth(text), height: PILL_H },
    // The app's Pill tier, above every connector (DIAGRAM_JSON_SPEC.md Z-Order): a badge a connector can be drawn
    // through is not a badge. The loader lifts any Pill below it, so this only saves that step.
    z: 9000,
    pillText: text,
    attrs: {
      body: { fill, stroke: 'none' },
      // The ink follows the fill rather than the other way round - see onAccentInk in diagram-palette.js. The
      // obvious white-on-colour badge fails the 4.5:1 text floor on this palette (4.04-4.42), because the
      // both-themes rule parks these fills mid-band where black is the readable one.
      label: { text, fontSize: PILL_FS, fill: onAccentInk(fill), fontWeight: '700' },
    },
  });

  const legendKey = (id, x, y, swatch, text) => ({
    id, type: 'df.Legend',
    position: { x, y },
    size: { width: legendWidth(text), height: LEGEND_H },
    z: 2400,
    attrs: { swatch: { fill: swatch }, label: { text, fontSize: LEGEND_FS } },
  });

  // A ramp is not self-evident, so it gets a Key (DIAGRAM_JSON_SPEC.md, "Add a Key when colour carries meaning").
  // Rows are emitted only for the tiers the diagram actually USES - a key explaining five levels of sharing to a
  // diagram that has two is noise. Wording is the effect on the reader's org, not the API constant restated.
  const OWD_KEY = [
    ['Private', 'Private - record owner and the role hierarchy above them'],
    ['Read', 'Read - every user sees it, only the owner edits'],
    ['ReadSelect', 'ReadSelect - every user sees it, only the owner edits'],
    ['ReadWrite', 'ReadWrite - every user sees and edits it'],
    ['ReadWriteTransfer', 'ReadWriteTransfer - every user sees, edits and reassigns'],
    ['FullAccess', 'FullAccess - every user sees, edits, reassigns and approves'],
  ];
  const INHERIT_KEY = 'ControlledBy... - access inherited from the parent record';

  /** A stable, collision-free field id. Field ports are `field-<fid>`, so this has to be deterministic: a
   *  regenerated diagram must keep the same ports or every link silently detaches. */
  function makeFid(objectName, apiName, used) {
    const slug = (s) => String(s).replace(/__c$|__dlm$|__dll$/i, '').replace(/[^A-Za-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '').toLowerCase();
    const base = `${slug(objectName).slice(0, 14)}_${slug(apiName).slice(0, 18)}`;
    let fid = base, n = 2;
    while (used.has(fid)) fid = `${base}_${n++}`;
    used.add(fid);
    return fid;
  }

  /** Salesforce type -> the app's SF_FIELD_TYPES allowlist. An unmapped type would be shown verbatim by the field
   *  editor, which is honest but jarring, so the common ones are normalised and the rest fall back to Text. */
  const TYPE_MAP = Object.assign(Object.create(null), {
    string: 'Text', text: 'Text', textarea: 'Text Area', longtextarea: 'Long Text Area', richtextarea: 'Rich Text Area',
    id: 'ID', reference: 'Lookup', lookup: 'Lookup', masterdetail: 'Master-Detail',
    boolean: 'Boolean', checkbox: 'Checkbox', currency: 'Currency', date: 'Date', datetime: 'DateTime',
    email: 'Email', phone: 'Phone', url: 'URL', percent: 'Percent', double: 'Number', int: 'Number',
    integer: 'Number', number: 'Number', picklist: 'Picklist', multipicklist: 'Multi-Picklist',
    multiselectpicklist: 'Multi-Picklist', autonumber: 'Auto Number', formula: 'Formula',
    // Lookups FieldDefinition names by their own words: a hierarchy (Account.ParentId), a record type, an external or
    // indirect lookup all point at another record.
    hierarchy: 'Lookup', recordtype: 'Lookup', externallookup: 'Lookup', indirectlookup: 'Lookup',
  });
  const normType = (t) => {
    if (!t) return 'Text';
    const raw = String(t).trim();
    // `Lookup(Account)` / `Master-Detail(Account)` arrive straight from FieldDefinition.DataType.
    const m = raw.match(/^(Lookup|Master-Detail)\s*\(/i);
    if (m) return m[1].toLowerCase() === 'lookup' ? 'Lookup' : 'Master-Detail';
    // FieldDefinition.DataType also carries the SIZE and options - `Number(18, 0)`, `Currency(16, 2)`, `URL(255)`,
    // `Long Text Area(32000)`, `Text(255) (External ID)`, `Formula (Percent)`, `Picklist (Multi-Select)`, `Date/Time`.
    // Matched whole, every one of those fell through to Text: a Sales Core ERD of the demo org labelled Amount,
    // Annual Revenue, Employees and every date-time field "Text" (found verifying the skill, 1.25.3).
    if (/^formula\b/i.test(raw)) return 'Formula';
    if (/^picklist\s*\(\s*multi-select\s*\)/i.test(raw)) return 'Multi-Picklist';
    const bare = raw.replace(/\s*\(.*$/, '').toLowerCase().replace(/[\s\-/]/g, '');
    return TYPE_MAP[bare] || TYPE_MAP[raw.toLowerCase().replace(/[\s-]/g, '')] || TYPE_MAP[raw.toLowerCase()] || 'Text';
  };


  function buildDiagram(spec, appVersion) {   // the CLI wrapper defaults the version to its bundled spec's
    const objects = spec.objects || [];
    if (!objects.length) die('The selection lists no objects.');

    // ── Cards ──────────────────────────────────────────────────────────────────
    const usedFids = new Set();
    const byName = new Map();
    const cells = [];
    objects.forEach((o, i) => {
      if (!o.name) die(`objects[${i}] has no "name".`);
      const id = `obj-${i}`;
      const fields = (o.fields || []).map((f) => ({
        label: f.label || f.apiName,
        apiName: f.apiName,
        type: normType(f.type),
        keyType: f.keyType ?? null,
        fid: makeFid(o.name, f.apiName, usedFids),
        ...(f.required ? { required: true } : {}),
        ...(f.length ? { length: f.length } : {}),
      }));
      const cell = {
        id, type: 'sf.DataObject', z: 2000,
        position: { x: 0, y: 0 },                                   // laid out below
        size: { width: CARD_W, height: HEADER_H + Math.max(fields.length, 1) * ROW_H + TOGGLE_H },
        objectName: o.label || o.name,
        // BOTH are required. `objectName` is the prop the panel and table view read; `attrs.headerLabel.text` is
        // what the CARD actually renders, and nothing syncs one to the other on load - authoring only the prop
        // draws 21 cards all captioned "Object", which is what the first run of this did.
        // THREE places, not one. `headerColor` is only read by the properties PANEL (js/properties/renderers-core.js
        // - it shows the current value); what actually RENDERS is `attrs.header.fill` plus `attrs.headerCover.fill`,
        // and nothing syncs the prop to the attrs on load. Authoring only the prop drew four identically blue cards
        // while their connectors were four different colours - the same trap as `objectName` vs
        // `attrs.headerLabel.text` below, which cost a cycle when this script was first written.
        attrs: {
          headerLabel: { text: o.label || o.name },
          header: { fill: o.headerColor || LINK_COLOR },
          headerCover: { fill: o.headerColor || LINK_COLOR },
        },
        // The API name lives on every field already; the card shows the readable name. `category` drives the
        // Data Cloud styling when present and is simply absent for core objects.
        ...(o.category ? { category: o.category } : {}),
        headerColor: o.headerColor || LINK_COLOR,
        showLabels: true, showFieldLengths: false,
        fields,
      };
      byName.set(o.name, { cell, fieldsByApi: new Map(fields.map((f, k) => [(o.fields[k] || {}).apiName, f])) });
      cells.push(cell);
    });

    // ── Self-relationships, counted BEFORE layout ──────────────────────────────
    // A card carrying a badge strip (OWD / volume) in the gap ABOVE it takes its first self-loop on the BOTTOM edge
    // instead of the top: a top loop runs under the strip, which is drawn above relationships, so the badge hid the
    // loop's crow's foot (Account, Case and Contact in a Sales Core ERD of the demo org, found verifying the skill,
    // 1.25.3). A second self-relationship still needs the top edge, so its strip is lifted clear of that loop - and
    // the lifted strip then sits where the card ABOVE drops its own bottom loop. The layout needs to know which
    // cards those are, so they are counted here with the same skip rules the relationship pass applies below.
    // Cards without badges keep the original top-first order and spacing, byte for byte.
    const parseRef = (s) => {
      const dot = String(s || '').lastIndexOf('.');
      return dot < 0 ? [s, null] : [s.slice(0, dot), s.slice(dot + 1)];
    };
    const badged = new Set(objects.filter((o) => o.sharing?.internal || Number.isFinite(o.records))
      .map((o) => byName.get(o.name)?.cell.id));
    const selfTotal = new Map();
    (spec.relationships || []).forEach((r) => {
      const [fromObj, fromField] = parseRef(r.from);
      const [toObj, toField] = parseRef(r.to);
      const a = byName.get(fromObj);
      if (!a || fromObj !== toObj || !a.fieldsByApi.get(fromField) || !a.fieldsByApi.get(toField)) return;
      selfTotal.set(a.cell.id, (selfTotal.get(a.cell.id) || 0) + 1);
    });
    // Badged cards whose second self-relationship takes the top edge.
    const topLoop = new Set([...badged].filter((id) => (selfTotal.get(id) || 0) >= 2));
    // Extra room above such a card: its loop rises ~32px, the strip goes above that, and the card above may drop a
    // bottom loop ~32px into the same gap. 80px held two loops but not two loops plus a 22px strip.
    const gapAbove = (o) => (topLoop.has(byName.get(o.name).cell.id) ? SELF_LOOP_CLEAR : 0);

    // ── Layout: zone-aware columns ─────────────────────────────────────────────
    // Objects in the same zone stack in one column, so a zone is a clean vertical band and its box never has to
    // enclose scattered cards. Ungrouped objects follow in their own columns. Same reasoning as the mermaid
    // subgraph banding: group membership decides the CROSS axis, never the reading order.
    // Matched CASE-INSENSITIVELY, as Salesforce API names are (and as org-to-selection.mjs matches --only and
    // --fields). An exact lookup turned `account` into a silently loose card. Every miss is named, because SKILL.md
    // tells the agent to check the zone count, and an empty zone is not drawn. An object named in two zones goes in
    // the later one, and that is named too: otherwise the earlier zone could read "matched no object" when it had.
    const warnings = [];
    const zoneOf = new Map();
    const lc = (n) => String(n).toLowerCase();
    const known = new Set(objects.map((o) => lc(o.name)));
    const zoneName = (zi) => `zones[${zi}] (${spec.zones[zi].label || 'Zone'})`;
    (spec.zones || []).forEach((z, zi) => (z.objects || []).forEach((n) => {
      if (!known.has(lc(n))) {
        warnings.push(`zones[${zi}] names "${n}", which is not an object in the selection - left out of the zone.`);
        return;
      }
      const prev = zoneOf.get(lc(n));
      if (prev !== undefined && prev !== zi) {
        warnings.push(`"${n}" is named in ${zoneName(prev)} and ${zoneName(zi)} - drawn in ${zoneName(zi)} only.`);
      }
      zoneOf.set(lc(n), zi);
    }));
    const columns = [];
    (spec.zones || []).forEach((z, zi) => {
      const members = objects.filter((o) => zoneOf.get(lc(o.name)) === zi);
      if (members.length) columns.push({ zone: z, members });
      else warnings.push(`zones[${zi}] (${z.label || 'Zone'}) matched no object - not drawn.`);
    });
    const loose = objects.filter((o) => !zoneOf.has(lc(o.name)));
    // Ungrouped cards are split into columns balanced BY HEIGHT, not three at a time.
    //
    // A fixed three-per-column ignores both how many cards there are and how tall each one is. Four objects came
    // out 3 + 1: one 1978px strip beside a lone 606px card, using about a third of the canvas width and forcing a
    // 45% zoom to fit. Cards also differ a lot in height - a card is 44 + 22 per field - so even a balanced COUNT
    // can leave one column twice the height of its neighbour.
    //
    // So: pick the column count that makes the whole block roughly square (a column is a fixed CARD_W + COL_GAP
    // wide, so k ~ sqrt(totalHeight / columnWidth)), then fill columns in order until each reaches its share of
    // the height. Order is preserved - the selection order is the reader's, and re-sorting cards to pack them
    // tighter would scramble it.
    if (loose.length) {
      const h = (o) => byName.get(o.name).cell.size.height + ROW_GAP + gapAbove(o);
      // Fill k columns in order, starting a new one once the current has had its share of the total height.
      // Order is preserved - the selection order is the reader's, and re-sorting cards to pack them tighter would
      // scramble it - so this balances by height WITHIN the given order rather than bin-packing freely.
      // Split into k columns by PREFIX SUM: column j should end at (j+1)/k of the total height, so each card is
      // taken while doing so gets the running total CLOSER to that mark. Order is preserved - the selection order
      // is the reader's, and re-sorting cards to pack them tighter would scramble it.
      //
      // Two simpler rules were tried and both degenerate at the tail, because once a fixed share is spent there is
      // nothing left to balance with: 9 equal cards over 7 columns gave six single-card columns and one holding
      // three (heights 738 x6 and 2214), and 12 cards over 5 gave four columns of two and a last of four.
      const splitInto = (k) => {
        const hs = loose.map(h);
        const total = hs.reduce((a2, b2) => a2 + b2, 0);
        const out = [];
        let idx = 0, cum = 0;
        for (let j = 0; j < k && idx < loose.length; j++) {
          const ideal = (total * (j + 1)) / k;
          const bucket = [];
          while (idx < loose.length) {
            // Leave at least one card for every column still to come, or k columns cannot all be filled.
            if (bucket.length && loose.length - idx <= k - j - 1) break;
            const after = cum + hs[idx];
            if (bucket.length && Math.abs(after - ideal) > Math.abs(cum - ideal)) break;
            bucket.push(loose[idx]); cum = after; idx++;
          }
          out.push(bucket);
        }
        while (idx < loose.length) out[out.length - 1].push(loose[idx++]);
        return out.filter((bk) => bk.length);
      };

      // Pick k by MEASURING the block each k produces, rather than by a closed-form guess. sqrt(total/colWidth)
      // was tried both ways and neither rounding is right for every count: `round` stacked two objects in one
      // column (aspect 0.43) and `ceil` split four into 2+1+1. Scoring the real aspect settles it per case.
      // The target is 1.4, not 1.0 - fit-to-screen is HEIGHT-bound and a monitor is wider than it is tall, so a
      // block should lean wide. Ties go to fewer columns, which keeps related cards near each other.
      const TARGET_AR = 1.4;
      // Scored in LOG space, and ASYMMETRICALLY. A plain |ar - target| is symmetric in ratio space, so it rated a
      // 480x856 tall strip (0.56) as a better fit than a 1080x388 wide band (2.78) and put four small cards in a
      // single column. Too TALL costs double, because fit-to-screen is height-bound: every extra row of height
      // zooms the whole diagram out, whereas extra width is free until it runs off the side.
      let best = null;
      for (let k = 1; k <= loose.length; k++) {
        const buckets = splitInto(k);
        if (buckets.length !== k) continue;                       // k columns were not actually fillable
        const w = k * (CARD_W + COL_GAP) - COL_GAP;
        const hgt = Math.max(...buckets.map((b) => b.reduce((n, o) => n + h(o), 0) - ROW_GAP));
        const dev = Math.log((w / hgt) / TARGET_AR);
        const score = dev < 0 ? -dev * 2 : dev;
        if (!best || score < best.score - 1e-9) best = { score, buckets };
      }
      for (const b of best.buckets) columns.push({ zone: null, members: b });
    }

    let x = LEFT_MARGIN;
    const zoneById = new Map();
    // A zone OWNS what sits in it: its cards, the badge strips above them and the links between them (spec Layout
    // rule 5, and what the app does once either end is dragged). Both halves, `parent` on the child and its id in
    // the zone's `embeds`, or the validator flags the zone and a zone drag leaves the badges behind.
    const embedIn = (zid, cell) => {
      const zone = zid && zoneById.get(zid);
      if (!zone) return;
      cell.parent = zid;
      zone.embeds.push(cell.id);
    };
    // 48 on every side: the app's frame fit (PARENT_FIT_PADDING, js/canvas/embedding.js) and the spec's frame padding.
    // A link turns 32 px out of its port and keeps 16 px clear, so at the old 20 an in-zone relationship ran on the
    // border, and the zone jumped 28 px wider on the first card drag.
    const ZONE_PAD = 48, ZONE_TOP = 48;
    columns.forEach((col) => {
      const inZone = !!col.zone;
      let y = 60 + (inZone ? ZONE_TOP : 0);
      const top = y;
      col.members.forEach((o) => {
        const { cell } = byName.get(o.name);
        y += gapAbove(o);
        cell.position = { x: x + (inZone ? ZONE_PAD : 0), y };
        y += cell.size.height + ROW_GAP;
      });
      if (inZone) {
        const zid = `zone-${cells.length}`;
        const height = (y - ROW_GAP) - top + ZONE_TOP + ZONE_PAD;
        const zone = {
          id: zid, type: 'sf.Zone', z: 0,
          position: { x, y: top - ZONE_TOP },
          size: { width: CARD_W + ZONE_PAD * 2, height },
          attrs: { label: { text: col.zone.label || 'Zone' } },
          embeds: [],
        };
        cells.push(zone);
        zoneById.set(zid, zone);
        col.members.forEach((o) => embedIn(zid, byName.get(o.name).cell));
      }
      x += CARD_W + (inZone ? ZONE_PAD * 2 : 0) + COL_GAP;
    });

    // ── Relationship links ─────────────────────────────────────────────────────
    // FIELD-to-FIELD. The MANY end anchors on the child's actual foreign-key ROW (`field-left-<fid>` /
    // `field-right-<fid>`); the ONE end on the parent's KEY row, the field `to` names.
    //
    // Both ends were object-level until 1.22.0, and that is why an ERD's connectors bundled: every relationship
    // between one pair of cards resolved to the SAME two anchor points, so N relationships painted as one thick
    // line. Measured on a 21-object model, 126 relationships produced 90 distinct paths and 3.7% unique ink.
    // Anchoring the child end on its own row gives each relationship its own start and answers the question the
    // reader is actually asking - WHICH lookup is this? - without a label.
    //
    // The parent end was object-level (the header's `er-*`) until 2026-10-31, on the argument that 47 of those 126
    // relationships land on `User.Id` and a key row would only move that pile. It does not only move it: `er-*`
    // ends are invisible to the router's distribution and all terminate on one pixel, while links that share a
    // FIELD port are one bus that the router gives its own join lane (one vertical, 16 px apart from the next).
    // The official templates draw every relationship this way (owner-approved 2026-10-28), and the owner asked
    // for the generator to match them (2026-10-31), so a generated ERD and the shipped ones read alike.
    //
    // The precondition this creates: `field-*` ports only exist for fields the card is SHOWING, and the
    // "Key Fields Only" display toggle filters to `keyType` fields. So the FROM field is FORCED to `fk` and the TO
    // field to `pk` below - without it, a hand-written selection that omits keyType would have its ports filtered
    // away and sfManhattan would fall back to a straight diagonal across the canvas. A TO field that is not the
    // card's key while another field is (a lookup to an alternate key) keeps the header end instead: stamping a
    // second `pk` would misstate the object.
    //
    // Side is picked from relative POSITION, the same rule the flow converter uses, so the two stubs face each
    // other instead of doubling back. `to` is the ONE end, `from` the MANY end - the direction a lookup reads.
    // How many self-relationships have already been drawn on each card, so the next one takes the other edge.
    const selfCount = new Map();
    (spec.relationships || []).forEach((r, i) => {
      const parse = (s) => {
        const dot = String(s || '').lastIndexOf('.');
        return dot < 0 ? [s, null] : [s.slice(0, dot), s.slice(dot + 1)];
      };
      const [fromObj, fromField] = parse(r.from);
      const [toObj, toField] = parse(r.to);
      const a = byName.get(fromObj), b = byName.get(toObj);
      if (!a || !b) {
        warnings.push(`relationships[${i}] references an object not in the selection (${!a ? fromObj : toObj}) - skipped.`);
        return;
      }
      const af = a.fieldsByApi.get(fromField), bf = b.fieldsByApi.get(toField);
      if (!af || !bf) {
        // The link draws object-to-object, but the named FIELDS still have to be on the cards: they are what the
        // relationship means, and a diagram asserting `Contact -> Account` via a key the reader cannot see is
        // worse than one that omits it. So this is a selection error, not a drawing problem.
        warnings.push(`relationships[${i}] names a field that is not in the selection `
          + `(${!af ? `${fromObj}.${fromField}` : `${toObj}.${toField}`}) - skipped; add the field to the object `
          + 'so the relationship is visible on the card it belongs to.');
        return;
      }
      // Layout has already run, so relative position is known.
      const dx = b.cell.position.x - a.cell.position.x;
      // A SELF-relationship - `Contact.ReportsToId -> Contact.Id`, `Account.ParentId -> Account.Id`, and the
      // `MasterRecordId` every standard object carries - is a real hierarchy worth drawing, but both ends land
      // on the SAME card. Sending it out one side and back into that same side degenerates into a stub tucked
      // behind the card's corner, which is what shipped. Out the side and in through the TOP instead: the
      // orthogonal router then draws a visible loop over the card, which is how a self-reference reads.
      const self = a.cell.id === b.cell.id;
      // The child's FK ROW is the source anchor. A field port exists only while the field is VISIBLE, and the
      // "Key Fields Only" display toggle filters to `keyType` fields - so stamp `fk` on the FROM field when the
      // selection did not. Without it that toggle deletes the port, `getPortInfo` returns null, and sfManhattan
      // degrades to a straight diagonal across the canvas.
      if (!af.keyType) af.keyType = 'fk';
      // A many-to-many end is a join field, never the card's key (1.30.0, semantic models: `Email_Engagement.Individual`
      // to `Account_Contact.Individual`): marked fk so the end lands on its row, where a header end would leave five of
      // C360's fourteen on the card's edge.
      const card = r.cardinality === 'ManyToMany' || r.cardinality === 'OneToOne' ? r.cardinality : 'ManyToOne';
      const otherPk = [...b.fieldsByApi.values()].some((f) => f !== bf && f.keyType === 'pk');
      if (!bf.keyType && card === 'ManyToMany') bf.keyType = 'fk';
      if (!bf.keyType && !otherPk) bf.keyType = 'pk';

      // A SELF-relationship goes TOP TO TOP - out of the card's top port and straight back into it - so it draws
      // a small bracket ABOVE the card instead of anything beside it. The owner's proposal: "add option to target
      // the same port that was a starting point, and then it would allow for top-to-top self relationship".
      //
      // Every side-anchored version of this has failed for one reason: the space beside a card is not free. It is
      // the corridor every cross-object relationship runs through, and on top of that `portGroupToSide`
      // (js/canvas/router.js) recognises only top/right/bottom/left - so `er-*` and `field-*` ends are invisible
      // to connector distribution and ALL of them terminate on one pixel. Measured on an 8-object org model:
      // Account's `er-right` carried five link ends at the identical point, the self-loop among them. That pile
      // in a 120px gutter is what "too many play around self-relationships" was.
      //
      // The top edge is empty by construction - the ERD grid stacks cards in columns, so nothing routes above a
      // card - and `port-top` IS in group `top`, the one family the router already distributes. Measured against
      // the previous field-row -> `er-<side>` shape on the same 8-object model: total ink 577px -> 438px, ink
      // drawn on top of another link 122px -> 0px, and it no longer reaches into the gutter at all (32px -> 0).
      // Both ends on ONE port is not degenerate: sfManhattan gives it a real 146px bracket.
      //
      // Alternating top / bottom is what keeps two loops on one card apart. User carries ManagerId AND
      // CreatedById; both on the top edge coincide for 146px, which is one line as far as the reader is
      // concerned. Alternating measures 0px of sibling overlap for the same total ink.
      let sPort, tPort;
      if (self) {
        const n = selfCount.get(a.cell.id) || 0;
        selfCount.set(a.cell.id, n + 1);
        const first = badged.has(a.cell.id) ? 'bottom' : 'top';
        const edge = n % 2 === 0 ? first : (first === 'top' ? 'bottom' : 'top');
        sPort = tPort = `port-${edge}`;
      } else {
        const side = dx > 0 ? 'right' : 'left';
        sPort = `field-${side}-${af.fid}`;
        // Faces the child: right to left across columns, and the same side in one column (leave and re-enter it).
        const tSide = dx < 0 ? 'right' : 'left';
        tPort = bf.keyType ? `field-${tSide}-${bf.fid}` : `er-${tSide}`;
      }
      // No waypoints, on any relationship. An earlier self-loop carried explicit vertices and that was the real
      // defect behind "when I clicked simplify path on them, they exploded": Simplify path clears vertices
      // (js/properties/link-props.js) and so does Auto Layout, so a loop that EXISTS only because of its
      // waypoints collapses the moment either runs. Ports survive both - measured, the top-to-top bracket is
      // byte-identical before and after Simplify path.
      //
      // The child's accent, matching its card header. Markers take it too, or a crow's foot reads as a separate
      // object from the line it terminates.
      const accent = a.cell.headerColor || LINK_COLOR;
      const link = {
        id: `rel-${i}`, type: 'standard.Link', z: 3000,
        // Field ports render a `rect` and the ER / top groups a `circle` (js/shapes/ports.js), so naming one
        // magnet for both ends would leave the field end unresolvable. Omitting it on a field end is what every
        // other field-anchored fixture in this repo does.
        source: { id: a.cell.id, port: sPort },
        target: { id: b.cell.id, port: tPort, ...(tPort.startsWith('field-') ? {} : { magnet: 'circle' }) },
        // A self-reference reads as an aside rather than as a relationship between two things on the canvas, so
        // it is DOTTED - the connector panel's own "Dotted" value, so the control shows the matching option.
        // Via the `lineStyle` prop and never `line/strokeDasharray`: the overlay manager owns the dash render,
        // and a dasharray on the line bleeds into the open-stroke crow's-foot markers on Safari (gotcha 1.1).
        ...(self ? { lineStyle: '2 4' } : {}),
        // MEASURED off templates/mcn-consent-data-model.json, where all 37 relationships carry exactly these.
        // Omitting them is not "the default is fine" - a standard.Link with no router is JointJS's straight
        // line between anchors, so every relationship rendered as a long diagonal cutting across the canvas
        // instead of the orthogonal elbows an ERD reads by. The app has no load-time heal for this the way it
        // does for mapping links, so an authored ERD has to say it.
        router: { name: 'sfManhattan' },
        connector: { name: 'rounded', args: { radius: 8 } },
        attrs: { line: {
          stroke: accent, strokeWidth: 2,
          // Many-to-one: a crow's foot at the many end, a bar at the one end. A semantic model's many-to-many has a
          // crow's foot at both, its one-to-one a bar at both (1.30.0).
          sourceMarker: { d: card === 'OneToOne' ? ER_ONE : ER_MANY, fill: 'none', stroke: accent, 'stroke-width': 2, 'stroke-dasharray': 'none' },
          targetMarker: { d: card === 'ManyToMany' ? ER_MANY : ER_ONE, fill: 'none', stroke: accent, 'stroke-width': 2, 'stroke-dasharray': 'none' },
        } },
      };
      cells.push(link);
      if (a.cell.parent && a.cell.parent === b.cell.parent) embedIn(a.cell.parent, link);
    });

    // ── Badges: org-wide default + record volume ───────────────────────────────
    // Right-aligned to the card's own right edge, so the pair reads as one strip pinned to its top-right corner
    // rather than as two loose cells. Built left-to-right and then offset by the total, which keeps the alignment
    // correct when an object has only one of the two annotations.
    //
    // The strip sits in the ROW_GAP above the card (y - 28 to y - 6), which is empty by construction: the layout
    // stacks cards 80px apart in columns and relationships route through the COLUMN gutters. For a card inside a
    // zone that lands in the bottom 22px of the zone's 48px header band, clear of the zone label, which renders
    // left-aligned at the zone's own x + 10 while the strip ends 48px short of the zone's right edge. The zone
    // embeds the strip, so it moves with the zone.
    const tiersUsed = new Set();
    let inheritSeen = false, volumeSeen = false, badges = 0;
    objects.forEach((o, i) => {
      const { cell } = byName.get(o.name);
      const strip = [];
      if (o.sharing?.internal) {
        const { internal, external } = o.sharing;
        // The bare word is the INTERNAL model - the org-wide default. The external community/portal model is
        // appended ONLY where it differs, so the common case stays a badge and not a sentence.
        strip.push(['owd', `OWD ${internal}${external && external !== internal ? ` · ext ${external}` : ''}`,
          owdColor(internal)]);
        if (/^ControlledBy/i.test(internal)) inheritSeen = true;
        else if (OWD_COLOR[internal]) tiersUsed.add(internal);
        else warnings.push(`objects[${i}] (${o.name}) has an unrecognised sharing model "${internal}" - `
          + 'badged in the neutral grey and left out of the key.');
      }
      if (Number.isFinite(o.records)) {
        strip.push(['vol', `${Number(o.records).toLocaleString('en-US')} records`, VOLUME_COLOR]);
        volumeSeen = true;
      }
      if (!strip.length) return;
      const widths = strip.map(([, t]) => pillWidth(t));
      const total = widths.reduce((a, b) => a + b, 0) + PILL_GAP * (strip.length - 1);
      let px = cell.position.x + cell.size.width - total;
      // A card whose second self-relationship had to take the top edge: lift the strip clear of that loop, which
      // the router draws about 32px above the card.
      const py = cell.position.y - PILL_H - PILL_LIFT - (topLoop.has(cell.id) ? SELF_LOOP_CLEAR : 0);
      // Keyed off the OBJECT index, not a running badge counter, so `owd-3` always belongs to `obj-3` even when
      // the object before it had no annotation at all.
      strip.forEach(([kind, text, fill], k) => {
        const badge = pill(`${kind}-${i}`, px, py, text, fill);
        cells.push(badge);
        embedIn(cell.parent, badge);
        px += widths[k] + PILL_GAP;
        badges++;
      });
    });

    if (badges) {
      // Below the whole block and flush to its left margin. The specimen hand-placed this into the ragged corner
      // of one particular layout; that only works for that layout. Below-left is the one position that is correct
      // for every column count, and the columns are balanced by height, so there is no reliable ragged corner to
      // tuck it into anyway.
      const bottom = Math.max(...cells.filter((c) => c.position && c.size)
        .map((c) => c.position.y + c.size.height));
      const ky = bottom + ROW_GAP;
      const rows = [
        ...OWD_KEY.filter(([tier]) => tiersUsed.has(tier)).map(([tier, text]) => [owdColor(tier), text]),
        ...(inheritSeen ? [[INHERIT_COLOR, INHERIT_KEY]] : []),
        ...(volumeSeen ? [[VOLUME_COLOR, 'Grey badge - live record count in this org']] : []),
      ];
      // Says what it explains. A diagram carrying only volume badges has no access posture to caption.
      const title = tiersUsed.size || inheritSeen
        ? 'Access posture key - badge colour = org-wide default sharing'
        : 'Record volume key';
      cells.push({
        id: 'key-title', type: 'sf.TextLabel',
        // Width sized to the string: sf.TextLabel WRAPS at size.width rather than auto-fitting like the two shapes
        // above, and an under-sized box pushes the second line down onto the first key row.
        position: { x: LEFT_MARGIN, y: ky },
        size: { width: Math.round(title.length * 15 * 0.62) + 24, height: 28 }, z: 2000,
        attrs: { label: {
          x: 0, y: 'calc(0.5 * h)', textAnchor: 'start', textVerticalAnchor: 'middle',
          fontSize: 15, fontWeight: '700', fontFamily: 'system-ui, -apple-system, sans-serif',
          fill: 'var(--text-primary)', text: title,
        } },
      });
      rows.forEach(([swatch, text], k) =>
        cells.push(legendKey(`key-${k}`, LEFT_MARGIN, ky + 40 + k * LEGEND_STEP, swatch, text)));
    }

    return {
      diagram: {
        version: 1, appVersion, title: spec.title || 'Imported Data Model',
        diagramType: 'datamodel', graph: { cells },
      },
      stats: {
        objects: objects.length,
        fields: objects.reduce((n, o) => n + (o.fields || []).length, 0),
        // COUNTED, not derived by subtracting `warnings` from the relationship count - the badge pass below can
        // warn too, and that subtraction would have silently under-reported the links because of it.
        links: cells.filter((c) => c.type === 'standard.Link').length,
        zones: zoneById.size,   // DRAWN, not declared: a zone that matched nothing is skipped and warned about
        badges,
        warnings,
      },
    };
  }
  return { buildDiagram };
}

/**
 * The converter, bound to a host's palette (js/persistence/diagram-palette.js, which both hosts import themselves) and
 * Data Cloud category normaliser (mapping-convert.js `normaliseCategory`; only the DMO path reads it).
 */
export function objectsConverter(deps) {
  return { ...selectionApi(deps), ...drawingApi(deps) };
}
