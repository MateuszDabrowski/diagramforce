// Process-diagram property renderers (CLEANUP S2, slice 11) — the BPMN family (renderBpmnEvent/Task/Gateway/
// Subprocess/Loop/Pool/DataObjectProps) + the Flowchart renderFlowShapeProps (shared by every sf.Flow* shape).
// Build via widgets + finishStandardProps (render-core), reading graph + the panel DOM refs via prctx; never imports
// the facade. The showProperties() dispatch imports the eight back.
import * as history from '../history.js?v=1.30.2';
import { prctx } from './context.js?v=1.30.2';
import { contrastTextColor } from '../components.js?v=1.30.2';
import { BPMN_EVENT_STYLE, BPMN_GATEWAY_GLYPH, DECISION_SHAPES } from '../persistence/diagram-schema.js?v=1.30.2';
import { finishStandardProps } from './render-core.js?v=1.30.2';
import { addColor, addNumber, addSegmented, addSelect, addText, section } from './widgets.js?v=1.30.2';

export function renderBpmnEventProps(cell) {
  // Content
  const content = section(prctx.bodyEl, 'Content');
  addText(content, 'Label', cell.attr('label/text'), v => {
    cell.attr('label/text', v);
    prctx.titleEl.textContent = v || '';
  });
  addSelect(content, 'Type', cell.get('eventType') || 'start', [
    { value: 'start',        label: 'Start' },
    { value: 'intermediate', label: 'Intermediate' },
    { value: 'end',          label: 'End' },
  ], v => {
    cell.set('eventType', v);
    // Apply the per-type look used at creation time - ONE table (BPMN_EVENT_STYLE, diagram-schema.js) with the
    // sf.BpmnEvent stencil in js/components.js and the loader: dropping an intermediate event and switching an
    // existing one to intermediate are two paths to one look. The ring colours moved off #F6B355 (1.75:1 on the
    // light canvas) and #4FAE7B (2.62:1) for the reason written out in the stencil.
    for (const [path, value] of Object.entries(BPMN_EVENT_STYLE[v] || BPMN_EVENT_STYLE.start)) cell.attr(path, value);
  });

  // Appearance
  const appearance = section(prctx.bodyEl, 'Appearance');
  addColor(appearance, 'Fill',   cell.attr('body/fill'),   v => {
    cell.attr('body/fill', v);
    const tc = contrastTextColor(v);
    if (tc) cell.attr('label/fill', tc);
  });
  addColor(appearance, 'Border', cell.attr('body/stroke'), v => {
    cell.attr('body/stroke', v);
    cell.attr('innerRing/stroke', cell.get('eventType') === 'intermediate' ? v : 'none');
    cell.attr('icon/fill', v);
  });

  finishStandardProps(cell, { sizeMode: 'square', squareLabel: 'Diameter', applySize: true });
}

export function renderBpmnTaskProps(cell) {
  // Content
  const content = section(prctx.bodyEl, 'Content');
  addText(content, 'Label', cell.attr('label/text'), v => {
    cell.attr('label/text', v);
    prctx.titleEl.textContent = v || '';
  });
  // Appearance
  const appearance = section(prctx.bodyEl, 'Appearance');
  addColor(appearance, 'Fill',        cell.attr('body/fill'),   v => {
    cell.attr('body/fill', v);
    const tc = contrastTextColor(v);
    if (tc) cell.attr('label/fill', tc);
  });
  addColor(appearance, 'Border',      cell.attr('body/stroke'), v => cell.attr('body/stroke', v));
  addColor(appearance, 'Label color', cell.attr('label/fill'),  v => cell.attr('label/fill', v));
  addNumber(appearance, 'Corner radius', cell.attr('body/rx') ?? 8,
    v => { history.startBatch(); try { cell.attr('body/rx', v); cell.attr('body/ry', v); } finally { history.endBatch(); } }, { min: 0 });

  finishStandardProps(cell, { sizeMode: 'pair', autoSize: true, applySize: true });
}

export function renderBpmnGatewayProps(cell) {
  // Content
  const content = section(prctx.bodyEl, 'Content');
  addText(content, 'Label', cell.attr('label/text'), v => {
    cell.attr('label/text', v);
    prctx.titleEl.textContent = v || '';
  });
  addSelect(content, 'Type', cell.get('gatewayType') || 'exclusive', [
    { value: 'exclusive', label: 'Exclusive (XOR)' },
    { value: 'parallel',  label: 'Parallel (AND)' },
    { value: 'inclusive',  label: 'Inclusive (OR)' },
    { value: 'event',     label: 'Event-based' },
  ], v => {
    cell.set('gatewayType', v);
    cell.attr('marker/text', BPMN_GATEWAY_GLYPH[v] ?? BPMN_GATEWAY_GLYPH.exclusive);
  });

  // Appearance
  const appearance = section(prctx.bodyEl, 'Appearance');
  addColor(appearance, 'Fill',   cell.attr('body/fill'),   v => cell.attr('body/fill', v));
  addColor(appearance, 'Border', cell.attr('body/stroke'), v => cell.attr('body/stroke', v));

  finishStandardProps(cell, { sizeMode: 'square', squareLabel: 'Size', applySize: true });
}

