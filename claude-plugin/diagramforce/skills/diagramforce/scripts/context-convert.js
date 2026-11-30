// context-convert.js - a Salesforce CONTEXT DEFINITION (the Context Service behind Revenue Cloud pricing, Industries
// eligibility and the like) -> the input js/persistence/mapping-convert.js draws as a Data Mapping diagram (1.28.0).
// Shared VERBATIM with claude-plugin/diagramforce/skills/diagramforce/scripts/context-convert.js
// (dev/tests/skill-sync.test.js enforces byte-identity), and IMPORT-FREE like its siblings: each host passes the result
// to mapping-convert.js itself.
//
// The source is ONE GET, `/connect/context-definitions/<DeveloperName>`, which carries everything: the node tree (each
// node with its attributes and their tags) and every named MAPPING. A mapping ties each node to an sObject and each
// attribute to a field of it (`contextAttrHydrationDetailList[].sObjectDomain` + `.queryAttribute`). Several mappings
// feed the same nodes from different objects - the Madrid SDO's SalesTransactionContext__stdctx has 14 (Quote, Order,
// Asset, Sales Agreement, ...) over 44 nodes and 769 attributes - which is exactly what a reader wants to see side by
// side, and why the caller CHOOSES the mappings rather than getting all of them.
//
// What the diagram shows: the mapped objects in the Source layer, the context nodes in a "Context Definition" layer, one
// connector per attribute mapping, and each attribute's TAGS in the type column (tags are what expressions and
// pricing procedures read, so they are the definition's real interface). Only MAPPED attributes are drawn, as in every
// Data Mapping diagram: an unmapped one has no connector to explain it.

/** The definition version the diagram describes: the active one, else the newest listed. */
function activeVersion(doc) {
  const list = Array.isArray(doc?.contextDefinitionVersionList) ? doc.contextDefinitionVersionList : [];
  return list.find((v) => v && v.contextDefinitionVersionId === doc.activeVersionId)
    || list.find((v) => v && v.isActive) || list[list.length - 1] || null;
}
/** Every node of the tree, depth-first, as [node, parentName]. */
function flattenNodes(nodes, parent = null, out = []) {
  for (const n of Array.isArray(nodes) ? nodes : []) {
    if (!n || typeof n !== 'object') continue;
    out.push([n, parent]);
    flattenNodes(n.childNodes, n.name, out);
  }
  return out;
}
const mappingList = (v) => (Array.isArray(v?.contextMappings) ? v.contextMappings.filter((m) => m && m.name) : []);
/** The rows a mapping draws: one per hydration detail of each mapped attribute. */
function mappingRows(m) {
  const rows = [];
  for (const nm of Array.isArray(m.contextNodeMappings) ? m.contextNodeMappings : []) {
    for (const am of Array.isArray(nm?.attributeMappings) ? nm.attributeMappings : []) {
      for (const h of Array.isArray(am?.contextAttrHydrationDetailList) ? am.contextAttrHydrationDetailList : []) {
        if (!h || !h.queryAttribute || !am.contextAttributeName) continue;
        rows.push({ node: nm.contextNodeName, sObject: h.sObjectDomain || nm.sObjectName, field: h.queryAttribute,
          attribute: am.contextAttributeName });
      }
    }
  }
  return rows.filter((r) => r.node && r.sObject);
}

/**
 * Is this text a context definition GET response? Strict, because it runs in the Load dialog's detection chain ahead
 * of the generic Diagramforce describer: it must carry a version list holding nodes, and anything with `graph` /
 * `diagramType` falls through.
 */
export function looksLikeContextDefinitionJson(text) {
  const t = String(text || '').trim();
  if (t[0] !== '{') return false;
  let doc;
  try { doc = JSON.parse(t); } catch { return false; }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc) || doc.graph || doc.diagramType) return false;
  const v = activeVersion(doc);
  return !!v && Array.isArray(v.contextNodes) && v.contextNodes.length > 0 && Array.isArray(v.contextMappings);
}

/** What a definition holds, for the Load dialog's choice: the mappings with what each one draws. Throws a message fit
 *  for a toast. */
