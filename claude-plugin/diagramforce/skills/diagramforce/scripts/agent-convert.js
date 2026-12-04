// Agentforce AGENTS -> a Diagramforce Architecture diagram: the agent map (1.29.0).
//
// What an agent is made of, left to right: the agent, its topics (each a container holding its actions), and what each
// action calls - a flow, an Apex class, a prompt template, a retriever - drawn once however many actions call it, so a
// shared flow shows every caller. Standard platform actions (Query Records, Answer Questions with Knowledge) have no
// target box: the platform is the target, and drawing 38 of them hides the six that are yours.
//
// Two inputs, one model:
//   QUERY  One composite REST request (agentCompositeRequest: five queries, one paste) or the queries pasted one after
//          another: the actions (AGENT_QUERY, with their topic and agent as parent lookups), the topics (TOPICS_QUERY,
//          so a topic with no action is drawn too: FinallyDev's v4 agent has 8 topics, 4 with actions), their
//          instructions, and the Apex class and flow name lists. Every agent in the org, so Load asks which to draw. It
//          reads the topics an agent OWNS (local topics, what Agent Builder creates); a topic from the asset library is
//          linked by NAME in a junction picklist SOQL cannot follow. A custom target comes back by RECORD ID (an Apex
//          class 01p..., a flow 300..., a prompt template 0hf...), which the name lists turn into names.
//   FILE   An agent's metadata: a `.genAiPlannerBundle` or an `.aiAgentDefinitionVersion-meta.xml` (the same planner
//          inside), from `sf project retrieve start`. One agent, and every target by NAME. Asset-library topics are
//          named there too; paste their `.genAiPlugin-meta.xml` files after it and their actions appear. A
//          `.genAiFunction` file carries no name of its own (the file name is the name), so only the CLI, which sees
//          the file names, can resolve asset-library actions to their targets (`opts.functions`).
//
// This file is the source of truth for the app's paste path and the CLI. The copy under
// `claude-plugin/diagramforce/skills/diagramforce/scripts/` is a HAND copy, byte-identical (skill-sync.test.js), and the
// file stays import-free so it runs under plain Node.

// The details are the point of a lite agent document (owner, 2026-11-30: the Bo map had "no descriptions / instructions
// nor other details apart from names"): each action's description and confirmation, each topic's description and scope,
// each agent's description. The topic and agent lookups need API 65.0 or later.
export const AGENT_QUERY = 'SELECT DeveloperName, MasterLabel, Description, InvocationTarget, InvocationTargetType, '
  + 'IsConfirmationRequired, Plugin.DeveloperName, Plugin.MasterLabel, Plugin.Description, Plugin.Scope, '
  + 'Plugin.Planner.DeveloperName, Plugin.Planner.MasterLabel, Plugin.Planner.Description, '
  + 'Planner.DeveloperName, Planner.MasterLabel, Planner.Description FROM GenAiFunctionDefinition';
export const TOPICS_QUERY = 'SELECT Id, DeveloperName, MasterLabel, Description, Scope, '
  + 'Planner.DeveloperName, Planner.MasterLabel, Planner.Description FROM GenAiPluginDefinition WHERE PlannerId != null';
// Instructions name their topic by id only (the lookup is not readable at 65.0), which TOPICS_QUERY carries.
export const INSTRUCTIONS_QUERY = 'SELECT GenAiPluginDefinitionId, Description, SortOrder FROM GenAiPluginInstructionDef';
// The NAME LISTS that turn a query's record ids back into names (2026-11-30: on a real org, FinallyDev, every one of 32
// custom targets came back as an id). SOQL cannot filter them by the agent rows (InvocationTarget is a picklist, and a
// semi-join takes id fields only), so they list every class and flow; pasted after the agent query, they name the
// targets. Prompt templates cannot be queried (GenAiPromptTemplate is not a supported sObject), so those stay ids.
export const APEX_NAMES_QUERY = 'SELECT Id, Name, NamespacePrefix FROM ApexClass';
export const FLOW_NAMES_QUERY = 'SELECT DurableId, ApiName, NamespacePrefix FROM FlowDefinitionView';

// ONE request for all of it: a composite of the five queries (a composite takes five queries at most). POST it to
// AGENT_COMPOSITE_PATH with the Salesforce CLI (`sf api request rest ... --method POST --body @request.json`) or
// Workbench's REST Explorer, and paste the response. Each query returns its first page (2,000 rows), so an org with
// more Apex classes than that names only the first 2,000 (Madrid SDO: 2,840).
export const AGENT_COMPOSITE_PATH = '/services/data/v65.0/composite';
export function agentCompositeRequest() {
  const q = (referenceId, soql) => ({ method: 'GET', referenceId, url: `/services/data/v65.0/query?q=${encodeURIComponent(soql)}` });
  return { allOrNone: false, compositeRequest: [q('actions', AGENT_QUERY), q('topics', TOPICS_QUERY),
    q('instructions', INSTRUCTIONS_QUERY), q('apex', APEX_NAMES_QUERY), q('flows', FLOW_NAMES_QUERY)] };
}

