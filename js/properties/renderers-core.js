// Core / architecture property renderers (CLEANUP S2, slice 12 - the final renderer family) — renderSimpleNode /
// Container / TextLabel / Pill / Legend / Table / Line / LinkElement / Note / Image / Zone / TaskGroup /
// DataObject / AnnotationProps. These cover the Architecture + Data Model shapes plus the shared df.* shapes. Build
// via widgets + finishStandardProps (render-core), the convert helpers (SimpleNode<->Container/Icon buttons),
// renderFieldEditor (field-editor, the DataObject field list), startImageAddFlow (image-component), reading graph +
// the panel DOM refs + the showProperties dispatch + the df.Table openTableEditorModal overlay via prctx; never
// imports the facade. The showProperties() dispatch imports all 14 render*Props back.
import { borderForFill, borderFollowsFill } from '../util.js?v=1.30.2';
import * as history from '../history.js?v=1.30.2';
import { isComment, commentHeader, setResolved, detach as detachComment, rememberAuthor, replyHeader, editReply, deleteReply } from '../comments.js?v=1.30.2';
import * as commentsList from '../comments-list.js?v=1.30.2';
import { prctx } from './context.js?v=1.30.2';
import { updateContainerHeaderLayout, updateDataObjectHeaderLayout, updateNoteIconLayout, updateSimpleNodeLayout } from '../canvas.js?v=1.30.2';
import { SVG as COMPONENT_SVG, contrastTextColor, getStencilSvgDataUri, resizeDataObjectToFit } from '../components.js?v=1.30.2';
import { startImageAddFlow } from '../image-component.js?v=1.30.2';
import { recolorCellIcon } from './color-schema.js?v=1.30.2';
import { DASH_BY_LINE_STYLE, LEGEND_DASH, BRACKET_PATHS, BRACKET_LABEL_X } from '../persistence/diagram-schema.js?v=1.30.2';
import { convertFromIcon, convertToContainer, convertToIcon, convertToNode, convertPlaceholderToNode } from './convert.js?v=1.30.2';
import { renderFieldEditor } from './field-editor.js?v=1.30.2';
import { finishStandardProps } from './render-core.js?v=1.30.2';
import { TABLE_TAB_TYPES, addActionBtn, addAutoSizeBtn, addChipInput, addCloneBtn, addColor, addDeleteBtn, addIconPicker, addNumber, addNumberPair, addOrderButtons, addRaciPicker, addSegmented, addSelect, addText, addTextarea, addToggle, section, showRowsInTable, wireMarkdownShortcuts } from './widgets.js?v=1.30.2';
// Cycle-safe: tabs.js never imports the properties stack (see renderers-flow.js).
import { getActiveTabType } from '../tabs.js?v=1.30.2';

/** df.Placeholder — Label + Description, and deliberately nothing else.
 *  No icon picker and no background colour: the ? glyph and the dashed rule ARE the shape's meaning, and letting
 *  them be edited away leaves a card that looks decided while still being a placeholder. A user who wants a real
 *  node should drop a real node. */
export function renderPlaceholderProps(cell) {
  const content = section(prctx.bodyEl, 'Content');
  addText(content, 'Label', cell.attr('label/text'), (v) => {
    cell.attr('label/text', v);
    updateSimpleNodeLayout(cell);
    prctx.titleEl.textContent = v || '';
  }, cell);
  addTextarea(content, 'Description', cell.attr('subtitle/text'), (v) => {
    cell.attr('subtitle/text', v);
    updateSimpleNodeLayout(cell);   // lift the glyph + label into a header row while there is a description
    // Keep the band hidden while empty - the shape's own _syncSubtitle does this on load; mirror it on edit.
    cell.attr('subtitle/visibility', String(v || '').trim() ? 'visible' : 'hidden');
  });

  // The way OUT. A placeholder is temporary by definition, and deleting it to draw a real node would take every
  // connector with it - so resolving one that was already wired in meant re-drawing the wiring by hand. Convert
  // swaps the cell in place: links, container parent, position, size and selection all survive, one undo step.
  finishStandardProps(cell, {
    sizeMode: 'pair',
    autoSize: true,
    convert: [{ label: 'Convert to Node', onClick: () => convertPlaceholderToNode(cell) }],
  });
}

