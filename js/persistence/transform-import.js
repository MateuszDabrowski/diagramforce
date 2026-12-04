// transform-import.js - the Load dialog's Data 360 TRANSFORM route (1.28.2): the GET response of one batch data
// transform (`/ssot/data-transforms/<name>`), pasted, picked in the File tab or dropped, becomes a Flow diagram with a
// card per transform node, laid out as on the transform canvas.
//
// The translation is transform-convert.js, shared with the Claude plugin's CLI. Nothing to ask: a transform is drawn
// whole, so this module only reads the paste, says what it holds, and toasts what was drawn.
import { looksLikeDataTransformJson, describeDataTransform, transformToDiagram } from './transform-convert.js?v=1.29.2';
import { stripHttpPreamble } from './flow-xml.js?v=1.29.2';
import { loadJSONText } from './json-pipeline.js?v=1.29.2';
import { pctx } from './context.js?v=1.29.2';
import { showToast } from '../feedback.js?v=1.29.2';

/** The request the Load dialog's format card quotes. */
export const TRANSFORM_REQUEST_EXAMPLE = '/services/data/v64.0/ssot/data-transforms/<name>';

export const looksLikeTransformJson = (text) => looksLikeDataTransformJson(stripHttpPreamble(String(text || '')));
const readDoc = (text) => JSON.parse(stripHttpPreamble(String(text || '')));

/** What a pasted transform holds, for the Paste pane's detected line. `{ error }` when it cannot be drawn. */
export function describeTransformJson(text) {
  try { return describeDataTransform(readDoc(text)); } catch (e) { return { error: e.message || 'Could not read that data transform.' }; }
}

/** Import a data transform as a new Flow tab. Returns true when a tab opened. */
export async function loadDataTransform(text, name) {
  let diagram, stats;
  try { ({ diagram, stats } = transformToDiagram(readDoc(text), { appVersion: pctx.appVersion, title: name || undefined })); }
  catch (e) { showToast(e.message || 'Could not draw that data transform.', 'error'); return false; }
  const ok = await loadJSONText(JSON.stringify(diagram), diagram.title);
  if (!ok) return false;
  // A definition saved without its canvas (made through the API) has no layout of its own: say so, because the
  // columns are then worked out from the order of the steps, not taken from what the author arranged.
  const note = stats.canvas ? '' : '\nIt has no canvas layout, so the steps are laid out by order.';
  showToast(`${stats.cards} step${stats.cards === 1 ? '' : 's'}, ${stats.links} connector${stats.links === 1 ? '' : 's'}, `
    + `${stats.inputs} input${stats.inputs === 1 ? '' : 's'}, ${stats.outputs} output${stats.outputs === 1 ? '' : 's'}.${note}`,
  'success', { duration: 7000, multiline: !!note });
  return true;
}