// ── Target types (GenAiFunction invocationTargetType, API 68: 16 values) ─────────────────────────────────────────
// `icon` is an SLDS standard-sprite id the load path resolves (DIAGRAM_JSON_SPEC.md, Icon ID reference); `color` a
// palette accent (diagram-palette.js) for the target's box. A standard action has no box.
const TYPE = Object.assign(Object.create(null), {
  standardInvocableAction:     { label: 'Standard action', icon: 'actions_and_buttons', standard: true },
  apex:                        { label: 'Apex class', icon: 'apex', color: '#B652A7' },
  flow:                        { label: 'Flow', icon: 'flow', color: '#00849E' },
  generatePromptResponse:      { label: 'Prompt template', icon: 'prompt_builder', color: '#008877' },
  retriever:                   { label: 'Retriever', icon: 'knowledge', color: '#A06F03' },
  externalService:             { label: 'External service', icon: 'data_streams', color: '#BE5C2A' },
  api:                         { label: 'API', icon: 'data_streams', color: '#BE5C2A' },
  mcpTool:                     { label: 'MCP tool', icon: 'data_streams', color: '#BE5C2A' },
  namedQuery:                  { label: 'Named query', icon: 'data_streams', color: '#BE5C2A' },
  quickAction:                 { label: 'Quick action', icon: 'actions_and_buttons', color: '#747F00' },
  auraEnabled:                 { label: 'Aura-enabled method', icon: 'apex', color: '#B652A7' },
  executeIntegrationProcedure: { label: 'Integration procedure', icon: 'data_streams', color: '#BE5C2A' },
  runExpressionSet:            { label: 'Expression set', icon: 'data_streams', color: '#BE5C2A' },
  createCatalogItemRequest:    { label: 'Catalog item request', icon: 'actions_and_buttons', color: '#747F00' },
  slack:                       { label: 'Slack action', icon: 'slack', color: '#747F00' },
  stub:                        { label: 'Stub', icon: 'actions_and_buttons', standard: true },
});
const typeOf = (t) => TYPE[t] || { label: t ? String(t) : 'Action', icon: 'actions_and_buttons', color: '#747F00' };
const AGENT_COLOR = '#8467C9';          // indigo
const TOPIC_COLOR = '#1D73C9';          // blue
const GLOBAL_TOPIC_COLOR = '#00849E';   // cyan: a topic from the asset library
const LINK_COLOR = '#74797F';           // DF_NEUTRAL_LINK
// A Salesforce record id (15 or 18 letters and digits, several digits): what a query returns for a custom target. An API
// name has underscores, or is rarely exactly 15 or 18 long with four digits.
export const isRecordId = (s) => /^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/.test(String(s || '')) && (String(s).match(/\d/g) || []).length >= 4;
const iconHref = (id) => `data:image/svg+xml,<svg data-icon-id="${id}"/>`;

/** "SvcCopilotTmpl__CaseManagement" -> "Case Management": a readable name for something known only by its API name. */
export function prettyName(api) {
  const base = String(api || '').replace(/^[A-Za-z0-9]+__/, '').replace(/_[0-9A-Za-z]{15}$/, '');
  return base.replace(/_+/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/\s+/g, ' ').trim() || String(api || '');
}

// ── Query input ──────────────────────────────────────────────────────────────────────────────────────────────────
const recordsOf = (doc) => (Array.isArray(doc) ? doc : doc?.result?.records || doc?.records || null);

/** JSON documents pasted one after another (the agent query, then the name lists) -> the parsed documents, in order.
 *  Splits on the top-level braces, strings respected; anything before the first document (an sf CLI banner) or
 *  between documents (blank lines) is skipped. Throws on a document that does not parse. */