export function renderSimpleNodeProps(cell) {
  const isIcon = cell.get('iconMode');
  // Content
  const content = section(prctx.bodyEl, 'Content');
  const labelValue = isIcon ? (cell.get('_savedLabel') || '') : cell.attr('label/text');
  const subtitleValue = isIcon ? (cell.get('_savedSubtitle') || '') : cell.attr('subtitle/text');
  addText(content, 'Label', labelValue, v => {
    if (isIcon) {
      cell.set('_savedLabel', v);
    } else {
      cell.attr('label/text', v);
      updateSimpleNodeLayout(cell);
    }
    prctx.titleEl.textContent = v || '';
  }, cell);
  addTextarea(content, 'Description', subtitleValue, v => {
    if (isIcon) {
      cell.set('_savedSubtitle', v);
    } else {
      cell.attr('subtitle/text', v);
      updateSimpleNodeLayout(cell);
    }
  });
  addIconPicker(content, 'Icon', cell.attr('icon/href'), v => { cell.attr('icon/href', v); updateSimpleNodeLayout(cell); },
    () => resolveColor(cell.attr('label/fill')) || getComputedStyle(document.documentElement).getPropertyValue('--node-text').trim() || '#1C1E21');

  // Appearance
  const appearance = section(prctx.bodyEl, 'Appearance');
  addColor(appearance, 'Fill',          cell.attr('body/fill'),   v => {
    const prevFill = cell.attr('body/fill'), prevStroke = cell.attr('body/stroke');
    cell.attr('body/fill', v);
    // The border follows the fill until the user picks one (util.borderForFill, 1.30.0): no rim on a coloured card.
    if (borderFollowsFill(prevStroke, prevFill)) cell.attr('body/stroke', borderForFill(v));
    const tc = contrastTextColor(v);
    if (tc) {
      cell.attr('label/fill', tc);
      cell.attr('subtitle/fill', tc);
      cell.attr('subtitle/opacity', 0.7);
      recolorCellIcon(cell, tc);
    }
  });
  addColor(appearance, 'Border',        cell.attr('body/stroke'), v => cell.attr('body/stroke', v));
  addColor(appearance, 'Label color',   cell.attr('label/fill'),  v => {
    cell.attr('label/fill', v);
    cell.attr('subtitle/fill', v);
    recolorCellIcon(cell, v);
  });
  if (!isIcon) {
    addNumber(appearance, 'Corner radius', cell.attr('body/rx') ?? 8,
      v => { history.startBatch(); try { cell.attr('body/rx', v); cell.attr('body/ry', v); } finally { history.endBatch(); } }, { min: 0 });   // 0 = square corners; one undo step
  }

  // An icon node keeps its bespoke square Size (with the rx/icon attrs) + its 64×64 Auto Size; converts differ by mode.
  finishStandardProps(cell, {
    sizeMode: 'none',
    sizeExtras: (s) => {
      if (isIcon) {
        addNumber(s, 'Size', cell.size().width, v => {
          history.startBatch();   // the resize + six attr writes = one undo step (it was seven - review J2-7)
          try {
            cell.resize(v, v);
            const r = v / 2;
            cell.attr('body/rx', r);
            cell.attr('body/ry', r);
            const pad = Math.round(v * 0.2);
            const iconSz = v - pad * 2;
            cell.attr('icon/x', pad);
            cell.attr('icon/y', pad);
            cell.attr('icon/width', iconSz);
            cell.attr('icon/height', iconSz);
          } finally { history.endBatch(); }
        });
      } else {
        addNumberPair(s,
          'Width', cell.size().width, w => cell.resize(w, cell.size().height),
          'Height', cell.size().height, h => cell.resize(cell.size().width, h));
      }
    },
    autoSize: true,
    applySize: true,
    convert: cell.get('iconMode')
      ? [{ label: 'Convert to Node', onClick: () => convertFromIcon(cell) }]
      : [{ label: 'Convert to Container', onClick: () => convertToContainer(cell) },
         { label: 'Convert to Icon', onClick: () => convertToIcon(cell) }],
  });
}

export function renderContainerProps(cell) {
  // Content
  const content = section(prctx.bodyEl, 'Content');
  addText(content, 'Label', cell.attr('headerLabel/text'), v => {
    cell.attr('headerLabel/text', v);
    prctx.titleEl.textContent = v || '';
  }, cell);
  addTextarea(content, 'Description', cell.attr('headerSubtitle/text'), v => cell.attr('headerSubtitle/text', v));
  addIconPicker(content, 'Icon', cell.attr('headerIcon/href'), v => { cell.attr('headerIcon/href', v); updateContainerHeaderLayout(cell); },
    () => resolveColor(cell.attr('headerLabel/fill')) || '#FFFFFF');
  // Tags + RACI — primarily for the Team variant in Org Chart diagrams, but
  // available on every Container. Empty values render nothing on canvas, so
  // they're invisible until used.
  addChipInput(content, 'Tags', cell.get('tags') || [], v => cell.set('tags', v));
  addRaciPicker(content, 'RACI', cell.get('raci') || {}, v => cell.set('raci', v));

  // Appearance
  const appearance = section(prctx.bodyEl, 'Appearance');
  addColor(appearance, 'Accent',      cell.attr('accent/fill'),     v => {
    cell.attr('accent/fill', v); cell.attr('accentFill/fill', v);
    // The header's title and icon flip with it, as a Node's do with its fill (1.30.0): white on a light header vanished.
    const tc = contrastTextColor(v);
    if (tc) { cell.attr('headerLabel/fill', tc); recolorCellIcon(cell, tc); }
  });
  addColor(appearance, 'Fill',        cell.attr('body/fill'),        v => cell.attr('body/fill', v));
  addColor(appearance, 'Border',      cell.attr('body/stroke'),      v => cell.attr('body/stroke', v));
  addColor(appearance, 'Label color', cell.attr('headerLabel/fill'), v => {
    cell.attr('headerLabel/fill', v);
    recolorCellIcon(cell, v);
  });

  // A Container's Auto Size hugs its embedded children (fitEmbeds) when it has any, else the default size.
  finishStandardProps(cell, {
    sizeMode: 'pair',
    autoSize: true,
    applySize: true,
    convert: [{ label: 'Convert to Node', onClick: () => convertToNode(cell) }],
  });
}

