// agent-import.js - the Load dialog's AGENTFORCE route (1.29.0): an agent query result or one agent's metadata file,
// pasted, picked in the File tab or dropped, becomes an Architecture diagram: the agent, its topics with their actions,
// and what each action calls (agent-convert.js, shared with the Claude plugin's CLI).
//
// A query holds every agent in the org, so when it holds more than one, Load asks which to draw (all ticked for a
// handful, none for a whole org). A metadata file is one agent, drawn whole.
import { AGENT_QUERY, APEX_NAMES_QUERY, FLOW_NAMES_QUERY, AGENT_COMPOSITE_PATH, agentCompositeRequest, looksLikeAgentQueryJson as looksLikeQuery, looksLikeAgentXml, agentRecordSets, agentsFromRecords, agentsFromXml, splitJsonDocuments, summarizeAgents, buildAgentDiagram } from './agent-convert.js?v=1.29.0';
import { stripHttpPreamble } from './flow-xml.js?v=1.29.0';
import { loadJSONText } from './json-pipeline.js?v=1.29.0';
import { pctx } from './context.js?v=1.29.0';
import { showToast, buildModal } from '../feedback.js?v=1.29.0';
import { escHtml } from '../util.js?v=1.29.0';

/** The queries the Load dialog's format card quotes: the agents, then the two name lists that turn ids into names. */
export const AGENT_QUERY_EXAMPLE = AGENT_QUERY;
export const AGENT_NAME_QUERIES = [APEX_NAMES_QUERY, FLOW_NAMES_QUERY];
/** The one-request route: the composite path, and its body as the text the card's Copy button copies. */
export const AGENT_COMPOSITE = { path: AGENT_COMPOSITE_PATH, body: () => JSON.stringify(agentCompositeRequest(), null, 2) };

export const looksLikeAgentJson = (text) => {
  const t = stripHttpPreamble(String(text || ''));
  return looksLikeQuery(t) || looksLikeAgentXml(t);
};
function readModel(text) {
  const t = stripHttpPreamble(String(text || ''));
  if (looksLikeAgentXml(t)) return agentsFromXml(t);
  // The composite response, or the queries pasted one after another (the actions, the topics, their instructions,
  // the Apex class and flow name lists), in any order.
  const sets = agentRecordSets(splitJsonDocuments(t));
  if (!sets) throw new Error('That is not an agent query result.');
  return agentsFromRecords(sets);
}

/** What a paste holds, for the Paste pane's detected line: { agents, topics, actions } or { error }. */
export function describeAgentPayload(text) {
  try {
    const s = summarizeAgents(readModel(text));
    if (!s.length) return { error: 'No agent in that payload: every action in it belongs to no agent.' };
    return { agents: s.length, topics: s.reduce((n, a) => n + a.topics, 0), actions: s.reduce((n, a) => n + a.actions, 0), label: s.length === 1 ? s[0].label : null };
  } catch (e) { return { error: e.message || 'Could not read those agents.' }; }
}