export function splitJsonDocuments(text) {
  const s = String(text || '');
  const docs = [];
  let i = 0;
  while (i < s.length) {
    const start = s.slice(i).search(/[[{]/);
    if (start < 0) break;
    let j = i + start, depth = 0, inStr = false;
    for (; j < s.length; j++) {
      const c = s[j];
      if (inStr) { if (c === '\\') j++; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true;
      else if (c === '{' || c === '[') depth++;
      else if (c === '}' || c === ']') { depth--; if (depth === 0) break; }
    }
    docs.push(JSON.parse(s.slice(i + start, j + 1)));
    i = j + 1;
  }
  return docs;
}

const SET_OF = Object.assign(Object.create(null), { GenAiFunctionDefinition: 'actions', GenAiPluginDefinition: 'topics',
  GenAiPluginInstructionDef: 'instructions', ApexClass: 'names', FlowDefinitionView: 'names' });

/** The documents of an agent paste -> { actions, topics, instructions, names } record lists, from a composite response
 *  (compositeResponse[].body.records) and from query results pasted one after another, in any order. A query the
 *  composite could not run is reported, not skipped silently. Null when nothing in it is an agent query. */
export function agentRecordSets(docs) {
  const sets = { actions: [], topics: [], instructions: [], names: [], failed: [] };
  let known = 0, unknown = 0;
  const take = (recs) => {
    if (!Array.isArray(recs)) { unknown++; return; }
    if (!recs.length) { known++; return; }   // an empty page: nothing to add, nothing wrong
    const key = SET_OF[recs[0]?.attributes?.type];
    if (!key) { unknown++; return; }
    known++;
    sets[key].push(...recs);
  };
  for (const d of docs) {
    if (Array.isArray(d?.compositeResponse)) {
      for (const r of d.compositeResponse) {
        if (r.httpStatusCode >= 300) sets.failed.push({ ref: r.referenceId, message: [].concat(r.body || []).map((e) => e?.message).filter(Boolean).join(' ') });
        else take(recordsOf(r.body));
      }
    } else take(recordsOf(d));
  }
  return (sets.actions.length || sets.topics.length) && !unknown ? sets : null;
}

/** An agent paste: a composite response, or the agent queries and name lists pasted one after another; nothing that is a
 *  Diagramforce document. */
export function looksLikeAgentQueryJson(text) {
  const t = String(text || '').trim();
  if (!/^[[{]/.test(t) || !/GenAiFunctionDefinition|GenAiPluginDefinition/.test(t) || /"(graph|diagramType)"\s*:/.test(t)) return false;
  try { return !!agentRecordSets(splitJsonDocuments(t)); } catch { return false; }
}

/** The name lists -> Map of a record id's first 15 characters to the API name (namespace prefixed, as an action names
 *  a managed target). Takes query documents or a plain list of ApexClass / FlowDefinitionView records. */
export function namesFromLists(docs) {
  const names = new Map();
  const lists = Array.isArray(docs) && docs.length && docs[0]?.attributes ? [docs] : docs;
  for (const d of lists) {
    for (const r of recordsOf(d) || []) {
      const id = r.attributes?.type === 'FlowDefinitionView' ? r.DurableId : r.Id;
      const name = r.attributes?.type === 'FlowDefinitionView' ? r.ApiName : r.Name;
      if (!id || !name) continue;
      const ns = r.NamespacePrefix && !String(name).startsWith(`${r.NamespacePrefix}__`) ? `${r.NamespacePrefix}__` : '';
      names.set(String(id).slice(0, 15), `${ns}${name}`);
    }
  }
  return names;
}

const actionFrom = (r) => ({
  name: String(r.DeveloperName || r.MasterLabel || ''),
  label: String(r.MasterLabel || prettyName(r.DeveloperName)),
  description: String(r.Description || ''),
  confirm: r.IsConfirmationRequired === true,
  targetType: r.InvocationTargetType || null,
  target: r.InvocationTarget || null,
});

/** The query records -> { agents: [{ name, label, description, actions, topics: [{ name, label, description, scope,
 *  instructions, actions }] }], skipped }. Topics come from the topic records (so a topic with no action is there too),
 *  else from the actions' lookups. A row with neither a topic nor an agent is an asset-library action no agent of the
 *  query owns: counted, not drawn. Record ids of targets become names through the name lists. */
export function agentsFromRecords({ actions = [], topics = [], instructions = [], names = [], failed = [] } = {}) {
  const nameOf = names.length ? namesFromLists(names) : null;
  const agents = new Map();
  const agentOf = (p) => {
    const key = String(p.DeveloperName || p.MasterLabel);
    if (!agents.has(key)) agents.set(key, { name: key, label: String(p.MasterLabel || prettyName(key)), description: '', actions: [], topics: [], topicByName: new Map() });
    const a = agents.get(key);
    if (!a.description && p.Description) a.description = String(p.Description);
    return a;
  };
  const steps = new Map();   // topic id (15) -> instructions in order
  for (const r of instructions) {
    const k = String(r.GenAiPluginDefinitionId || '').slice(0, 15);
    if (!steps.has(k)) steps.set(k, []);
    steps.get(k).push(r);
  }
  const topicOf = (agent, p, id) => {
    const key = String(p.DeveloperName || p.MasterLabel);
    let t = agent.topicByName.get(key);
    if (!t) {
      t = { name: key, label: String(p.MasterLabel || prettyName(key)), description: '', scope: '', instructions: [], actions: [] };
      agent.topicByName.set(key, t);
      agent.topics.push(t);
    }
    if (!t.description && p.Description) t.description = String(p.Description);
    if (!t.scope && p.Scope) t.scope = String(p.Scope);
    if (id && !t.instructions.length) {
      t.instructions = (steps.get(String(id).slice(0, 15)) || []).slice()
        .sort((a, b) => (a.SortOrder ?? 0) - (b.SortOrder ?? 0)).map((x) => String(x.Description || '')).filter(Boolean);
    }
    return t;
  };
  for (const r of topics) if (r.Planner) topicOf(agentOf(r.Planner), r, r.Id);
  let skipped = 0;
  for (const r of actions) {
    const plugin = r.Plugin, planner = plugin?.Planner || r.Planner;
    if (!planner) { skipped++; continue; }
    const agent = agentOf(planner);
    const action = actionFrom(r);
    if (nameOf && isRecordId(action.target)) action.target = nameOf.get(String(action.target).slice(0, 15)) || action.target;
    if (!plugin) agent.actions.push(action);
    else topicOf(agent, plugin).actions.push(action);
  }
  for (const a of agents.values()) delete a.topicByName;
  return { agents: [...agents.values()], skipped, source: 'query', named: !!nameOf, failed };
}

/** One agent query result (and optionally the name lists): the shape of the first release, kept for its callers. */
export function agentsFromQuery(doc, { names = null } = {}) {
  const recs = recordsOf(doc);
  if (!Array.isArray(recs)) throw new Error('That is not a query result: it has no records.');
  const m = agentsFromRecords({ actions: recs });
  if (!names) return m;
  for (const a of m.agents) for (const x of [...a.actions, ...a.topics.flatMap((t) => t.actions)]) {
    if (isRecordId(x.target)) x.target = names.get(String(x.target).slice(0, 15)) || x.target;
  }
  return { ...m, named: true };
}

// ── File input (metadata XML) ────────────────────────────────────────────────────────────────────────────────────
const ROOTS = ['GenAiPlannerBundle', 'AiAgentDefinitionVersion', 'GenAiPlugin', 'GenAiFunction'];
/** One agent's metadata (and optionally its asset-library topics after it), not a Diagramforce document. */
export function looksLikeAgentXml(text) {
  const t = String(text || '').trim();
  return t.startsWith('<') && /<(GenAiPlannerBundle|AiAgentDefinitionVersion)[\s>]/.test(t);
}

const ARRAY_KEYS = new Set(['localTopics', 'localActions', 'plannerActions', 'genAiPlugins', 'genAiFunctions',
  'genAiPluginInstructions', 'aiPluginUtterances', 'localActionLinks', 'localTopicLinks', 'mappingAttributes',
  'attributeMappings', 'conversationVariables', 'plannerSurfaces', 'ruleExpressions', 'ruleExpressionAssignments',
  'conditions', 'contextVariables', 'contextVariableMappings']);
const ENTITY = Object.assign(Object.create(null), { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" });
const decode = (s) => (s.includes('&') ? s.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (w, b) => {
  if (b[0] === '#') { const c = b[1] === 'x' || b[1] === 'X' ? parseInt(b.slice(2), 16) : parseInt(b.slice(1), 10); return Number.isFinite(c) ? String.fromCodePoint(c) : w; }
  return b in ENTITY ? ENTITY[b] : w;
}) : s);

/** Salesforce metadata XML -> the documents in it, each { root, obj }. Several documents may follow one another (a
 *  bundle, then its topics' files). Narrow on purpose, like flow-xml.js: machine-written metadata, no DTDs. */
export function parseMetadataXml(text) {
  const s = String(text ?? '').replace(/\r\n?/g, '\n');
  const root = { name: '#root', children: [], text: '' };
  const stack = [root];
  const top = () => stack[stack.length - 1];
  let i = 0;
  while (i < s.length) {
    const lt = s.indexOf('<', i);
    if (lt < 0) { top().text += decode(s.slice(i)); break; }
    if (lt > i) top().text += decode(s.slice(i, lt));
    if (s.startsWith('<!--', lt)) { const e = s.indexOf('-->', lt); i = e < 0 ? s.length : e + 3; continue; }
    if (s.startsWith('<![CDATA[', lt)) { const e = s.indexOf(']]>', lt); top().text += s.slice(lt + 9, e < 0 ? s.length : e); i = e < 0 ? s.length : e + 3; continue; }
    if (s.startsWith('<?', lt) || s.startsWith('<!', lt)) { const e = s.indexOf('>', lt); i = e < 0 ? s.length : e + 1; continue; }
    let j = lt + 1, q = null;
    while (j < s.length) { const c = s[j]; if (q) { if (c === q) q = null; } else if (c === '"' || c === "'") q = c; else if (c === '>') break; j++; }
    if (j >= s.length) throw new Error('That XML ends inside a tag - it looks truncated.');
    const inner = s.slice(lt + 1, j);
    i = j + 1;
    if (inner[0] === '/') {
      const name = inner.slice(1).trim().split(':').pop();
      if (stack.length < 2 || top().name !== name) throw new Error(`That XML is malformed - </${name}> closes nothing that is open.`);
      stack.pop();
      continue;
    }
    const self = inner.endsWith('/');
    const raw = (self ? inner.slice(0, -1) : inner).match(/^[^\s/]+/)?.[0] || '';
    if (!raw) throw new Error('That XML contains a malformed tag.');
    const node = { name: raw.split(':').pop(), children: [], text: '', nil: /\bnil\s*=\s*["']true/.test(inner) };
    top().children.push(node);
    if (!self) stack.push(node);
  }
  if (stack.length > 1) throw new Error(`That XML ends with <${top().name}> still open - it looks truncated.`);
  const toObj = (n) => {
    if (!n.children.length) return n.nil ? null : n.text.trim();
    const out = {};
    for (const c of n.children) {
      const v = toObj(c);
      if (ARRAY_KEYS.has(c.name)) (out[c.name] ||= []).push(v);
      else if (c.name in out) out[c.name] = [].concat(out[c.name], v);
      else out[c.name] = v;
    }
    return out;
  };
  return root.children.map((d) => ({ root: d.name, obj: toObj(d) }));
}

const list = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
const asText = (v) => (typeof v === 'string' ? v : '');
const xmlAction = (a) => ({
  name: String(a.developerName || a.fullName || a.localDeveloperName || a.masterLabel || ''),
  label: String(a.masterLabel || prettyName(a.localDeveloperName || a.developerName || a.fullName)),
  description: asText(a.description),
  confirm: a.isConfirmationRequired === 'true',
  targetType: a.invocationTargetType || null,
  target: a.invocationTarget || null,
});
/** A topic's instructions in their sortOrder. */
const xmlInstructions = (t) => list(t.genAiPluginInstructions).slice()
  .sort((a, b) => Number(a?.sortOrder ?? 0) - Number(b?.sortOrder ?? 0)).map((i) => asText(i?.description)).filter(Boolean);

/**
 * Metadata XML -> the same model as agentsFromQuery, one agent per planner document. `opts.functions`: asset-library
 * actions by API name -> { label, targetType, target } (the CLI reads them from the retrieved `.genAiFunction` files).
 */
export function agentsFromXml(text, { functions = {} } = {}) {
  const docs = parseMetadataXml(text);
  const known = docs.filter((d) => ROOTS.includes(d.root));
  if (!known.some((d) => d.root === 'GenAiPlannerBundle' || d.root === 'AiAgentDefinitionVersion')) {
    const first = docs[0]?.root;
    throw new Error(first ? `That XML is a <${first}>, not an agent. Paste the agent's .genAiPlannerBundle or .aiAgentDefinitionVersion file.`
      : 'That text has no XML content.');
  }
  const pluginDocs = new Map();
  for (const d of known) if (d.root === 'GenAiPlugin') pluginDocs.set(String(d.obj.developerName || d.obj.masterLabel || ''), d.obj);
  const fn = (name) => {
    const f = functions[name];
    return f ? { name, label: f.label || prettyName(name), description: f.description || '', confirm: !!f.confirm, targetType: f.targetType || null, target: f.target || null }
      : { name, label: prettyName(name), description: '', confirm: false, targetType: null, target: null, unresolved: true };
  };
  const agents = [];
  for (const d of known) {
    if (d.root !== 'GenAiPlannerBundle' && d.root !== 'AiAgentDefinitionVersion') continue;
    const p = d.root === 'AiAgentDefinitionVersion' ? (d.obj.planner || {}) : d.obj;
    const label = asText(p.masterLabel) || asText(d.obj.genAiPlannerName) || 'Agent';
    const agent = { name: label, label, description: asText(p.description), actions: [], topics: [] };
    for (const a of list(p.plannerActions)) agent.actions.push(xmlAction(a));
    for (const g of list(p.genAiFunctions)) if (g?.genAiFunctionName) agent.actions.push(fn(g.genAiFunctionName));
    for (const t of list(p.localTopics)) {
      agent.topics.push({
        name: String(t.developerName || t.fullName || t.masterLabel || ''),
        label: asText(t.masterLabel) || prettyName(t.localDeveloperName || t.developerName),
        description: asText(t.description), scope: asText(t.scope), instructions: xmlInstructions(t),
        actions: list(t.localActions).map(xmlAction),
      });
    }
    for (const g of list(p.genAiPlugins)) {
      const name = g?.genAiPluginName;
      if (!name) continue;
      const def = pluginDocs.get(name);
      agent.topics.push(def
        ? { name, label: asText(def.masterLabel) || prettyName(name), description: asText(def.description), scope: asText(def.scope),
          instructions: xmlInstructions(def), global: true, actions: list(def.genAiFunctions).map((f) => fn(f?.functionName)).filter((a) => a.name) }
        : { name, label: prettyName(name), description: '', scope: '', instructions: [], global: true, unresolved: true, actions: [] });
    }
    agents.push(agent);
  }
  return { agents, skipped: 0, source: 'xml' };
}

// ── Diagram ──────────────────────────────────────────────────────────────────────────────────────────────────────
const AGENT_W = 240, AGENT_H = 120;
const TOPIC_W = 340, PAD = 48, HEADER = 40;
// An action with a description is taller: the card shows the first lines of it (the panel has all of it).
const ACTION_W = TOPIC_W - 2 * PAD, ACTION_H = 64, ACTION_DESC_H = 92, ACTION_GAP = 16;
// A target is as tall as a plain action, centred on its first caller, so its line runs level.
const TARGET_W = 280, TARGET_H = ACTION_H, TARGET_GAP = ACTION_GAP;
const actionHeight = (a) => (a.description || a.confirm ? ACTION_DESC_H : ACTION_H);
const flat = (s) => String(s || '').replace(/\s*#\w+#\s*/g, ' ').trim();   // Salesforce's #Flags# say nothing to a reader

/** A topic's text, for its frame's description: what it is, its scope, then its instructions numbered. The canvas shows
 *  the first lines; the panel shows the whole. FinallyDev's support topic carries 8 instructions of ~3,000 characters,
 *  which no canvas card can hold. */
function topicText(t) {
  const parts = [flat(t.description), t.scope && t.scope !== t.description ? `Scope: ${flat(t.scope)}` : ''];
  if (t.instructions?.length) parts.push(`Instructions\n${t.instructions.map((x, i) => `${i + 1}. ${flat(x)}`).join('\n')}`);
  return parts.filter(Boolean).join('\n\n');
}
const TOPIC_GAP = 48, AGENT_GAP = 120;
const AGENT_X = 40;

/** The {name, label} of each agent with its topic and action counts, for the Load picker and the detected line. */
export function summarizeAgents(model) {
  return model.agents.map((a) => ({
    name: a.name, label: a.label, topics: a.topics.length,
    actions: a.actions.length + a.topics.reduce((n, t) => n + t.actions.length, 0),
  }));
}

const node = (id, x, y, w, h, label, icon, extra = {}) => ({
  id, type: 'sf.SimpleNode', position: { x, y }, size: { width: w, height: h }, z: 2000,
  attrs: {
    icon: { href: iconHref(icon) },
    label: { text: label, ...(extra.labelFill ? { fill: extra.labelFill } : {}) },
    // On a coloured box the subtitle is white too: the theme's grey subtitle all but vanished on the palette accents.
    ...(extra.subtitle ? { subtitle: { text: extra.subtitle, visibility: 'visible', ...(extra.fill ? { fill: '#FFFFFF' } : {}) } } : {}),
    ...(extra.fill ? { body: { fill: extra.fill, stroke: extra.fill } } : {}),
  },
});
const link = (id, from, to, fromPort = 'port-right', toPort = 'port-left') => ({
  id, type: 'standard.Link', z: 3000,
  source: { id: from, port: fromPort }, target: { id: to, port: toPort },
  router: { name: 'sfManhattan' }, connector: { name: 'rounded', args: { radius: 8 } },
  attrs: { line: { stroke: LINK_COLOR, strokeWidth: 1.5,
    sourceMarker: { type: 'path', d: 'M 0 0 L -12 0', fill: 'none', stroke: LINK_COLOR, 'stroke-width': 1.5, 'stroke-dasharray': 'none' },
    targetMarker: { type: 'path', d: 'M 0 -6 L -14 0 L 0 6 z', 'stroke-dasharray': 'none' } } },
});

// The two-sided layout (owner 2026-12-01: "agent in the middle, with two columns ... to the left and right"; it beat
// the rows layout and the pivot - topics side by side under the agent - measured on Bo: fitted at 45% against 26% and
// 31%, and the pivot's shared targets ran across the canvas under other topics):
// the agent in the middle, its topics split into a column either side, each side's targets on its outer edge, so every
// action's line still runs level and short. Topics that call the same target go on one side, the groups to the lighter
// side, largest first; a topic keeps its order within its side. Sharing that would leave one side over SIDE_SKEW of
// the height is given up for balance (a shared target then has a caller across the agent).
const SIDE_SKEW = 0.65;
function splitSides(frames) {
  const parent = frames.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const owner = new Map();
  frames.forEach((f, i) => { for (const k of f.keys) { if (owner.has(k)) parent[find(i)] = find(owner.get(k)); else owner.set(k, i); } });
  const groups = new Map();
  frames.forEach((_, i) => { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(i); });
  const weight = (idx) => idx.reduce((sum, i) => sum + frames[i].h + TOPIC_GAP, 0);
  const assign = (units) => {
    const side = [[], []], load = [0, 0];
    for (const u of [...units].sort((a, b) => weight(b) - weight(a) || a[0] - b[0])) {
      const k = load[0] < load[1] ? 0 : 1;   // ties go right, where a reader of a left-to-right page looks first
      side[k].push(...u);
      load[k] += weight(u);
    }
    return { left: side[0].sort((a, b) => a - b).map((i) => frames[i]), right: side[1].sort((a, b) => a - b).map((i) => frames[i]), load };
  };
  let r = assign([...groups.values()]);
  if (Math.max(...r.load) > SIDE_SKEW * (r.load[0] + r.load[1])) r = assign(frames.map((_, i) => [i]));
  return { left: r.left, right: r.right };
}

// The screen a map is fitted to when choosing its layout: the canvas of a 1440 x 900 laptop window, less the toolbar
// and the shapes panel (measured, 2026-12-01). A layout reads better the larger it shows when fitted to it.
const FIT_SCREEN = { w: 1160, h: 810 };
const fitScale = (cells) => {
  const els = cells.filter((c) => c.position && c.size);
  const w = Math.max(...els.map((c) => c.position.x + c.size.width)) - Math.min(...els.map((c) => c.position.x));
  const h = Math.max(...els.map((c) => c.position.y + c.size.height)) - Math.min(...els.map((c) => c.position.y));
  return Math.min(FIT_SCREEN.w / w, FIT_SCREEN.h / h);
};

/**
 * The model -> { diagram, stats }. `only`: the agent names to draw (all when omitted). `layout`: 'rows' (the agent on
 * the left, its topics in one column, the targets right of them), 'sides' (splitSides), or 'auto' (the default: the
 * one that shows larger fitted to a laptop's canvas - sides from about six topics, measured on FinallyDev's Bo agent:
 * 8 topics fit at 26% as rows, 45% as sides). Agents stack top to bottom; a target is drawn once, so a flow two agents
 * call is one box with both callers.
 */
export function buildAgentDiagram(model, opts = {}) {
  if (!opts.layout || opts.layout === 'auto') {
    const rows = buildAgentDiagram(model, { ...opts, layout: 'rows' });
    const sides = buildAgentDiagram(model, { ...opts, layout: 'sides' });
    return fitScale(sides.diagram.graph.cells) > fitScale(rows.diagram.graph.cells) ? sides : rows;
  }
  return buildLayout(model, opts);
}

function buildLayout(model, { appVersion = '', title = null, only = null, layout = 'rows' } = {}) {
  const agents = model.agents.filter((a) => !only || only.includes(a.name));
  if (!agents.length) throw new Error('No agent to draw.');
  const cells = [];
  const links = [];
  const targets = new Map();   // key -> { id, type, target, users: [{ id, cy, x }] }
  let n = 0;
  const nextId = (p) => `${p}-${++n}`;
  let topicCount = 0, actionCount = 0, standard = 0, idTargets = 0, unresolvedTopics = 0, unresolvedActions = 0, instructionCount = 0, described = 0;
  const keyOf = (a) => `${a.targetType}|${a.target}`;
  const callsTarget = (a) => !a.unresolved && !typeOf(a.targetType).standard && !!a.target;

  // Pass 1: each agent's frames - agent-level actions first, in a frame of their own, then the topics in their order -
  // with their heights and the custom targets they call, and the side each goes on.
  const blocks = agents.map((agent) => {
    const frames = [];
    if (agent.actions.length) frames.push({ label: 'Agent actions', text: 'Actions the agent calls outside any topic.', actions: agent.actions, color: AGENT_COLOR, icon: 'agent_astro', agentLevel: true });
    for (const t of agent.topics) {
      frames.push({ label: t.label, text: t.unresolved ? 'A topic from the asset library: paste its .genAiPlugin file after this one to see its actions.' : topicText(t),
        lead: flat(t.description) || flat(t.scope), instructions: t.instructions?.length || 0,
        actions: t.actions, color: t.global ? GLOBAL_TOPIC_COLOR : TOPIC_COLOR, icon: t.global ? 'topic2' : 'topic', global: !!t.global });
      if (t.unresolved) unresolvedTopics++;
      instructionCount += t.instructions?.length || 0;
    }
    for (const f of frames) {
      // The text shows up to four lines of 11 px under the header (about 50 characters a line at this width), from its
      // first paragraph; the first action starts 24 px below them, never higher than the 88 px the frame rules ask for.
      const visible = (f.lead || f.text || '').split('\n')[0];
      const textLines = f.text ? Math.min(4, Math.max(1, Math.ceil(visible.length / 50))) : 0;
      f.top = Math.max(88, 50 + textLines * 14 + 24);
      const stack = f.actions.reduce((sum, a) => sum + actionHeight(a) + ACTION_GAP, 0);
      f.h = Math.max(f.top + (f.actions.length ? stack - ACTION_GAP : 0) + PAD, f.top + 24);
      f.keys = new Set(f.actions.filter(callsTarget).map(keyOf));
    }
    return { agent, frames, sides: layout === 'sides' && frames.length > 1 ? splitSides(frames) : { left: [], right: frames } };
  });

  // The columns, left to right: a side's targets only where that side calls one, its topics only where it has any.
  const anyLeft = blocks.some((b) => b.sides.left.length);
  const leftTargets = blocks.some((b) => b.sides.left.some((f) => f.keys.size));
  let cx = AGENT_X;
  const L_TARGET_X = cx; if (leftTargets) cx += TARGET_W + 200;
  const L_TOPIC_X = cx; if (anyLeft) cx += TOPIC_W + 160;
  const MID_X = cx; cx += AGENT_W + 160;
  const R_TOPIC_X = cx; cx += TOPIC_W + 200;
  const R_TARGET_X = cx;

  // Pass 2: the frames, their actions, and the agent between its sides.
  let y = 40;
  for (const { agent, frames, sides } of blocks) {
    const blockTop = y;
    let bottom = blockTop + AGENT_H;
    // Each frame's place, its side's column stacked from the top; the cells are then written in TOPIC order, whatever
    // side a topic is on, so the Table view and every reader of the cell order keep the agent's order.
    for (const [side, list] of [['left', sides.left], ['right', sides.right]]) {
      let fy = blockTop;
      for (const f of list) { f.side = side; f.x = side === 'left' ? L_TOPIC_X : R_TOPIC_X; f.y = fy; fy += f.h + TOPIC_GAP; }
      bottom = Math.max(bottom, fy - TOPIC_GAP);
    }
    const placed = [];   // [frameId, side]
    {
      for (const f of frames) {
        const side = f.side, fx = f.x, fy = f.y;
        const fid = nextId('topic');
        placed.push([fid, side]);
        const frame = {
          id: fid, type: 'sf.Container', position: { x: fx, y: fy }, size: { width: TOPIC_W, height: f.h }, z: 1000,
          manualSize: true, embeds: [],
          attrs: {
            accent: { fill: f.color }, accentFill: { fill: f.color },
            headerIcon: { href: iconHref(f.icon) },
            headerLabel: { text: f.label },
            ...(f.text ? { headerSubtitle: { text: f.text } } : {}),
          },
          // The instruction count as a header pill: the instructions themselves are in the frame's description.
          ...(f.instructions ? { tags: [`${f.instructions} instruction${f.instructions === 1 ? '' : 's'}`] } : {}),
        };
        cells.push(frame);
        if (!f.agentLevel) topicCount++;
        let ay = fy + f.top;
        for (const a of f.actions) {
          const ty = typeOf(a.targetType);
          const aid = nextId('action');
          const ah = actionHeight(a);
          const sub = [a.confirm ? 'Asks the user to confirm first.' : '', flat(a.description)].filter(Boolean).join(' ');
          if (a.description) described++;
          const cell = node(aid, fx + PAD, ay, ACTION_W, ah, a.label, ty.icon, sub ? { subtitle: sub } : {});
          const cy = ay + ah / 2;
          ay += ah + ACTION_GAP;
          cell.parent = fid;
          frame.embeds.push(aid);
          cells.push(cell);
          actionCount++;
          if (a.unresolved) { unresolvedActions++; continue; }
          if (!callsTarget(a)) { standard++; continue; }
          const key = keyOf(a);
          if (!targets.has(key)) targets.set(key, { id: nextId('target'), type: a.targetType, target: a.target, users: [], side });
          targets.get(key).users.push({ id: aid, cy, side });
        }
      }
    }
    const aid = nextId('agent');
    // The description, else the API name: versions of one agent share a label, and the name carries the version.
    const desc = flat(agent.description);
    cells.push(node(aid, MID_X, Math.round((blockTop + bottom) / 2 - AGENT_H / 2), AGENT_W, AGENT_H, agent.label, 'agent_astro', {
      fill: AGENT_COLOR, labelFill: '#FFFFFF', subtitle: desc || (agent.name !== agent.label ? agent.name : 'Agentforce agent'),
    }));
    for (const [fid, side] of placed) links.push(side === 'left' ? link(nextId('link'), aid, fid, 'port-left', 'port-right') : link(nextId('link'), aid, fid));
    y = bottom + AGENT_GAP;
  }

  // Targets: one box each in its side's outer column (the side of its first caller), as near that caller's height as
  // the boxes above it allow, so most lines run level. A caller on the other side reaches across the agent.
  const free = { left: 40, right: 40 };
  const order = [...targets.values()].sort((a, b) => a.users[0].cy - b.users[0].cy);
  for (const t of order) {
    const ty = typeOf(t.type);
    const id = isRecordId(t.target);
    if (id) idTargets++;
    const tx = t.side === 'left' ? L_TARGET_X : R_TARGET_X;
    const ty0 = Math.max(free[t.side], Math.round(t.users[0].cy - TARGET_H / 2));
    free[t.side] = ty0 + TARGET_H + TARGET_GAP;
    // A query names a custom target by its record id: the box says what it is and gives the id under it.
    cells.push(node(t.id, tx, ty0, TARGET_W, TARGET_H, id ? ty.label : t.target, ty.icon, {
      fill: ty.color, labelFill: '#FFFFFF', subtitle: id ? `${t.target} (record id)` : ty.label,
    }));
    for (const u of t.users) {
      const leftward = t.side === 'left' && u.side === 'left';
      links.push(leftward ? link(nextId('link'), u.id, t.id, 'port-left', 'port-right') : link(nextId('link'), u.id, t.id));
    }
  }

  const one = agents.length === 1 ? agents[0] : null;
  return {
    diagram: {
      version: 1, appVersion, title: title || (one ? `${one.label} - Agent Map` : 'Agentforce Agents'),
      diagramType: 'architecture',
      graph: { cells: [...cells, ...links] },
    },
    stats: {
      agents: agents.length, topics: topicCount, actions: actionCount, targets: targets.size, standard,
      idTargets, unresolvedTopics, unresolvedActions, skipped: model.skipped || 0, links: links.length, named: !!model.named,
      instructions: instructionCount, described, failed: (model.failed || []).map((f) => f.ref),
    },
  };
}