export function renderTextLabelProps(cell) {
  // Content — primary editable text only.
  const content = section(prctx.bodyEl, 'Content');
  const labelInput = addText(content, 'Label', cell.attr('label/text'), v => {
    cell.attr('label/text', v);
    prctx.titleEl.textContent = v || '';
  });
  // CR-6.1: markdown shortcuts (Cmd+B/I/Shift+X/E) + hint below the input.
  wireMarkdownShortcuts(labelInput, content);

  // Appearance — typography styling. Sits in its own section so the panel
  // matches the universal Content / Appearance / Size & Order rhythm.
  const appearance = section(prctx.bodyEl, 'Appearance');
  addColor(appearance, 'Label color', cell.attr('label/fill'), v => cell.attr('label/fill', v));
  // Font size moved to the Size & Order section (item 1) - added generically there for every text shape.

  finishStandardProps(cell, { sizeMode: 'pair', rotation: true, autoSize: true });
}

// df.Pill — a number / short-label badge that auto-widths to its content (circle → pill).
export function renderPillProps(cell) {
  const content = section(prctx.bodyEl, 'Content');
  addText(content, 'Text', String(cell.get('pillText') ?? ''), v => {
    cell.set('pillText', v);   // the PillView auto-widths + syncs the rendered label
    prctx.titleEl.textContent = v || 'Pill';
  });
  const appearance = section(prctx.bodyEl, 'Appearance');
  addColor(appearance, 'Fill', cell.attr('body/fill'), v => cell.attr('body/fill', v));
  addColor(appearance, 'Text color', cell.attr('label/fill'), v => cell.attr('label/fill', v));
  // Width auto-fits the text; height + rotation are free.
  finishStandardProps(cell, { sizeMode: 'pair', rotation: true });
}

// df.Legend — one legend KEY: a fillable swatch + a label. Drop several to build a colour key; each item
// carries its own Shape state, and the item auto-widths to its label.
export function renderLegendProps(cell) {
  const content = section(prctx.bodyEl, 'Content');
  addText(content, 'Label', cell.attr('label/text'), v => {
    cell.attr('label/text', v);   // the model auto-widths to the new text
    prctx.titleEl.textContent = v || 'Legend';
  });
  // The key (1.30.0): a colour swatch, or a line sample for a connector style - its dashes and an optional arrow.
  const isLine = cell.get('keyKind') === 'line';
  addSegmented(content, 'Key', isLine ? 'line' : 'swatch', [{ value: 'swatch', label: 'Swatch' }, { value: 'line', label: 'Line' }], (v) => {
    if ((v === 'line') === isLine) return;
    history.startBatch();
    try {
      cell.set('keyKind', v);
      const ink = cell.attr('swatch/fill') || '#1D73C9';
      cell.attr(v === 'line'
        ? { swatch: { display: 'none' }, keyLine: { display: 'block', stroke: ink }, keyArrow: { fill: ink, display: cell.get('keyArrow') ? 'block' : 'none' }, label: { x: 38 } }
        : { swatch: { display: null }, keyLine: { display: 'none' }, keyArrow: { display: 'none' }, label: { x: 28 } });
    } finally { history.endBatch(); }
    prctx.refresh?.();
  });
  if (isLine) {
    const style = cell.get('lineStyle') || 'solid';
    addSegmented(content, 'Line style', style in LEGEND_DASH ? style : 'solid',
      [{ value: 'solid', label: 'Solid' }, { value: 'dashed', label: 'Dashed' }, { value: 'dotted', label: 'Dotted' }], (v) => {
        history.startBatch();
        try { cell.set('lineStyle', v); cell.attr('keyLine/strokeDasharray', LEGEND_DASH[v]); } finally { history.endBatch(); }
      });
    addToggle(content, 'Arrow', !!cell.get('keyArrow'), (on) => {
      history.startBatch();
      try { cell.set('keyArrow', on); cell.attr('keyArrow/display', on ? 'block' : 'none'); } finally { history.endBatch(); }
    });
  }
  const appearance = section(prctx.bodyEl, 'Appearance');
  // One colour for the key, swatch or line (and its arrow).
  addColor(appearance, isLine ? 'Color' : 'Fill', cell.attr('swatch/fill'), v => {
    cell.attr({ swatch: { fill: v }, keyLine: { stroke: v }, keyArrow: { fill: v } });
  });
  addColor(appearance, 'Label color', cell.attr('label/fill'), v => cell.attr('label/fill', v));
  // Width auto-fits the label until set here (then manualWidth sticks it).
  finishStandardProps(cell, { sizeMode: 'none', rotation: true, sizeExtras: (s) => {
    addNumberPair(s,
      'Width', cell.size().width, w => { cell.set('manualWidth', true); cell.resize(w, cell.size().height); },
      'Height', cell.size().height, h => cell.resize(cell.size().width, h));
  } });
}

