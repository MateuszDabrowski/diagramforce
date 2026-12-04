// context-import.js - the Load dialog's Salesforce CONTEXT DEFINITION route (1.28.0): the GET response of one definition
// (`/connect/context-definitions/<DeveloperName>`), pasted, picked in the File tab or dropped, becomes a Data Mapping
// diagram: the mapped sObjects in the Source layer, the context nodes in a "Context Definition" layer, a connector per
// attribute mapping and each attribute's tags in its type column.
//
// The translation is context-convert.js, shared with the Claude plugin's CLI; the drawing is mapping-convert.js, the
// Data Cloud mappings drawer, given the two layers through its `stageOf` / `stages` options. What is this module's own:
// asking WHICH mappings to draw. One definition can carry many (14 on the Madrid SDO's SalesTransactionContext: Quote,
// Order, Asset, Sales Agreement, ...), and several at once is the point when one attribute is fed from several objects
// (a LinkedIn request: "each can have multiple mappings to several source objects/fields").
import { looksLikeContextDefinitionJson, describeContextDefinition, contextMaps, defaultContextMapping } from './context-convert.js?v=1.29.2';
import { buildDiagram as buildMappingDiagram } from './mapping-convert.js?v=1.29.2';
import { DF_COLORS } from './diagram-palette.js?v=1.29.2';
import { stripHttpPreamble } from './flow-xml.js?v=1.29.2';
import { loadJSONText } from './json-pipeline.js?v=1.29.2';
import { pctx } from './context.js?v=1.29.2';
import { showToast, buildModal } from '../feedback.js?v=1.29.2';
import { escHtml } from '../util.js?v=1.29.2';

/** The request the Load dialog's format card quotes. */
export const CONTEXT_REQUEST_EXAMPLE = '/services/data/v64.0/connect/context-definitions/SalesTransactionContext__stdctx';

export const looksLikeContextJson = (text) => looksLikeContextDefinitionJson(stripHttpPreamble(String(text || '')));
const readDoc = (text) => JSON.parse(stripHttpPreamble(String(text || '')));

/** What a pasted definition holds, for the Paste pane's detected line and the dialog. Null when unreadable. */
export function describeContextJson(text) {
  try { return describeContextDefinition(readDoc(text)); } catch { return null; }
}

/** Ask which mappings to draw. Resolves an array of mapping names, or null when the user cancels. */
export function chooseContextMappings(desc) {
  return new Promise((resolve) => {
    let picked = null;
    const preset = defaultContextMapping(desc);
    const row = (m) => {
      const what = m.rows
        ? `${m.objects.length} object${m.objects.length === 1 ? '' : 's'} into ${m.nodes} node${m.nodes === 1 ? '' : 's'}, ${m.rows} attribute${m.rows === 1 ? '' : 's'}`
        : 'maps no attributes';
      return `<label class="df-objects-budget__opt${m.rows ? '' : ' is-empty'}">
          <input type="checkbox" value="${escHtml(m.name)}"${m.name === preset ? ' checked' : ''}${m.rows ? '' : ' disabled'}>
          <span class="df-objects-budget__text">
            <span class="df-objects-budget__label">${escHtml(m.name)}${m.isDefault ? ' <span class="df-objects-budget__count">default</span>' : ''}</span>
            <span class="df-objects-budget__hint">${escHtml(what)}${m.rows && m.objects.length <= 4 ? `: ${escHtml(m.objects.join(', '))}` : ''}</span>
          </span>
        </label>`;
    };
    // Mappings that draw something first, then the empty ones, so the useful choices sit at the top of a long list.
    const ordered = [...desc.mappings.filter((m) => m.rows), ...desc.mappings.filter((m) => !m.rows)];
    const { body, footer, close } = buildModal({
      title: 'Import a context definition',
      className: 'df-objects-budget df-context-mappings',
      zIndex: 10010,
      width: '480px',
      bodyHtml: `<p class="df-objects-budget__intro">${escHtml(desc.name)}: ${desc.nodes} nodes, ${desc.attributes} attributes. `
        + 'Which mappings should the diagram show? Pick several to see every object that feeds an attribute.</p>'
        + `<div class="df-objects-budget__opts df-context-mappings__list" role="group" aria-label="Mappings to draw">${ordered.map(row).join('')}</div>`,
      footerHtml: '<button class="df-modal__btn df-objects-budget__cancel">Cancel</button>'
        + '<button class="df-modal__btn df-modal__btn--primary df-objects-budget__ok">Import</button>',
      onClose: () => resolve(picked),
    });
    const ok = footer.querySelector('.df-objects-budget__ok');
    const boxes = [...body.querySelectorAll('input[type="checkbox"]')];
    const sync = () => { ok.disabled = !boxes.some((b) => b.checked); };
    boxes.forEach((b) => b.addEventListener('change', sync));
    sync();
    ok.addEventListener('click', () => { picked = boxes.filter((b) => b.checked).map((b) => b.value); close(); });
    footer.querySelector('.df-objects-budget__cancel').addEventListener('click', () => close());
    boxes.find((b) => b.checked)?.focus();
  });
}

/** Import a context definition as a new Data Mapping tab. Asks which mappings unless `mappings` is given. */
export async function loadContextDefinition(text, name, { mappings } = {}) {
  let doc, desc;
  try { doc = readDoc(text); desc = describeContextDefinition(doc); }
  catch (e) { showToast(e.message || 'Could not read that context definition.', 'error'); return false; }
  if (!desc.mappings.some((m) => m.rows)) {
    showToast(`${desc.name} has no mapping that maps an attribute to a field, so there is nothing to draw.`, 'warning');
    return false;
  }
  const chosen = (Array.isArray(mappings) && mappings.length) ? mappings : await chooseContextMappings(desc);
  if (!chosen || !chosen.length) return false;
  let diagram, cm;
  try {
    cm = contextMaps(doc, { mappings: chosen });
    ({ diagram } = buildMappingDiagram(cm.maps, {
      title: name || cm.title, appVersion: pctx.appVersion, fieldTypes: cm.fieldTypes,
      stageOf: (n) => (cm.contextNames.has(n) ? 'context' : 'source'),
      stages: [{ key: 'context', label: 'Context Definition', color: DF_COLORS.purple, generic: true }],
    }));
  } catch (e) { showToast(e.message || 'Could not draw that context definition.', 'error'); return false; }
  const ok = await loadJSONText(JSON.stringify(diagram), diagram.title);
  if (!ok) return false;
  const s = cm.stats;
  showToast(`${s.objects} object${s.objects === 1 ? '' : 's'} into ${s.nodes} context node${s.nodes === 1 ? '' : 's'}, `
    + `${s.rows} attribute mapping${s.rows === 1 ? '' : 's'}, from ${s.mappings} mapping${s.mappings === 1 ? '' : 's'}.`, 'success', { duration: 7000 });
  return true;
}