export function describeContextDefinition(doc) {
  if (doc && typeof doc === 'object' && doc.isSuccess === false) {
    throw new Error(`Salesforce returned an error: ${doc.errorMessage || doc.message || 'the definition could not be read'}`);
  }
  const v = activeVersion(doc);
  if (!v || !Array.isArray(v.contextNodes)) {
    throw new Error('Not a context definition. GET /services/data/v64.0/connect/context-definitions/<DeveloperName> returns one.');
  }
  const nodes = flattenNodes(v.contextNodes);
  const mappings = mappingList(v).map((m) => {
    const rows = mappingRows(m);
    return { name: m.name, isDefault: !!m.isDefault, description: m.description || '', rows: rows.length,
      nodes: new Set(rows.map((r) => r.node)).size, objects: [...new Set(rows.map((r) => r.sObject))] };
  });
  return {
    name: doc.developerName || doc.contextDefinitionId || 'Context Definition',
    description: doc.description || '',
    nodes: nodes.length,
    attributes: nodes.reduce((n, [node]) => n + (Array.isArray(node.attributes) ? node.attributes.length : 0), 0),
    mappings,
  };
}

/** The mapping a caller gets when it names none: the definition's default, else the first that maps anything. */
export function defaultContextMapping(desc) {
  return (desc.mappings.find((m) => m.isDefault && m.rows) || desc.mappings.find((m) => m.rows) || null)?.name || null;
}

/**
 * The chosen mappings as mapping-convert.js input, plus what the host passes alongside it:
 * `{ maps, contextNames, fieldTypes, title, stats }`. `contextNames` is the set of card names that belong in the context
 * layer (a node named like a mapped sObject - a node `Account` fed from Account - gets " (context)" so the two cards
 * stay apart). `fieldTypes` carries each context attribute's tags (`#Tag`), else its data type, keyed the way
 * mapping-convert's `opts.fieldTypes` reads them.
 */
export function contextMaps(doc, { mappings } = {}) {
  const desc = describeContextDefinition(doc);
  const v = activeVersion(doc);
  const want = Array.isArray(mappings) && mappings.length ? new Set(mappings) : new Set([defaultContextMapping(desc)].filter(Boolean));
  const chosen = mappingList(v).filter((m) => want.has(m.name));
  const rowsOf = chosen.map((m) => [m, mappingRows(m)]);
  if (!rowsOf.some(([, rows]) => rows.length)) throw new Error('None of the chosen mappings maps an attribute - pick another mapping.');
  const sObjects = new Set(rowsOf.flatMap(([, rows]) => rows.map((r) => r.sObject)));
  const cardOf = (node) => (sObjects.has(node) ? `${node} (context)` : node);
  const byNode = new Map(flattenNodes(v.contextNodes).map(([n]) => [n.name, n]));

  const maps = [];
  for (const [m, rows] of rowsOf) {
    // One map per (mapping, node, source object): mapping-convert draws a map's fields between ITS source and target.
    const groups = new Map();
    for (const r of rows) {
      const k = `${r.node}\u0000${r.sObject}`;
      if (!groups.has(k)) groups.set(k, { name: `${m.name}/${r.node}/${r.sObject}`, source: r.sObject, target: cardOf(r.node), status: null, fields: [] });
      groups.get(k).fields.push({ sourceField: `${r.sObject}.${r.field}`, targetField: `${cardOf(r.node)}.${r.attribute}`,
        isFormula: false, formula: null, filtered: false, filterOp: null });
    }
    maps.push(...groups.values());
  }
  const contextNames = new Set(maps.map((mp) => mp.target));
  const fieldTypes = new Map();
  for (const [name, node] of byNode) {
    for (const a of Array.isArray(node.attributes) ? node.attributes : []) {
      if (!a || !a.name) continue;
      const tags = (Array.isArray(a.attributeTags) ? a.attributeTags : []).map((t) => t && t.name).filter(Boolean);
      const type = tags.length ? tags.map((t) => `#${t}`).join(' ') : (a.dataType || '');
      if (type) fieldTypes.set(`${cardOf(name)}\u0000${a.name}`.toLowerCase(), type);
    }
  }
  const names = chosen.map((m) => m.name);
  return {
    maps, contextNames, fieldTypes,
    title: `${desc.name.replace(/__stdctx$/, '')} - ${names.length <= 2 ? names.join(', ') : `${names.length} mappings`}`,
    stats: { mappings: chosen.length, rows: rowsOf.reduce((n, [, rows]) => n + rows.length, 0),
      nodes: contextNames.size, objects: sObjects.size },
  };
}