// df.Table — a minimal grid. Cells are edited in the shared "Edit in Table" overlay; the panel exposes the
// header-row toggle + fill / border. Height auto-fits the row count; width divides equally across the columns.
export function renderTableProps(cell) {
  const content = section(prctx.bodyEl, 'Content');
  // Optional caption rendered above the grid (left-aligned). Empty by default — nothing renders until set.
  addText(content, 'Label', cell.get('tableLabel') || '', v => {
    cell.set('tableLabel', v);
    prctx.titleEl.textContent = v || 'Table';
  });
  const editBtn = document.createElement('button');
  editBtn.className = 'df-properties__btn df-properties__btn--full-edit';
  editBtn.textContent = '⊞ Edit in Table';
  editBtn.addEventListener('click', () => prctx.openTableEditorModal(cell));
  content.appendChild(editBtn);

  const appearance = section(prctx.bodyEl, 'Appearance');
  addColor(appearance, 'Fill', cell.get('tableFill') || 'var(--node-bg)', v => cell.set('tableFill', v), { defaultValue: 'var(--node-bg)' });
  addColor(appearance, 'Grid & Border', cell.get('tableBorder') || 'var(--node-border)', v => cell.set('tableBorder', v), { defaultValue: 'var(--node-border)' });
  addColor(appearance, 'Text color', cell.get('tableTextColor') || 'var(--text-primary)', v => cell.set('tableTextColor', v), { defaultValue: 'var(--text-primary)' });

  // Height auto-fits the cell content; width is free (columns divide it) + a Font size control.
  finishStandardProps(cell, { sizeMode: 'none', sizeExtras: (s) => {
    addNumber(s, 'Width', cell.size().width, w => cell.resize(Math.max(w, 48), cell.size().height), { min: 48 });
    addNumber(s, 'Font size', cell.get('fontSize') ?? 13, v => cell.set('fontSize', v), { min: 6, max: 96 });
  } });
}

/* ── Edit-in-Table overlay for a df.Table grid ───────────── */
// A staged editor over a markdown grid. Edits apply LIVE to the cell (the canvas previews as you type) but the
// whole session is history-LOCKED (setLocked) so the keystrokes don't pollute undo: Save records ONE undo entry
// (snapshot -> final), Cancel / ✕ / Escape reverts to the snapshot and records nothing. Layout: a Display-style
// "Highlight first row / first column" toolbar; a grid with the row-delete × on the LEFT of each row and the
// column-delete × on TOP of each column (column delete confirms); a full-width "+ Row" strip below and a
// full-height "+ Column" strip on the right. Cells are markdown textareas (multi-line, same shortcuts as the
// node description).

export function renderLineProps(cell) {
  // Unicode box-drawing previews so the picklist shows a sample of each
  // stroke pattern alongside the name — native <select> can't render
  // inline SVG, but these chars are stable across macOS / Windows / Linux
  // system fonts and read as "what the line will look like".
  //
  // Layout: name (padded to a fixed width) → gap → line sample. Padding
  // is in non-breaking spaces ( ) because plain ASCII spaces are
  // collapsed/shrunk by most option renderers and the lines drift out of
  // alignment. The 8-char padEnd target is "Dashed" (6) + 2 spaces of
  // breathing room.
  // Em-space (U+2003) is a 1em typographic char that browsers don't
  // collapse in <option> text, unlike ASCII spaces. Strict column
  // alignment is impossible in a native <select> (the OS owns popup
  // font/spacing) so we use a consistent visible gap and tune line
  // samples to roughly equal visual length. Dashed is the reference;
  // Solid/Breaks were trimmed to match; Dotted uses U+00B7 middle dots
  // (U+2508 renders 3-dots-per-glyph and looks uneven with spaces).
  const EM = ' ';
  const GAP = EM + EM + EM;
  const LINE_STYLES = [
    { value: 'solid',  label: `Solid${GAP}─────` },
    { value: 'dashed', label: `Dashed${GAP}╌ ╌ ╌ ╌ ╌` },
    { value: 'dotted', label: `Dotted${GAP}· · · · · · ·` },
    { value: 'breaks', label: `Breaks${GAP}── ── ──` },
  ];

  function applyLineStyle(style) {
    // Wrap both writes in a single batch — `change:lineStyle` and
    // `change:attrs` each push their own undo entry otherwise, forcing
    // the user to hit Undo twice for a single Style change.
    history.startBatch();
    try {
      cell.set('lineStyle', style);
      // Patterns chosen to match the picklist previews 1:1 (the line has
      // stroke-linecap:round, so `0 6` paints round dots; `16 8` = clean
      // long-dashes). Previously dotted `3 4` read as small dashes and breaks
      // `16 8 2 8` was a dash-DOT — neither matched its preview.
      // One table with the loader, which applies an authored `lineStyle` (diagram-schema.js).
      cell.attr('line/strokeDasharray', DASH_BY_LINE_STYLE[style] || 'none');
    } finally {
      history.endBatch();
    }
  }

  // Content — optional caption rendered above the line. Empty by default.
  // Markdown supported, with the same shortcuts + hint as the Note description.
  const content = section(prctx.bodyEl, 'Content');
  const labelInput = addTextarea(content, 'Label', cell.attr('label/text') || '',
    v => cell.attr('label/text', v));
  wireMarkdownShortcuts(labelInput, content);

  // Appearance — canonical line ordering: Color → Line style → Line width
  // (identity first, then variant, then measurement).
  const appearance = section(prctx.bodyEl, 'Appearance');
  addColor(appearance, 'Color', cell.attr('line/stroke'), v => cell.attr('line/stroke', v));
  addSelect(appearance, 'Line style', cell.get('lineStyle') || 'solid', LINE_STYLES, v => applyLineStyle(v));
  addNumber(appearance, 'Line width', cell.attr('line/strokeWidth') ?? 2, v => cell.attr('line/strokeWidth', v));

  finishStandardProps(cell, { sizeMode: 'pair', rotation: true, autoSize: true });
}