export function renderBpmnSubprocessProps(cell) {
  // Content
  const content = section(prctx.bodyEl, 'Content');
  addText(content, 'Label', cell.attr('label/text'), v => {
    cell.attr('label/text', v);
    prctx.titleEl.textContent = v || '';
  });

  // Appearance
  const appearance = section(prctx.bodyEl, 'Appearance');
  addColor(appearance, 'Fill',   cell.attr('body/fill'),   v => cell.attr('body/fill', v));
  addColor(appearance, 'Border', cell.attr('body/stroke'), v => cell.attr('body/stroke', v));

  finishStandardProps(cell, { sizeMode: 'pair', autoSize: true, applySize: true });
}

export function renderBpmnLoopProps(cell) {
  // Content
  const content = section(prctx.bodyEl, 'Content');
  addText(content, 'Label', cell.attr('label/text'), v => {
    cell.attr('label/text', v);
    prctx.titleEl.textContent = v || '';
  });

  // Appearance
  const appearance = section(prctx.bodyEl, 'Appearance');
  addColor(appearance, 'Fill',   cell.attr('body/fill'),   v => cell.attr('body/fill', v));
  addColor(appearance, 'Border', cell.attr('body/stroke'), v => cell.attr('body/stroke', v));

  finishStandardProps(cell, { sizeMode: 'pair', autoSize: true, applySize: true });
}

export function renderBpmnPoolProps(cell) {
  // Content
  const content = section(prctx.bodyEl, 'Content');
  addText(content, 'Label', cell.attr('label/text'), v => {
    cell.attr('label/text', v);
    prctx.titleEl.textContent = v || '';
  });

  // Appearance — canonical: Fill → sub-element fills → Border → typography
  const appearance = section(prctx.bodyEl, 'Appearance');
  addColor(appearance, 'Fill',        cell.attr('body/fill'),   v => cell.attr('body/fill', v));
  addColor(appearance, 'Header fill', cell.attr('header/fill'), v => cell.attr('header/fill', v));
  addColor(appearance, 'Border',      cell.attr('body/stroke'), v => cell.attr('body/stroke', v));
  addColor(appearance, 'Label color', cell.attr('label/fill'),  v => cell.attr('label/fill', v));

  finishStandardProps(cell, { sizeMode: 'pair', applySize: true });
}

export function renderBpmnDataObjectProps(cell) {
  // Content
  const content = section(prctx.bodyEl, 'Content');
  addText(content, 'Label', cell.attr('label/text'), v => {
    cell.attr('label/text', v);
    prctx.titleEl.textContent = v || '';
  });

  // Appearance
  const appearance = section(prctx.bodyEl, 'Appearance');
  addColor(appearance, 'Fill',   cell.attr('body/fill'),   v => cell.attr('body/fill', v));
  addColor(appearance, 'Border', cell.attr('body/stroke'), v => {
    cell.attr('body/stroke', v);
    cell.attr('fold/stroke', v);
  });

  finishStandardProps(cell, { sizeMode: 'pair', applySize: true });
}

export function renderFlowShapeProps(cell) {
  const type = cell.get('type');

  // Content
  const content = section(prctx.bodyEl, 'Content');
  addText(content, 'Label', cell.attr('label/text'), v => {
    cell.attr('label/text', v);
    prctx.titleEl.textContent = v || '';
  });
  // A Decision's outline (1.30.1): the diamond, or a hexagon that holds a long question in far less room. A switch
  // refits the size to the text around the same centre, so the connectors stay where they were. One undo step.
  if (type === 'sf.FlowDecision') {
    const shape = cell.get('decisionShape') === 'hexagon' ? 'hexagon' : 'diamond';
    addSegmented(content, 'Shape', shape, [{ value: 'diamond', label: 'Diamond' }, { value: 'hexagon', label: 'Hexagon' }], (v) => {
      if (v === shape) return;
      history.startBatch();
      try {
        cell.set('decisionShape', v);
        cell.attr({ body: { d: DECISION_SHAPES[v].d }, label: { textWrap: { width: DECISION_SHAPES[v].wrap } } });
        cell.fitToText?.();
      } finally { history.endBatch(); }
      prctx.refresh?.();
    });
  }

  // Appearance
  const appearance = section(prctx.bodyEl, 'Appearance');
  addColor(appearance, 'Fill',        cell.attr('body/fill'),   v => {
    cell.attr('body/fill', v);
    const tc = contrastTextColor(v);
    if (tc) cell.attr('label/fill', tc);
  });
  addColor(appearance, 'Border',      cell.attr('body/stroke'), v => {
    cell.attr('body/stroke', v);
    // Sync internal strokes for compound shapes
    if (type === 'sf.FlowDatabase') cell.attr('top/stroke', v);
    if (type === 'sf.FlowPredefined') {
      cell.attr('lineLeft/stroke', v);
      cell.attr('lineRight/stroke', v);
    }
  });
  addColor(appearance, 'Label color', cell.attr('label/fill'),  v => cell.attr('label/fill', v));

  finishStandardProps(cell, { sizeMode: 'pair', autoSize: true, applySize: true });
}