/** Ask which agents to draw. Resolves the picked names, or null when the user cancels. */
function chooseAgents(summary) {
  return new Promise((resolve) => {
    let picked = null;
    const preset = summary.length <= 6;
    // Versions of one agent share a label (FinallyDev: "Bo Agent" twice, "Bo by Booksy" twice): a repeated label also
    // shows the API name, which carries the version.
    const seen = new Map();
    for (const a of summary) seen.set(a.label, (seen.get(a.label) || 0) + 1);
    const row = (a) => `<label class="df-dmo-pick__row" data-find="${escHtml(`${a.label} ${a.name}`.toLowerCase())}">
        <input type="checkbox" value="${escHtml(a.name)}"${preset ? ' checked' : ''}>
        <span class="df-dmo-pick__label">${escHtml(a.label)}</span>
        <span class="df-dmo-pick__api">${seen.get(a.label) > 1 ? `${escHtml(a.name)} · ` : ''}${a.topics} topic${a.topics === 1 ? '' : 's'}</span>
        <span class="df-dmo-pick__n">${a.actions}</span>
      </label>`;
    const { body, footer, close } = buildModal({
      title: 'Import Agentforce agents', className: 'df-objects-budget df-dmo-pick df-agent-pick', zIndex: 10010, width: '480px',
      bodyHtml: `<p class="df-objects-budget__intro">${summary.length} agents. Pick the agents to draw: each becomes its topics, their actions, and what the actions call.</p>`
        + '<div class="df-dmo-pick__tools"><input type="search" class="df-dmo-pick__filter" placeholder="Filter by name" aria-label="Filter agents"></div>'
        + `<div class="df-dmo-pick__list" role="group" aria-label="Agents to draw">${summary.map(row).join('')}</div>`
        + '<p class="df-dmo-pick__picked" aria-live="polite"></p>',
      footerHtml: '<button class="df-modal__btn df-objects-budget__cancel">Cancel</button>'
        + '<button class="df-modal__btn df-modal__btn--primary df-objects-budget__ok">Import</button>',
      onClose: () => resolve(picked),
    });
    const ok = footer.querySelector('.df-objects-budget__ok');
    const boxes = [...body.querySelectorAll('.df-dmo-pick__row input')];
    const names = () => boxes.filter((b) => b.checked).map((b) => b.value);
    const sync = () => {
      const now = names();
      ok.disabled = !now.length;
      body.querySelector('.df-dmo-pick__picked').textContent = now.length ? `${now.length} picked` : 'Tick at least one agent.';
    };
    boxes.forEach((b) => b.addEventListener('change', sync));
    body.querySelector('.df-dmo-pick__filter').addEventListener('input', (e) => {
      const q = e.target.value.trim().toLowerCase();
      body.querySelectorAll('.df-dmo-pick__row').forEach((r) => { r.hidden = !!q && !r.dataset.find.includes(q); });
    });
    ok.addEventListener('click', () => { picked = names(); close(); });
    footer.querySelector('.df-objects-budget__cancel').addEventListener('click', () => close());
    sync();
    body.querySelector('.df-dmo-pick__filter').focus();
  });
}

/** Import agents as a new Architecture tab. `only` skips the picker (tests, and callers that know). Returns true when a
 *  tab opened. */
export async function loadAgentMap(text, name, { only } = {}) {
  let model;
  try { model = readModel(text); }
  catch (e) { showToast(e.message || 'Could not read those agents.', 'error'); return false; }
  const summary = summarizeAgents(model);
  if (!summary.length) { showToast('No agent in that payload: every action in it belongs to no agent.', 'error'); return false; }
  let pick = only || null;
  if (!pick && summary.length > 1) {
    pick = await chooseAgents(summary);
    if (!pick) return false;
  }
  let diagram, stats;
  try { ({ diagram, stats } = buildAgentDiagram(model, { appVersion: pctx.appVersion, title: name || null, only: pick })); }
  catch (e) { showToast(e.message || 'Could not draw those agents.', 'error'); return false; }
  const ok = await loadJSONText(JSON.stringify(diagram), diagram.title);
  if (!ok) return false;
  const notes = [];
  if (stats.idTargets) {
    notes.push(stats.named
      ? `${stats.idTargets} target${stats.idTargets === 1 ? ' shows' : 's show'} by record id: prompt templates cannot be listed by a query.`
      : `${stats.idTargets} custom target${stats.idTargets === 1 ? ' shows' : 's show'} by record id, as the query returns them. Paste the Apex class and flow lists after it to name them: the Load card has both queries.`);
  }
  if (stats.unresolvedTopics) notes.push(`${stats.unresolvedTopics} topic${stats.unresolvedTopics === 1 ? ' comes' : 's come'} from the asset library: paste its .genAiPlugin file after the agent's to see its actions.`);
  if (stats.failed?.length) notes.push(`The ${stats.failed.join(' and ')} quer${stats.failed.length === 1 ? 'y' : 'ies'} of the request failed, so ${stats.failed.length === 1 ? 'its part is' : 'their parts are'} missing. The org may be on an API version before 65.0.`);
  if (stats.skipped) notes.push(`${stats.skipped} action${stats.skipped === 1 ? ' belongs' : 's belong'} to no agent and ${stats.skipped === 1 ? 'is' : 'are'} not drawn.`);
  showToast(`${stats.agents} agent${stats.agents === 1 ? '' : 's'}, ${stats.topics} topic${stats.topics === 1 ? '' : 's'}, ${stats.actions} action${stats.actions === 1 ? '' : 's'}`
    + (stats.instructions ? `, ${stats.instructions} instruction${stats.instructions === 1 ? '' : 's'}` : '') + ', '
    + `${stats.targets} target${stats.targets === 1 ? '' : 's'} (${stats.standard} standard action${stats.standard === 1 ? '' : 's'} have none).`
    + (notes.length ? `\n${notes.join('\n')}` : ''), 'success', { duration: notes.length ? 9000 : 6000, multiline: !!notes.length });
  return true;
}