export function renderLinkElementProps(cell) {
  // Content
  const content = section(prctx.bodyEl, 'Content');
  addText(content, 'Label', cell.attr('label/text'), v => {
    cell.attr('label/text', v);
    prctx.titleEl.textContent = v || '';
  });
  addText(content, 'URL', cell.get('url') || '', v => {
    cell.set('url', v);
    // The URL is shown on hover, not as a sublabel. At 10px inside a 220px pill the sublabel truncated to
    // noise ("ma1781552930809. ...") and pushed the label off centre; the hover tip has room for the whole URL
    // and is there when wanted rather than always. Nothing to write here - js/canvas/cell-tooltip.js reads
    // `url` off the model at hover time. Clearing `domain/text` heals a diagram saved before 1.22.0, which
    // still carries the old sublabel.
    cell.attr('domain/text', '');
    cell.attr('domain/visibility', 'hidden');
    cell.attr('label/y', 'calc(0.5 * h)');
  });

  // Appearance — canonical: Fill → Border → typography (Label color, Font size)
  const appearance = section(prctx.bodyEl, 'Appearance');
  addColor(appearance, 'Fill',   cell.attr('body/fill'),   v => cell.attr('body/fill', v));
  addColor(appearance, 'Border', cell.attr('body/stroke'), v => cell.attr('body/stroke', v));
  addColor(appearance, 'Label color', cell.attr('label/fill'), v => {
    cell.attr('label/fill', v);
    cell.attr('iconImage/href', getStencilSvgDataUri(COMPONENT_SVG.linkIcon, v, 20));
  });
  // Font size moved to the Size & Order section (item 1) - added generically there for every text shape.

  finishStandardProps(cell, { sizeMode: 'pair', autoSize: true });
}

/** A connector's name: its label, else "Connector from A to B". */
function linkName(l) {
  const label = l.labels?.()?.[0]?.attrs?.text?.text;
  if (label) return label;
  const end = (k) => { const c = l.graph?.getCell(l.get(k)?.id); return c ? String(shapeName(c)).replace(/\s+/g, ' ').trim() : '?'; };
  return `Connector from ${end('source')} to ${end('target')}`;
}
/** A shape's name, for the comment panel's "On" line. */
const shapeName = (t) => (t.isLink?.() ? linkName(t) : null) || t.get('name') || t.get('objectName') || t.get('personName') || t.get('taskLabel') || t.get('tableLabel')
  || t.attr('label/text') || t.attr('headerLabel/text') || t.attr('nameLabel/text') || t.get('type');

/** A review comment's own section (1.29.0, js/comments.js): the shape it is on, its author and date, Resolved. Its
 *  header line on the card is DERIVED from these, so the Note's Label field is not offered for a comment. */
function renderCommentSection(cell) {
  const c = cell.get('comment') || {};
  const sec = section(prctx.bodyEl, 'Comment');
  const target = c.for ? cell.graph?.getCell(c.for) : null;
  const on = document.createElement('p');
  on.className = 'df-properties__comment-on';
  on.textContent = target ? `On: ${String(shapeName(target)).replace(/\s+/g, ' ').trim()}` : 'Not on a shape';
  sec.appendChild(on);
  if (target) {
    addActionBtn(sec, 'Select shape', () => prctx.selection?.selectOnly?.(target.id));
    addActionBtn(sec, 'Detach from shape', () => { detachComment(cell); prctx.showProperties?.(cell); });
  }
  const setComment = (patch) => {
    history.startBatch();
    try { cell.prop('comment', { ...cell.get('comment'), ...patch }); }
    finally { history.endBatch(); }
    prctx.titleEl.textContent = commentHeader(cell.get('comment'));
  };
  addText(sec, 'Author', c.author || '', (v) => { const name = String(v || '').trim(); setComment({ author: name }); rememberAuthor(name); }, cell);
  if (c.createdAt) {
    const d = new Date(c.createdAt);
    const when = document.createElement('p');
    when.className = 'df-properties__comment-on';
    when.textContent = Number.isNaN(d.getTime()) ? '' : `Added ${d.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}`;
    sec.appendChild(when);
  }
  addToggle(sec, 'Resolved', !!c.resolved, (v) => setResolved(cell, v));

  // Replies (1.29.0): each edited in place, saved as typed; emptied and left, it is removed. A new reply goes through
  // the comments list, which keeps the whole thread in view while you write.
  const replies = Array.isArray(c.replies) ? c.replies : [];
  const rsec = section(prctx.bodyEl, replies.length ? `Replies (${replies.length})` : 'Replies');
  replies.forEach((r, i) => {
    const ta = addTextarea(rsec, replyHeader(r), r.text, (v) => editReply(cell, i, v, { quiet: true }));
    ta.addEventListener('blur', () => { if (!ta.value.trim()) { deleteReply(cell, i); } });
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'df-properties__reply-delete';
    del.textContent = 'Delete reply';
    del.title = 'Remove this reply from the thread.';
    del.addEventListener('click', () => deleteReply(cell, i));
    ta.parentElement.appendChild(del);
  });
  addActionBtn(rsec, 'Reply', () => commentsList.open({ replyTo: cell }));
}

export function renderNoteProps(cell) {
  const comment = isComment(cell);
  if (comment) renderCommentSection(cell);
  // Content
  const content = section(prctx.bodyEl, 'Content');
  if (!comment) addText(content, 'Label', cell.attr('label/text'), v => {
    cell.attr('label/text', v);
    prctx.titleEl.textContent = v || '';
  }, cell);
  // CR-6.1: the multi-line Description gets the markdown shortcuts + hint.
  // The single-line Label heading stays plain text — markdown there would
  // be inconsistent with the ellipsis/truncation behaviour.
  const descInput = addTextarea(content, comment ? 'Comment' : 'Description', cell.attr('subtitle/text'),
    v => cell.attr('subtitle/text', v));
  wireMarkdownShortcuts(descInput, content);
  // Item 1.2: the icon picker also records whether the user CLEARED the icon (`iconCleared`), so the on-load
  // self-heal won't re-add the default light-bulb to a note the user deliberately emptied, and shifts the
  // heading left (to the description indent) when the icon is gone.
  addIconPicker(content, 'Icon', cell.attr('icon/href'), v => {
    cell.attr('icon/href', v);
    cell.set('iconCleared', !v);   // empty = user removed it; a picked icon clears the flag
    updateNoteIconLayout(cell);
  }, () => cell.attr('label/fill') || '#5D4037');

  // Appearance
  const appearance = section(prctx.bodyEl, 'Appearance');
  addColor(appearance, 'Fill',       cell.attr('body/fill'),   v => cell.attr('body/fill', v));
  // Border also recolours the folded corner (fold fill + stroke) so the user controls the dog-ear (#8).
  addColor(appearance, 'Border',     cell.attr('body/stroke'), v => { cell.attr('body/stroke', v); cell.attr('fold/stroke', v); cell.attr('fold/fill', v); });
  addColor(appearance, 'Label color', cell.attr('label/fill'),  v => {
    cell.attr('label/fill', v);
    cell.attr('subtitle/fill', v);
    recolorCellIcon(cell, v);
  });

  finishStandardProps(cell, { sizeMode: 'pair', autoSize: true, applySize: true });
}

export function renderImageProps(cell) {
  // Appearance
  const appearance = section(prctx.bodyEl, 'Appearance');
  addColor(appearance, 'Border', cell.attr('body/stroke') ?? 'var(--node-border)',
    v => cell.attr('body/stroke', v));
  addNumber(appearance, 'Border width', cell.attr('body/strokeWidth') ?? 1,
    v => cell.attr('body/strokeWidth', Math.max(0, v)), { min: 0 });   // 0 = no border (the setter already allowed it)
  // Corner radius — drives both the body's rounded border AND the image's
  // CSS clip-path so the photo itself is clipped to match the rounded edges
  // (an SVG <image> doesn't accept rx/ry directly, so clip-path is required).
  addNumber(appearance, 'Corner radius', cell.attr('body/rx') ?? 8, v => {
    const r = Math.max(0, v);
    history.startBatch();
    try {
      cell.attr('body/rx', r);
      cell.attr('body/ry', r);
      cell.attr('image/style', `clip-path:inset(0 round ${r}px);-webkit-clip-path:inset(0 round ${r}px)`);
    } finally {
      history.endBatch();
    }
  }, { min: 0 });

  // Replace image — runs the same pick+resize pipeline used for the initial
  // drop, then swaps the data URI in place.
  const replaceBtn = document.createElement('button');
  replaceBtn.className = 'df-properties__btn df-properties__btn--auto-size';
  replaceBtn.style.marginTop = '6px';
  replaceBtn.innerHTML = `
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
      <rect x="2" y="3" width="12" height="10" rx="1.5"/>
      <circle cx="5" cy="6" r="1" fill="currentColor" stroke="none"/>
      <path d="M2 12l3-3 2 2 3-3 4 4"/>
    </svg>
    Replace image`;
  // Click handler stays SYNCHRONOUS into startImageAddFlow so Safari's
  // user-gesture chain reaches `input.click()` intact (same constraint as
  // the stencil drop path).
  replaceBtn.addEventListener('click', () => {
    startImageAddFlow(prctx.graph, (result) => {
      history.startBatch();
      try {
        cell.attr('image/href', result.dataURI);
        // Resize the cell to match the new image's aspect ratio while keeping
        // the user's chosen on-canvas footprint roughly intact.
        const current = cell.size();
        const { width: nw, height: nh } = result;
        if (nw && nh) {
          const ratio = Math.min(current.width / nw, current.height / nh);
          const w = Math.round(nw * ratio);
          const h = Math.round(nh * ratio);
          cell.resize(w, h);
        }
      } finally {
        history.endBatch();
      }
    });
  });
  appearance.appendChild(replaceBtn);

  // Size & Order
  const size = section(prctx.bodyEl, 'Size & Order');
  addNumberPair(size,
    'Width',  cell.size().width,  w => cell.resize(w, cell.size().height),
    'Height', cell.size().height, h => cell.resize(cell.size().width, h));
  addOrderButtons(size, cell);

  // Footer
  addCloneBtn(prctx.footerEl, cell);
  addDeleteBtn(prctx.footerEl, () => { prctx.graph.removeCells([cell]); prctx.selection.clearSelection(); });
}

export function renderZoneProps(cell) {
  // Content
  const content = section(prctx.bodyEl, 'Content');
  addText(content, 'Label', cell.attr('label/text'), v => {
    cell.attr('label/text', v);
    prctx.titleEl.textContent = v || '';
  });

  // Appearance — canonical order: Fill → Border → Label colour
  const appearance = section(prctx.bodyEl, 'Appearance');
  addColor(appearance, 'Fill',   cell.attr('body/fill'),   v => cell.attr('body/fill', v));
  addColor(appearance, 'Border', cell.attr('body/stroke'), v => cell.attr('body/stroke', v));
  addColor(appearance, 'Label color', cell.attr('label/fill') || 'var(--text-muted)', v => cell.attr('label/fill', v));

  finishStandardProps(cell, { sizeMode: 'pair', autoSize: true, applySize: true });
}

// RACI section grouper — same surface as a Zone (label + fill/border + size), but
// its own default size and "Task Group" identity. Drop Tasks inside to build a
// labelled section of RACI rows.
export function renderTaskGroupProps(cell) {
  // Content
  const content = section(prctx.bodyEl, 'Content');
  addText(content, 'Label', cell.attr('label/text'), v => {
    cell.attr('label/text', v);
    prctx.titleEl.textContent = v || '';
  });

  // Appearance — Fill → Border
  const appearance = section(prctx.bodyEl, 'Appearance');
  addColor(appearance, 'Fill',   cell.attr('body/fill'),   v => cell.attr('body/fill', v));
  addColor(appearance, 'Border', cell.attr('body/stroke'), v => cell.attr('body/stroke', v));

  finishStandardProps(cell, { sizeMode: 'pair', autoSize: true, applySize: true });
}

// Core Salesforce CRM field types + Data Cloud primitives (the shared dictionary used by
// both the sidebar field editor and the Edit Fields modal). 'Boolean' is the Data Cloud
// primitive alongside the CRM 'Checkbox'; both live in the Boolean compatibility group.
// Salesforce / Data Cloud field data types — the canonical picklist used by the
// DataObject field editor AND, re-exported, by the Data Mapping table edit mode so
// both surfaces offer the exact same options (single source of truth).
export function renderDataObjectProps(cell) {
  // Content (stores into `objectName` — placeholder hints at the data-model
  // semantic, but the UI label stays "Label" for cross-shape consistency).
  const content = section(prctx.bodyEl, 'Content');
  addText(content, 'Label', cell.get('objectName'), v => {
    cell.set('objectName', v);
    cell.attr('headerLabel/text', v);
    prctx.titleEl.textContent = v || '';
  }, cell, { placeholder: 'Object name' });
  // Optional contextual header icon — empty by default. Sits under the Label to
  // match the Node / Container icon picker. Account/Contact/Email/Snowflake etc.
  // make a large schema scannable. White to match the header label;
  // updateDataObjectHeaderLayout shows it + shifts the object name right (or
  // restores the left padding when cleared via the picker's × button → onChange('')).
  // addIconPicker batches its onChange, so the href + layout attr writes are one undo step.
  addIconPicker(content, 'Icon', cell.attr('headerIcon/href'),
    v => { cell.attr('headerIcon/href', v); updateDataObjectHeaderLayout(cell); },
    () => '#FFFFFF');

  // Data Cloud mapping metadata — shown only in mapping mode so the default
  // Data Model panel is unchanged when off. Stored as cell attrs (serialize
  // automatically); unset when blank so empty values aren't persisted.
  // Data Cloud category (Profile / Engagement / Other) lives in CONTENT — it's the
  // single object-level mapping attribute, so it no longer warrants its own section.
  // Shown only in mapping mode; a three-position segmented slider with no segment
  // active until the user picks one (uncategorised ⇒ no header badge). Category is
  // optional, so `allowDeselect` lets a click on the active segment clear it back to
  // uncategorised.
  if (prctx.isMappingMode()) {
    addSegmented(content, 'Category', cell.get('category') || '', [
      { value: 'Profile', label: 'Profile' },
      { value: 'Engagement', label: 'Engagement' },
      { value: 'Other', label: 'Other' },
    ], v => { cell.set('category', v); }, { allowDeselect: true });
  }

  // The query that produced the card (1.29.1; owner, 2026-12-04): Load's SQL and calculated-insight routes keep it on
  // the result card. Shown only on a card that has one, monospace; clearing it removes it.
  if (typeof cell.get('query') === 'string' && cell.get('query').trim()) {
    const q = addTextarea(content, 'Query', cell.get('query'), (v) => { if (String(v).trim()) cell.set('query', v); else cell.unset('query'); });
    q.classList.add('df-query-input');
    q.spellcheck = false;
  }

  // Fields lead — the rows are a DataObject's primary content, so they sit
  // directly under Content, ahead of the lighter Appearance (header colour) block.
  const fieldsSec = section(prctx.bodyEl, 'Fields');

  renderFieldEditor(fieldsSec, cell);
  // The way back from the Table view's "Show on the diagram" button: land on this object's rows (its fields; on a
  // mapping, the rows it is the source or the target of). Gated on the TAB type, as the Flow panel's is: the Table toggle
  // exists per tab (display-options.js), and a DataObject on another tab type must not click a hidden toggle.
  if (TABLE_TAB_TYPES.has(getActiveTabType())) {
    const id = CSS.escape(String(cell.id));
    addActionBtn(prctx.bodyEl, 'Show in Table view', () => showRowsInTable(`tbody tr[data-obj="${id}"], tbody tr[data-tobj="${id}"]`, { all: true }));
  }

  // Appearance — header fill is an appearance property.
  const appearance = section(prctx.bodyEl, 'Appearance');
  addColor(appearance, 'Header fill', cell.get('headerColor') || '#1D73C9', v => {
    cell.set('headerColor', v);
    cell.attr('header/fill', v);
    cell.attr('headerCover/fill', v);
  }, { defaultValue: '#1D73C9' });

  // Size & Order
  const size = section(prctx.bodyEl, 'Size & Order');
  addNumber(size, 'Width', cell.size().width, w => {
    cell.resize(w, cell.size().height);
  });
  addAutoSizeBtn(size, () => resizeDataObjectToFit(cell));
  addOrderButtons(size, cell);

  // Delete
  addCloneBtn(prctx.footerEl, cell);
  addDeleteBtn(prctx.footerEl, () => { prctx.graph.removeCells([cell]); prctx.selection.clearSelection(); });
}

export function renderAnnotationProps(cell) {
  // Content (uses addText for consistency — auto-grows on newlines, supports
  // markdown shortcuts, no need for a dedicated textarea widget).
  const content = section(prctx.bodyEl, 'Content');
  const labelInput = addText(content, 'Label', cell.attr('label/text'), v => {
    cell.attr('label/text', v);
    prctx.titleEl.textContent = v || '';
  }, cell);
  // CR-6.1: markdown shortcuts (Cmd+B/I/Shift+X/E) + hint below the input.
  wireMarkdownShortcuts(labelInput, content);

  // Bracket side
  const currentSide = cell.get('bracketSide') || 'left';
  addSelect(content, 'Bracket side', currentSide, [
    { value: 'left',  label: 'Left' },
    { value: 'right', label: 'Right' },
  ], v => {
    cell.set('bracketSide', v);
    // Right: bracket { on the right edge, text on the left. Left: bracket } on the left edge, text on the right.
    // Paths and offsets are one table with the loader, which applies an authored `bracketSide` (diagram-schema.js).
    const side = v === 'right' ? 'right' : 'left';
    cell.attr('bracket/d', BRACKET_PATHS[side]);
    cell.attr('label/x', BRACKET_LABEL_X[side]);
    cell.attr('label/textAnchor', 'start');
    cell.attr('label/textWrap', { width: 'calc(w - 18)', maxLineCount: 6, ellipsis: true });
  });

  // Note: the annotation label is auto-kept horizontal regardless of the
  // bracket's rotation (sf.AnnotationView counters the element angle), so no
  // manual text-rotation control is needed.

  // Appearance
  const appearance = section(prctx.bodyEl, 'Appearance');
  addColor(appearance, 'Bracket color', cell.attr('bracket/stroke'), v => cell.attr('bracket/stroke', v));
  addColor(appearance, 'Label color',    cell.attr('label/fill'),     v => cell.attr('label/fill', v));

  finishStandardProps(cell, { sizeMode: 'pair', rotation: true, autoSize: true, applySize: true });
}

// Resolve a CSS var() colour to its computed hex (for contrast maths); pass-through for literal colours. Pure DOM.
function resolveColor(color) {
  if (!color) return '';
  if (color.startsWith('var(')) {
    return getComputedStyle(document.documentElement).getPropertyValue(
      color.replace(/^var\(/, '').replace(/\)$/, '').split(',')[0].trim()
    ).trim() || '#1C1E21';
  }
  return color;
}
