// Image export — PNG / WEBP raster + animated GIF generation, plus the
// standalone-SVG helpers (foreignObject -> SVG text, CSS-var resolution,
// line-style inlining) they depend on. Extracted from persistence.js
// (Phase 3, Slice 1). Live graph/paper/tab-name refs and the shared
// download/date helpers come from the persistence runtime context, wired in
// persistence.init().

import { GIFEncoder, quantize, applyPalette } from '../../assets/vendor/gifenc.esm.js?v=1.30.3';
import { showToast, showError } from '../feedback.js?v=1.30.3';
import { sanitizeFilenamePart } from '../util.js?v=1.30.3';
import { pctx } from './context.js?v=1.30.3';
import { flushLineStyleOverlays } from '../canvas/line-style.js?v=1.30.3';

/** The canvas SVG to export, with every dashed and dotted line's overlay drawn first (they are drawn on the next frame,
 *  which a background tab never reaches: line-style.js flushLineStyleOverlays). */
function cloneCanvasSvg(paper) {
  flushLineStyleOverlays();
  return paper.svg.cloneNode(true);
}

// Raster exports draw the diagram onto a <canvas> at a DESIRED 2x (retina) scale. But browsers silently cap
// canvas dimensions: WebKit/Safari rasterizes blank or clipped past ~8192 px/side or its total-area ceiling,
// and `img.onerror` does NOT fire for an over-large canvas - the file just comes out empty. So clamp the scale
// so neither side nor the total pixel area exceeds a conservative, cross-engine-safe budget. Returns the largest
// scale <= desired that fits; callers warn when it drops below 1 (the raster is then lower-res than the diagram,
// and SVG export is the full-fidelity alternative).
const EXPORT_MAX_SIDE = 8192;        // widest dimension any mainstream canvas reliably rasterizes
// 32 Mpx total - guards engines whose area cap is below side*side. iOS / iPadOS Safari caps a canvas at 16.7 Mpx
// (4096 x 4096): past it getContext returns null and the export failed silently (audit 2026-09-23).
const IS_IOS = typeof navigator !== 'undefined'
  && (/iP(hone|ad|od)/.test(navigator.userAgent || '') || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
const EXPORT_MAX_AREA = IS_IOS ? 16777216 : 33554432;
// Editor chrome every export strips from its clone of the live SVG: the grid pattern, ports, resize handles,
// selection tools, a focused link's halo, and every transient overlay layer (capture halos and the Group pill, the
// loose-connector check, Change Review, the drop ghost, alignment guides, Gantt drop lines, the canvas text caret),
// which all carry `df-transient`, and the Animate Connectors copy of each line (`.df-flow-overlay`: its colour and dash
// are page CSS, so in a file it was a solid copy over a dashed line, review S8-2). One list for all three clone paths,
// so a new path cannot miss an overlay (gotchas-rendering 2.35).
const EXPORT_CHROME = '.joint-port, .df-resize-handle, .joint-tools, .df-link-halo, .df-transient, .df-flow-overlay';
function stripEditorChrome(svgClone) {
  svgClone.querySelectorAll(EXPORT_CHROME).forEach(el => el.remove());
  // The paper's grid is a <pattern>; a shape's own pattern is content - the Venn hatches the rows a WHERE removes
  // with one (1.29.0), and stripping EVERY pattern exported those areas and their legend swatch flat, in every engine
  // (found checking the Safari export, 2026-12-06). Only a pattern outside every cell is chrome.
  svgClone.querySelectorAll('pattern').forEach((el) => { if (!el.closest('.joint-cell')) el.remove(); });
}

// An animated GIF quantizes and encodes 12 frames on the main thread (about 0.5 s per 10 Mpx frame, measured): its
// frames aim for 2x below this many pixels, and never below 1x for this budget's sake (only the canvas cap above can).
const GIF_MAX_AREA = 6 * 1024 * 1024;
function clampExportScale(w, h, desired = 2) {
  if (!(w > 0) || !(h > 0)) return desired;
  const sideCap = Math.min(EXPORT_MAX_SIDE / w, EXPORT_MAX_SIDE / h);
  const areaCap = Math.sqrt(EXPORT_MAX_AREA / (w * h));
  return Math.max(0, Math.min(desired, sideCap, areaCap));
}

export function exportWEBP(transparent = false) {
  return exportRaster(transparent, 'webp');
}

export function exportPNG(transparent = false) {
  return exportRaster(transparent, 'png');
}

/**
 * Copy the given cells (a selection) to the OS clipboard as a PNG, so the user can paste the diagram straight into
 * Slack / docs / chat as an image (the Lucidchart-style "copy as image"). RASTER only - vector/SVG clipboard types
 * are not reliably read by other apps. Renders the selected cells + the embedded descendants of any selected
 * grouper (so a lone-selected Container/Zone copies its whole content, not an empty frame) + links whose both
 * ends are in that set, cropped to their bounding box, on a solid background (transparent reads badly on a theme).
 *
 * Uses the ClipboardItem(Promise<Blob>) pattern: the blob promise is handed to ClipboardItem and `clipboard.write`
 * is called SYNCHRONOUSLY inside the user gesture (the context-menu click, or the Cmd+C keydown), so Safari keeps
 * the gesture alive while the raster renders asynchronously. `silent` is the Cmd+C overload path (no toasts).
 */
export function copyCellsAsPng(cells, { silent = false, transparent = false, deferToNextFrame = false } = {}) {
  const { graph } = pctx;
  const base = (cells || []).filter(Boolean);
  // Expand to include the embedded DESCENDANTS of any selected grouper (Container / Zone / Pool / …): selecting a
  // grouper doesn't auto-select its children, and the crop below strips every cell NOT in idSet, so a lone-grouper
  // copy would rasterise an EMPTY frame. Mirrors clipboard.copy()'s subtree expansion — element children only;
  // internal links are picked up by the endpoint pass below, and a link that leaves the subtree is left out.
  const selected = [...base];
  const seen = new Set(base.map(c => c.id));
  const addDescendants = (id) => {
    for (const childId of (graph.getCell(id)?.get('embeds') || [])) {
      if (seen.has(childId)) continue;
      const child = graph.getCell(childId);
      if (!child || !child.isElement || !child.isElement()) continue;   // links come via the endpoint pass
      seen.add(childId); selected.push(child); addDescendants(childId);
    }
  };
  base.forEach(c => addDescendants(c.id));
  const elementIds = new Set(selected.filter(c => c.isElement && c.isElement()).map(c => c.id));
  // `silent` (the Cmd+C overload path) suppresses every toast/error: the in-memory internal copy is the primary
  // action there, so the PNG is best-effort and must not nag on each copy or on a browser that blocks it.
  if (elementIds.size === 0) { if (!silent) showError('Select at least one shape to copy as an image.'); return; }

  // Render set: the selected cells + any link whose BOTH endpoints are selected (so connectors come along).
  const idSet = new Set(selected.map(c => c.id));
  const renderCells = [...selected];
  for (const link of graph.getLinks()) {
    if (idSet.has(link.id)) continue;
    const s = link.get('source')?.id, t = link.get('target')?.id;
    if (s && t && elementIds.has(s) && elementIds.has(t)) { renderCells.push(link); idSet.add(link.id); }
  }

  if (!navigator.clipboard?.write || typeof window.ClipboardItem === 'undefined') {
    if (!silent) showError('This browser cannot copy images to the clipboard. Use Save ▸ PNG instead.');
    return;
  }

  // Build the blob promise FIRST (kicks off the async raster), then write SYNCHRONOUSLY to preserve the gesture.
  // deferToNextFrame waits one frame before rasterising - the tab-menu path switchTab()s first, so the switched
  // tab's views need a frame to render; the write itself still registers inside the gesture via the promise.
  const render = () => renderCellsToPngBlob(renderCells, idSet, transparent);
  const blobPromise = deferToNextFrame
    ? new Promise((res, rej) => requestAnimationFrame(() => render().then(res, rej)))
    : render();
  navigator.clipboard.write([new window.ClipboardItem({ 'image/png': blobPromise })])
    .then(() => { if (!silent) showToast(`Copied as PNG${transparent ? ' (transparent)' : ''} - paste it into Slack, docs or chat ✓`, 'success'); })
    // The Cmd+C overload (silent:true) is a best-effort BONUS on top of the internal copy, so a clipboard
    // permission/focus denial there must stay quiet - no toast AND no console.error (it would pollute the
    // console + trip the E2E zero-errors check). Only the explicit Copy-as-PNG action (silent:false) reports.
    .catch((err) => { if (!silent) { console.error('Copy as PNG failed:', err); showError('Could not copy the image to the clipboard.'); } });
}

/** Model-space bbox of everything in JointJS's LABELS layer, or null when it holds nothing. canvas.js sets
 *  `labelsLayer: true`, so link labels render in `.joint-labels-layer` BESIDE the cells layer - which is why
 *  `paper.getContentArea()` (the cells layer's bbox) and a link view's own bbox both miss them, and a pill
 *  placed past the outermost shape came out cut (user report, 1.24.0). The layer carries no transform of its
 *  own (the pan/zoom matrix is on `.joint-layers`), so its SVG bbox is already the viewBox's space. */
function labelsLayerBBox(paper, linkId = null) {
  try {
    let node = paper.getLayerNode('labels');
    if (linkId != null) node = node && node.querySelector(`[model-id="${CSS.escape(String(linkId))}"]`);   // one link's g.labels
    const b = node && node.getBBox();
    return b && (b.width > 0 || b.height > 0) ? { x: b.x, y: b.y, width: b.width, height: b.height } : null;
  } catch { return null; }   // no labels layer, or a node not measurable (detached / display:none)
}

/** Copy into the export's <defs> only the SLDS symbols it references through <use href="#id"> (and the symbols
 *  those reference). Canvas icons are baked data: URIs, so most diagrams need none; copying the whole #slds-icons
 *  library (~1 MB, ~1,800 symbols) made every export a megabyte. Some ids exist in several sprites: the first match
 *  in document order wins, which is what the old full copy (inserted first) resolved to. */
function inlineReferencedSprites(svgRoot) {
  const sprites = document.getElementById('slds-icons');
  if (!sprites) return;
  const XLINK = 'http://www.w3.org/1999/xlink';
  const wanted = new Set();
  const queue = [];
  const collect = (root) => root.querySelectorAll('use').forEach((u) => {
    const href = u.getAttribute('href') || u.getAttributeNS(XLINK, 'href') || '';
    if (href.startsWith('#') && !wanted.has(href.slice(1))) { wanted.add(href.slice(1)); queue.push(href.slice(1)); }
  });
  collect(svgRoot);
  if (!queue.length) return;
  const defsEl = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
  while (queue.length) {
    const symbol = sprites.querySelector(`[id="${CSS.escape(queue.shift())}"]`);
    if (!symbol) continue;   // not a sprite (or an id the clone defines itself)
    const copy = symbol.cloneNode(true);
    defsEl.appendChild(copy);
    collect(copy);
  }
  if (defsEl.firstChild) svgRoot.insertBefore(defsEl, svgRoot.firstChild);
}

/** The full-export crop: the cells layer's content area unioned with the labels layer. */
function contentAreaWithLabels(paper) {
  let area = paper.getContentArea();
  const lb = area && labelsLayerBBox(paper);
  return lb ? area.union(lb) : area;
}

/** Render `renderCells` (cropped to their bbox) to a PNG Blob via the standalone-SVG pipeline. Returns a Promise so
 *  it can be handed to ClipboardItem. Mirrors exportRaster's clone/inline/rasterize but keeps ONLY the cells in
 *  `idSet` and resolves the blob instead of downloading. */
function renderCellsToPngBlob(renderCells, idSet, transparent = false) {
  return new Promise((resolve, reject) => {
    try {
      const { graph, paper } = pctx;
      let bbox = graph.getCellsBBox(renderCells);
      if (!bbox || bbox.width === 0) { reject(new Error('Selection has no area.')); return; }
      // The model bbox misses everything a link DRAWS. Its ROUTED geometry: sfManhattan elbows + self-loop stubs
      // run up to ~40px OUTSIDE the endpoint boxes (CR) - union the rendered connection path, already in LOCAL
      // coords. And its LABELS: they render in the separate labels layer (see labelsLayerBBox), so a pill past
      // the outermost shape was cut from the copied PNG (user report, 1.24.0) - union this link's label group.
      for (const cell of renderCells) {
        if (!cell.isLink || !cell.isLink()) continue;
        try {
          const conn = paper.findViewByModel(cell)?.getConnection?.();
          const cb = conn && conn.bbox();
          if (cb) bbox = bbox.union(cb);
        } catch { /* unrendered view - the model bbox stands */ }
        const lb = labelsLayerBBox(paper, cell.id);
        if (lb) bbox = bbox.union(lb);
      }

      const padding = 24;
      const exportW = bbox.width + padding * 2;
      const exportH = bbox.height + padding * 2;

      const svgClone = cloneCanvasSvg(paper);
      svgClone.setAttribute('width', exportW);
      svgClone.setAttribute('height', exportH);
      svgClone.setAttribute('viewBox', `${bbox.x - padding} ${bbox.y - padding} ${exportW} ${exportH}`);
      // JointJS v4 carries the pan/zoom matrix on .joint-layers (v3 used .joint-viewport); strip BOTH so the
      // export renders at MODEL scale regardless of the current zoom/pan (else a panned/zoomed canvas crops wrong).
      svgClone.querySelectorAll('.joint-layers, .joint-viewport').forEach((el) => el.removeAttribute('transform'));
      stripEditorChrome(svgClone);
      // Keep only the selected cells (+ their connectors): drop every other [model-id] group from the crop.
      svgClone.querySelectorAll('[model-id]').forEach(el => { if (!idSet.has(el.getAttribute('model-id'))) el.remove(); });
      // A crossing's hop (crossing-bumps.js) names its two links, not a model-id: keep it only when both are copied.
      svgClone.querySelectorAll('.df-link-bumps [data-under-id]').forEach((el) => {
        if (!idSet.has(el.getAttribute('data-under-id')) || !idSet.has(el.getAttribute('data-over-id'))) el.remove();
      });

      inlineReferencedSprites(svgClone);
      replaceForeignObjects(svgClone);
      resolveCssVars(svgClone);
      applyLineStyleInline(svgClone, transparent);   // transparent → inline dasharray; opaque → bg-overlay (matches exportRaster)

      const svgStr = new XMLSerializer().serializeToString(svgClone);
      const svgUrl = URL.createObjectURL(new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' }));
      const img = new Image();
      img.onload = () => {
        try {   // a throw inside onload never reached the outer catch - the promise just never settled
          const scale = clampExportScale(exportW, exportH, 2);
          const canvas = document.createElement('canvas');
          canvas.width = Math.round(exportW * scale);
          canvas.height = Math.round(exportH * scale);
          const ctx = canvas.getContext('2d');
          if (!ctx) throw new Error('This browser could not allocate a canvas that large.');
          if (!transparent) {
            const theme = document.documentElement.getAttribute('data-theme');
            ctx.fillStyle = theme === 'dark' ? '#1A1A1A' : '#FAFAFA';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
          }
          ctx.scale(scale, scale);
          ctx.drawImage(img, 0, 0, exportW, exportH);
          canvas.toBlob(blob => {
            URL.revokeObjectURL(svgUrl);
            blob ? resolve(blob) : reject(new Error('Could not encode PNG.'));
          }, 'image/png');
        } catch (err) { URL.revokeObjectURL(svgUrl); reject(err); }
      };
      img.onerror = () => { URL.revokeObjectURL(svgUrl); reject(new Error('Image render failed.')); };
      img.src = svgUrl;
    } catch (err) { reject(err); }
  });
}

// The standalone SVG of the whole diagram: cropped to its content (labels included) plus 32 px, at MODEL scale,
// with the sprites inlined, foreignObjects turned into SVG text, CSS variables resolved and line styles baked.
// Shared by the SVG and raster exports and by renderImage(). `svgFile` marks the .svg FILE output: it gets an
// explicit xmlns and, when opaque, the canvas colour as a full-bleed rect (the raster path paints its background on
// the canvas instead, and never had the xmlns attribute). Throws on an empty diagram with a message the callers show
// as is.
function buildStandaloneSvg(transparent, { svgFile = false } = {}) {
  const { paper } = pctx;
  // LOCAL (model) coords: the clone below strips the pan/zoom transform, so the viewBox must be model-space.
  // getContentBBox (CLIENT coords) only matched at 100% zoom unpanned - any other view state mis-cropped the
  // export and CUT edge content, most visibly connectors (routed stubs/markers reach furthest) (CR).
  const contentBBox = contentAreaWithLabels(paper);
  if (!contentBBox || contentBBox.width === 0) throw new Error('Diagram is empty - nothing to export.');
  const padding = 32;
  const exportW = contentBBox.width + padding * 2;
  const exportH = contentBBox.height + padding * 2;

  const svgClone = cloneCanvasSvg(paper);
  if (svgFile) svgClone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  svgClone.setAttribute('width', exportW);
  svgClone.setAttribute('height', exportH);
  svgClone.setAttribute('viewBox', `${contentBBox.x - padding} ${contentBBox.y - padding} ${exportW} ${exportH}`);

  // JointJS v4 carries the pan/zoom matrix on .joint-layers (v3 used .joint-viewport); strip BOTH so the
  // export renders at MODEL scale regardless of the current zoom/pan (else a panned/zoomed canvas crops wrong).
  svgClone.querySelectorAll('.joint-layers, .joint-viewport').forEach((el) => el.removeAttribute('transform'));
  // Hide grid pattern, port circles and transient overlays for a clean export
  stripEditorChrome(svgClone);

  // Inline the SLDS icon symbols the diagram uses so they render in the exported SVG
  inlineReferencedSprites(svgClone);

  // Opaque SVG variant bakes in the canvas background as a full-bleed rect behind everything.
  if (svgFile && !transparent) {
    const bgColor = getComputedStyle(document.body).getPropertyValue('--bg-canvas')?.trim() || '#1A1A1A';
    const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    bg.setAttribute('x', contentBBox.x - padding);
    bg.setAttribute('y', contentBBox.y - padding);
    bg.setAttribute('width', exportW);
    bg.setAttribute('height', exportH);
    bg.setAttribute('fill', bgColor);
    svgClone.insertBefore(bg, svgClone.firstChild);
  }

  // Replace foreignObject elements with SVG text — HTML inside SVG Blob URLs
  // is blocked by browsers during Image rendering (security restriction)
  replaceForeignObjects(svgClone);
  // Resolve CSS custom properties — standalone SVG images can't access page CSS vars
  resolveCssVars(svgClone);
  // Bake the runtime overlay-based dashing into the standalone SVG.
  // For transparent export we fall back to inline stroke-dasharray on
  // the line; non-transparent uses the bg-coloured overlay technique to
  // avoid leaking the pattern into open-stroke markers in Safari.
  applyLineStyleInline(svgClone, transparent);

  return { svgStr: new XMLSerializer().serializeToString(svgClone), exportW, exportH };
}

// Rasterize the standalone SVG to a PNG / WEBP blob. Resolves { blob, width, height, scale }; rejects with a message
// the callers show as is. Never downloads and never toasts, so renderImage() can reuse it silently.
function rasterBlob(transparent, format) {
  const mimeType = format === 'webp' ? 'image/webp' : 'image/png';
  const fmtLabel = format.toUpperCase();
  return new Promise((resolve, reject) => {
    const { svgStr, exportW, exportH } = buildStandaloneSvg(transparent);
    const svgUrl = URL.createObjectURL(new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' }));
    const fail = (msg) => { URL.revokeObjectURL(svgUrl); reject(new Error(msg)); };
    const img = new Image();
    img.onload = () => {
      // 2× for retina sharpness, but clamped so a large diagram never overflows the canvas size limit and exports
      // blank/clipped. Below 1× the raster is downscaled; the callers warn (SVG keeps full fidelity).
      const scale = clampExportScale(exportW, exportH, 2);
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(exportW * scale);
      canvas.height = Math.round(exportH * scale);
      const ctx = canvas.getContext('2d');
      // No context (the canvas is past this browser's size limit) and no blob both used to end in silence.
      if (!ctx) { fail(`${fmtLabel} export failed: the diagram is too large for this browser. Use SVG export instead.`); return; }
      try {
        if (!transparent) {
          const theme = document.documentElement.getAttribute('data-theme');
          ctx.fillStyle = theme === 'dark' ? '#1A1A1A' : '#FAFAFA';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        }
        ctx.scale(scale, scale);
        ctx.drawImage(img, 0, 0, exportW, exportH);
      } catch (err) { fail(`${fmtLabel} export failed: ${err.message}`); return; }
      canvas.toBlob((blob) => {
        URL.revokeObjectURL(svgUrl);
        if (blob) resolve({ blob, width: canvas.width, height: canvas.height, scale });
        else reject(new Error(`${fmtLabel} export failed: the browser could not encode the image. Try SVG export instead.`));
      }, mimeType);
    };
    img.onerror = () => fail(`${fmtLabel} export failed. Try saving as JSON instead.`);
    img.src = svgUrl;
  });
}

/**
 * Export the diagram as a standalone, scalable .svg. Reuses the same standalone-SVG pipeline as the raster
 * export (foreignObject→text, CSS-var resolution, line-style inlining, SLDS sprite inlining) but downloads the
 * serialized SVG directly instead of rasterizing it. Transparent by default (no background rect); pass false
 * to bake in the canvas background.
 */
export function exportSVG(transparent = true) {
  const { triggerDownload, dateSuffix, tabNameCb: getTabNameCallback } = pctx;
  try {
    const { svgStr } = buildStandaloneSvg(transparent, { svgFile: true });
    const url = URL.createObjectURL(new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' }));
    const safeName = sanitizeFilenamePart(getTabNameCallback?.(), 'diagram');
    triggerDownload(url, `df_${safeName}_${dateSuffix()}.svg`);
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    showToast('SVG exported ✓', 'success');
  } catch (err) {
    showError(/empty/.test(err.message || '') ? err.message : 'SVG export failed: ' + (err.message || 'unknown error'));
  }
}

/** Resolves once the file is downloaded or the failure reported (never rejects), so Export Selected can await each
 *  diagram before switching to the next. The name is read NOW: the encode is async, and the active tab can change. */
function exportRaster(transparent, format) {
  const { triggerDownload, dateSuffix, tabNameCb: getTabNameCallback } = pctx;
  const ext = format === 'webp' ? 'webp' : 'png';
  const fmtLabel = format.toUpperCase();
  const baseName = sanitizeFilenamePart(getTabNameCallback?.(), 'diagram');
  let pending;
  try { pending = rasterBlob(transparent, format); }
  catch (err) {   // buildStandaloneSvg throws synchronously (empty diagram, a DOM failure)
    showError(/empty/.test(err.message || '') ? err.message : `${fmtLabel} export failed: ` + err.message);
    if (!/empty/.test(err.message || '')) console.error(`SF Diagrams: ${fmtLabel} export failed:`, err);
    return Promise.resolve();
  }
  return pending.then(({ blob, scale }) => {
    if (scale < 1) showToast(`Diagram is large - ${fmtLabel} exported at ${Math.round(scale * 100)}% scale. Use SVG export for full resolution.`, 'info');
    triggerDownload(URL.createObjectURL(blob), `df_${baseName}_${dateSuffix()}.${ext}`);
    showToast(`${fmtLabel} downloaded ✓`, 'success');
  }, (err) => showError(err.message));
}

/**
 * Render the ACTIVE diagram to an image and return it instead of downloading it - the external render request
 * (external-import.js, `type:'render'`) and the skill's render-diagram.mjs CLI use this. Waits for the paper to
 * finish rendering and for web fonts, then runs the same pipeline as the Save menu exports. No toasts.
 * @param {{format?: 'png'|'svg'|'webp', transparent?: boolean}} [opts]
 * @returns {Promise<{format: string, mime: string, dataUrl: string, width: number, height: number}>}
 */
export async function renderImage({ format = 'png', transparent = false } = {}) {
  const fmt = ['png', 'svg', 'webp'].includes(format) ? format : 'png';
  pctx.paper.updateViews?.();             // the paper renders asynchronously; flush every pending view first
  if (document.fonts?.ready) await document.fonts.ready;
  let blob, width, height;
  if (fmt === 'svg') {
    const { svgStr, exportW, exportH } = buildStandaloneSvg(transparent, { svgFile: true });
    blob = new Blob([svgStr], { type: 'image/svg+xml' });
    width = Math.round(exportW); height = Math.round(exportH);
  } else {
    ({ blob, width, height } = await rasterBlob(transparent, fmt));
  }
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('could not encode the image'));
    reader.readAsDataURL(blob);
  });
  return { format: fmt, mime: blob.type, dataUrl, width, height };
}

/**
 * Export an animated GIF of the diagram with flowing connector dashes.
 * Renders multiple frames with varying stroke-dashoffset on link lines,
 * then encodes them as an animated GIF using gifenc.
 */
// Module-level flag — set true while a GIF is being encoded, read by
// toolbar's refreshShareAvailability() so the Save dropdown items disable
// during the long-running encode. Prevents the user from queuing a second
// export on top of the first.
let _gifEncodingInProgress = false;
export function isGifEncodingInProgress() { return _gifEncodingInProgress; }
let _onEncodingChange = null;
export function setGifEncodingListener(fn) { _onEncodingChange = fn; }
function setGifEncoding(state) {
  _gifEncodingInProgress = state;
  _onEncodingChange?.();
}

export async function exportGIF(transparent = false) {
  const { paper, triggerDownload, dateSuffix, tabNameCb: getTabNameCallback } = pctx;
  if (_gifEncodingInProgress) {
    showToast('A GIF export is already running.', 'warning');
    return;
  }
  let progressToastDismiss = null;
  try {
    // LOCAL (model) coords: the clone below strips the pan/zoom transform, so the viewBox must be model-space.
    // getContentBBox (CLIENT coords) only matched at 100% zoom unpanned - any other view state mis-cropped the
    // export and CUT edge content, most visibly connectors (routed stubs/markers reach furthest) (CR).
    const contentBBox = contentAreaWithLabels(paper);
    if (!contentBBox || contentBBox.width === 0) {
      showError('Diagram is empty - nothing to export.');
      return;
    }
    // The name is read NOW, as exportRaster does: the encode awaits between frames, and the active tab can change.
    const gifName = sanitizeFilenamePart(getTabNameCallback?.(), 'diagram');

    // Mark encoding active so the Save dropdown items grey out. The toast is STICKY: it stays until the encode ends
    // (a fixed 12 s closed it mid-encode on big diagrams while Save and Share stayed locked), and its Cancel stops the
    // encode after the current frame. A click on its body does nothing and its x cancels too: either one used to hide
    // the toast while the encode ran on (review S8-3).
    setGifEncoding(true);
    let cancelled = false;
    const cancel = () => { cancelled = true; };
    // Gap 27 (v1.12.0) — toast carries an `.update(msg)` channel so we
    // can rewrite the frame counter in place without flashing the toast
    // in and out per frame. Initial copy is the static fallback for the
    // brief window before the first frame finishes rendering.
    progressToastDismiss = showToast('Generating GIF… 0/12', 'info',
      { sticky: true, dismissOnClick: false, onClose: cancel, action: { label: 'Cancel', onClick: cancel } });

    const padding = 32;
    const exportW = contentBBox.width + padding * 2;
    const exportH = contentBBox.height + padding * 2;
    // 2× for retina on small diagrams, dropping toward 1× as the frame passes GIF_MAX_AREA: every frame is quantized
    // and encoded on the main thread, and a 2× frame of a big diagram (up to 32 Mpx) froze the tab for 10 s or more.
    // Then clamped to the canvas size budget (a per-frame GIF canvas blanks past the same limits as a PNG; gifenc
    // would then encode empty frames). Warn once if the diagram is too large to hold 1×.
    const desired = Math.max(1, Math.min(2, Math.sqrt(GIF_MAX_AREA / (exportW * exportH))));
    const scale = clampExportScale(exportW, exportH, desired);
    if (scale < 1) showToast(`Diagram is large - GIF rendered at ${Math.round(scale * 100)}% scale.`, 'info');
    const canvasW = Math.round(exportW * scale);
    const canvasH = Math.round(exportH * scale);

    // Animation parameters — must match css/canvas.css .df-animate-flow
    const TOTAL_FRAMES = 12;
    const DASH_TOTAL = 12; // stroke-dasharray: 8 4 → total repeat = 12
    const FRAME_DELAY = 50; // ms per frame (12 frames × 50ms = 600ms = one cycle)

    // Determine background color
    const theme = document.documentElement.getAttribute('data-theme');
    const bgColor = transparent ? null : (theme === 'dark' ? '#1A1A1A' : '#FAFAFA');

    // Build the frame SVG ONCE, synchronously, before the first await (same pipeline as exportPNG). Each frame used
    // to re-clone the LIVE canvas after the previous frame's await, so a tab switch, an edit or a theme flip during
    // the encode leaked into the later frames. Only the dash offset differs per frame: a token, replaced per frame.
    // The token names how far that dash travels in one loop (a whole number of its periods, so the loop is seamless).
    const offsetToken = (travel) => `__df_gif_dash_offset_${travel}__`;
    const OFFSET_TOKEN_RE = /__df_gif_dash_offset_([\d.]+)__/g;
    // A dasharray's period: the sum of its lengths, twice that for an odd count (SVG repeats the list). 0 = solid.
    const dashPeriod = (dash) => {
      const parts = String(dash || '').trim().split(/[\s,]+/).map(parseFloat);
      if (!parts.length || parts.some((n) => !(n >= 0))) return 0;
      const sum = parts.reduce((a, b) => a + b, 0);
      return parts.length % 2 ? sum * 2 : sum;
    };
    function buildFrameTemplate() {
      const svgClone = cloneCanvasSvg(paper);
      svgClone.setAttribute('width', exportW);
      svgClone.setAttribute('height', exportH);
      svgClone.setAttribute('viewBox',
        `${contentBBox.x - padding} ${contentBBox.y - padding} ${exportW} ${exportH}`
      );
      // JointJS v4 carries the pan/zoom matrix on .joint-layers (v3 used .joint-viewport); strip BOTH so the
      // export renders at MODEL scale regardless of the current zoom/pan (else a panned/zoomed canvas crops wrong).
      svgClone.querySelectorAll('.joint-layers, .joint-viewport').forEach((el) => el.removeAttribute('transform'));
      stripEditorChrome(svgClone);
      inlineReferencedSprites(svgClone);
      replaceForeignObjects(svgClone);
      resolveCssVars(svgClone);
      applyLineStyleInline(svgClone, transparent);

      svgClone.querySelectorAll('.joint-link [joint-selector="line"]').forEach(line => {
        if (transparent) {
          // No background to erase to: dash the line itself, so the gaps are truly transparent (the eraser below
          // painted them white). Same trade-off as the transparent PNG: Safari can leak the dash into open-stroke
          // markers (applyLineStyleInline). A line with its own style (dashed, dotted: applyLineStyleInline above)
          // keeps it and moves only its offset, about as far per frame as the 8 4 dash; the 8 4 overwrote it, so a
          // dotted reply animated like a solid call (review S8-6).
          const period = dashPeriod(line.getAttribute('stroke-dasharray'));
          if (period > 0) {
            line.setAttribute('stroke-dashoffset', offsetToken(period * Math.max(1, Math.round(DASH_TOTAL / period))));
          } else {
            line.setAttribute('stroke-dasharray', '8 4');
            line.setAttribute('stroke-dashoffset', offsetToken(DASH_TOTAL));
          }
          return;
        }
        // Inverse-masking approach: clone each link line ON TOP without markers,
        // paint background-coloured dashes that "erase" sections of the solid
        // original line underneath.  This avoids Safari's marker inheritance bug.
        const overlay = line.cloneNode(false);
        overlay.removeAttribute('marker-start');
        overlay.removeAttribute('marker-end');
        overlay.removeAttribute('marker-mid');
        overlay.removeAttribute('joint-selector');
        overlay.setAttribute('stroke', bgColor);
        overlay.setAttribute('stroke-dasharray', '4 8');
        overlay.setAttribute('stroke-dashoffset', offsetToken(DASH_TOTAL));
        line.parentNode.insertBefore(overlay, line.nextSibling);
      });
      return new XMLSerializer().serializeToString(svgClone);
    }
    const frameTemplate = buildFrameTemplate();

    // Render a single frame: set the dash offset, rasterise to canvas
    function renderFrame(frameIndex) {
      return new Promise((resolve, reject) => {
        // travel -> 0 over the loop (DASH_TOTAL 12 gives 12, 11, ... 1, as the CSS keyframes run 12 -> 0).
        const svgStr = frameTemplate.replace(OFFSET_TOKEN_RE, (_, travel) => String((Number(travel) * (TOTAL_FRAMES - frameIndex)) / TOTAL_FRAMES));
        const svgBlob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' });
        const svgUrl = URL.createObjectURL(svgBlob);

        const img = new Image();
        img.onload = () => {
          // Every failure REJECTS: a throw here used to leave the frame promise pending forever, so exportGIF never
          // reached its `finally` and the in-progress flag kept Save and Share disabled until a reload (audit 2026-09-23).
          try {
            const canvas = document.createElement('canvas');
            canvas.width = canvasW;
            canvas.height = canvasH;
            const ctx = canvas.getContext('2d');
            if (!ctx) throw new Error('This browser could not allocate a canvas that large.');

            if (bgColor) {
              ctx.fillStyle = bgColor;
              ctx.fillRect(0, 0, canvasW, canvasH);
            }

            ctx.scale(scale, scale);
            ctx.drawImage(img, 0, 0, exportW, exportH);

            const imageData = ctx.getImageData(0, 0, canvasW, canvasH);
            // Release the backing store now - 12 frames of a large canvas otherwise wait for GC (iOS has a hard cap).
            canvas.width = 0; canvas.height = 0;
            URL.revokeObjectURL(svgUrl);
            resolve(imageData.data);
          } catch (err) { URL.revokeObjectURL(svgUrl); reject(err); }
        };
        img.onerror = () => {
          URL.revokeObjectURL(svgUrl);
          reject(new Error('Frame rendering failed'));
        };
        img.src = svgUrl;
      });
    }

    // Render all frames and encode GIF
    const gif = GIFEncoder();

    for (let i = 0; i < TOTAL_FRAMES; i++) {
      const rgba = await renderFrame(i);
      if (cancelled) break;   // the Cancel click lands while a frame decodes
      const palette = quantize(rgba, 256, { format: 'rgba4444' });
      const index = applyPalette(rgba, palette, 'rgba4444');

      const writeOpts = { palette, delay: FRAME_DELAY };
      if (transparent) {
        // Find the transparent entry in palette (closest to [0,0,0,0])
        let tIdx = 0;
        let minDist = Infinity;
        for (let p = 0; p < palette.length; p++) {
          const a = palette[p][3];
          // Prefer fully transparent pixels
          if (a === 0) { tIdx = p; minDist = 0; break; }
          const dist = a; // lower alpha = more transparent
          if (dist < minDist) { minDist = dist; tIdx = p; }
        }
        writeOpts.transparent = true;
        writeOpts.transparentIndex = tIdx;
      }

      gif.writeFrame(index, canvasW, canvasH, writeOpts);

      // Gap 27 (v1.12.0) — push the post-frame counter to the toast so
      // users see steady progress (1/12, 2/12, …) instead of a static
      // spinner. Update happens AFTER writeFrame so the displayed
      // number always matches a frame that's fully encoded into the
      // GIF buffer — no "lying about progress" if the encode crashes
      // mid-loop. Update is a single textContent write, ~microseconds.
      progressToastDismiss?.update?.(`Generating GIF… ${i + 1}/${TOTAL_FRAMES}`);
    }
    if (cancelled) {
      progressToastDismiss?.();
      showToast('GIF export cancelled.', 'info');
      return;   // the finally releases the Save / Share lock
    }

    // Final palette + container assembly step. Quick, but worth telling
    // the user something's still happening so the last counter doesn't
    // sit there for a beat while finish() runs.
    progressToastDismiss?.update?.('Finalising GIF…');
    gif.finish();
    const bytes = gif.bytes();
    const blob = new Blob([bytes], { type: 'image/gif' });
    triggerDownload(URL.createObjectURL(blob), `df_${gifName}_${dateSuffix()}.gif`);
    progressToastDismiss?.();
    showToast('GIF downloaded ✓', 'success');

  } catch (err) {
    progressToastDismiss?.();
    showError('GIF export failed: ' + err.message);
    console.error('SF Diagrams: GIF export failed:', err);
  } finally {
    // ALWAYS clear the in-progress flag, even if encoding threw — otherwise
    // the Save dropdown stays disabled forever after a failed encode.
    setGifEncoding(false);
  }
}

/**
 * Replace <foreignObject> elements with equivalent SVG <text> elements.
 * Browsers block HTML content inside SVG when rendering from Blob URLs
 * (used by the Image→Canvas PNG export pipeline) as a security measure.
 */
function replaceForeignObjects(svgRoot) {
  const SVG_NS = 'http://www.w3.org/2000/svg';
  // CR-6.1 inline-markdown tag → tspan attribute mapping for the new
  // sf.TextLabel / sf.Note foreignObjects. Browsers won't render HTML in an
  // SVG Blob URL, so we walk each FO's HTML tree, build (text, marks[]) runs,
  // word-wrap them across lines, and emit per-segment tspans with the marks
  // applied. Inline tags outside this whitelist degrade to plain text.
  const MARK_TO_TSPAN = Object.assign(Object.create(null), {
    strong: { 'font-weight': 'bold' },
    b:      { 'font-weight': 'bold' },
    em:     { 'font-style': 'italic' },
    i:      { 'font-style': 'italic' },
    del:    { 'text-decoration': 'line-through' },
    s:      { 'text-decoration': 'line-through' },
    code:   { 'font-family': 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', 'fill': '#C8553D' },
  });
  // Approximate per-char width contribution by font-style. SVG text in raster
  // export is laid out by char count, so the wrap calc cares only about
  // relative width — bold and code take more space; italic about the same.
  const charWidthMultiplier = (marks) => {
    let mult = 1;
    if (marks.includes('strong') || marks.includes('b') || marks.includes('code')) mult *= 1.05;
    return mult;
  };
  // MEASURED widths (1.25.3). The live cell wraps with the browser's real metrics, and a table sizes its rows from
  // that wrap; the per-character guess below wrapped differently, so exported text spilled into the next row and an
  // unbreakable value (an API name) ran past its cell. Found rendering a converted flow's facts table with the skill
  // CLI. A canvas measures in the cell's own font; the guess remains only where no canvas exists.
  const measureCtx = (() => { try { return document.createElement('canvas').getContext('2d'); } catch { return null; } })();
  const CODE_FONT = MARK_TO_TSPAN.code['font-family'];

  // Walk a foreignObject's HTML subtree, returning an ordered array of
  // text runs. Each run carries the markdown marks active on it (e.g.
  // ['strong'], ['code']). `<br>` elements become explicit '\n' tokens so
  // the line-wrap below treats them as hard breaks; inline whitespace is
  // preserved.
  function collectRuns(node, marks, runs) {
    if (node.nodeType === 3) { // text node
      runs.push({ text: node.nodeValue, marks: marks.slice() });
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = node.localName.toLowerCase();
    if (tag === 'br') {
      runs.push({ text: '\n', marks: marks.slice() });
      return;
    }
    const nextMarks = MARK_TO_TSPAN[tag] ? marks.concat(tag) : marks;
    for (const child of node.childNodes) collectRuns(child, nextMarks, runs);
  }

  for (const fo of [...svgRoot.querySelectorAll('foreignObject')]) {
    const x = parseFloat(fo.getAttribute('x') || '0');
    const y = parseFloat(fo.getAttribute('y') || '0');
    const w = parseFloat(fo.getAttribute('width') || '100');
    const h = parseFloat(fo.getAttribute('height') || '100');

    const htmlChild = fo.querySelector('div, p, span');
    if (!htmlChild || !htmlChild.textContent.trim()) { fo.remove(); continue; }

    // Style: read from the HTML child's inline style, with sensible fallbacks.
    const cs = htmlChild.style;
    const fontSize = parseFloat(cs.fontSize) || 9;
    const fontFamily = cs.fontFamily || 'system-ui, -apple-system, sans-serif';
    const fill = cs.color || '#888888';
    const fontWeight = cs.fontWeight || 'normal';
    const textAlign = cs.textAlign || 'left';
    const lineHeight = 1.3;
    const charWidth = fontSize * 0.52;
    const maxChars = Math.max(4, Math.floor(w / charWidth));
    // Width of a token, in the same units as the line limit: px when measured, character cells otherwise.
    const limit = measureCtx ? w : maxChars;
    const widthOf = (text, marks) => {
      if (!measureCtx) return text.length * charWidthMultiplier(marks);
      const bold = marks.includes('strong') || marks.includes('b');
      const italic = marks.includes('em') || marks.includes('i');
      measureCtx.font = `${italic ? 'italic ' : ''}${bold ? 'bold' : fontWeight} ${fontSize}px ${marks.includes('code') ? CODE_FONT : fontFamily}`;
      return measureCtx.measureText(text).width;
    };

    // Tokenize the HTML into formatted runs.
    const runs = [];
    collectRuns(htmlChild, [], runs);

    // Word-wrap across runs: split each run into words while preserving marks
    // per-word, then greedy-pack into lines. Each line is an array of segments
    // [{ text, marks }] which become per-segment tspans.
    const lines = [[]];
    let lineWidth = 0;
    const pushSegment = (text, marks) => {
      if (!text) return;
      const segWidth = widthOf(text, marks);
      const lastLine = lines[lines.length - 1];
      lineWidth += segWidth;
      // Merge with previous segment if same marks (avoid tspan fragmentation
      // for plain text broken only by tokenisation).
      const last = lastLine[lastLine.length - 1];
      if (last && JSON.stringify(last.marks) === JSON.stringify(marks)) {
        last.text += text;
      } else {
        lastLine.push({ text, marks });
      }
    };
    const breakLine = () => {
      lines.push([]);
      lineWidth = 0;
    };
    for (const run of runs) {
      // Preserve explicit '\n' in the source text as hard breaks.
      const parts = run.text.split(/(\n)/);
      for (const part of parts) {
        if (part === '\n') { breakLine(); continue; }
        if (!part) continue;
        // Split on whitespace boundaries, keeping spaces.
        const tokens = part.split(/(\s+)/).filter(t => t.length > 0);
        for (const tok of tokens) {
          const tokWidth = widthOf(tok, run.marks);
          // If the token overflows the current line and the line isn't empty,
          // wrap. Whitespace tokens at line-start are swallowed.
          const onlyWhitespace = /^\s+$/.test(tok);
          if (lineWidth > 0 && lineWidth + tokWidth > limit) {
            breakLine();
            if (onlyWhitespace) continue;
          }
          // A single token wider than the whole line (an API name, a URL) is split by character, as the cell's
          // `word-break: break-word` splits it live - otherwise it ran past the cell on one line.
          if (!onlyWhitespace && tokWidth > limit) {
            let chunk = '';
            for (const ch of tok) {
              if (chunk && lineWidth + widthOf(chunk + ch, run.marks) > limit) {
                pushSegment(chunk, run.marks);
                breakLine();
                chunk = '';
              }
              chunk += ch;
            }
            pushSegment(chunk, run.marks);
            continue;
          }
          pushSegment(tok, run.marks);
        }
      }
    }

    // Clamp to maxLines (4) when the FO is short, matching the original
    // -webkit-line-clamp:4 visual. For full-height FOs (TextLabel/Note body),
    // compute from height/lineHeight so multi-line notes don't get truncated.
    // +1 px: a Note sizes its body from scrollHeight, an integer that rounds 7 x 14.3 = 100.1 px DOWN to 100, so a
    // plain floor dropped the last line of a fitted 7-, 8-, 11- or 14-line note to "…" (1.25.3, a skill user's report).
    const fitLines = Math.max(1, Math.floor((h + 1) / (fontSize * lineHeight))) || 1;
    const maxLines = Math.max(fitLines, 4);
    const visibleLines = lines.slice(0, maxLines);
    if (lines.length > maxLines) {
      const last = visibleLines[visibleLines.length - 1];
      if (last && last.length) {
        const tail = last[last.length - 1];
        tail.text = tail.text.replace(/.$/, '…');
      }
    }

    // Build the SVG <text> with per-line + per-segment tspans.
    const textEl = document.createElementNS(SVG_NS, 'text');
    // Vertical alignment within the FO box — match the frame's flexbox so the
    // raster text lands where the live HTML does: flex-end bottom-anchors (the
    // sf.Line caption, which otherwise exports ~a band-height too high), center
    // middles (TextLabel / Annotation), default/none tops (Note).
    const lineHeightPx = fontSize * lineHeight;
    const textBlockH = visibleLines.length * lineHeightPx;
    const alignItems = (cs.alignItems || '').trim();
    let topY = y;
    if (alignItems === 'flex-end') topY = y + h - textBlockH;
    else if (alignItems === 'center') topY = y + (h - textBlockH) / 2;
    textEl.setAttribute('x', String(x));
    // The first baseline where the live HTML puts it: a CSS line box sets the font's ascent + descent in the middle of
    // the line height, so the baseline is half the leading plus the ascent below the line's top (1.30.0; a handoff from
    // the diagram sessions, 2026-12-08). A flat fontSize * 1.2 put it about 0.2 em low at line-height 1.3: a
    // TextLabel's text exported 3 px below its canvas spot at 13 px and 6 px at 24 px. The font's own box comes from
    // the canvas; a browser without fontBoundingBox* keeps the old 1.2 em.
    let baseline = fontSize * 1.2;
    if (measureCtx) {
      measureCtx.font = `${fontWeight} ${fontSize}px ${fontFamily}`;
      const m = measureCtx.measureText('Hg');
      const asc = m.fontBoundingBoxAscent, desc = m.fontBoundingBoxDescent;
      if (asc > 0 && desc >= 0) baseline = (lineHeightPx - (asc + desc)) / 2 + asc;
    }
    textEl.setAttribute('y', String(topY + baseline));
    // Preserve the FO's own transform — e.g. the Annotation label's counter-
    // rotation that keeps the text horizontal while the bracket is rotated. The
    // <text> replaces the FO in the same parent group, so the identical local-
    // coordinate transform reproduces the on-canvas orientation.
    const foTransform = fo.getAttribute('transform');
    if (foTransform) textEl.setAttribute('transform', foTransform);
    textEl.setAttribute('font-size', String(fontSize));
    textEl.setAttribute('font-family', fontFamily);
    textEl.setAttribute('fill', fill);
    if (fontWeight && fontWeight !== 'normal') textEl.setAttribute('font-weight', fontWeight);
    if (textAlign === 'center') textEl.setAttribute('text-anchor', 'middle');
    else if (textAlign === 'right') textEl.setAttribute('text-anchor', 'end');

    const lineXOffset = textAlign === 'center' ? w / 2 : textAlign === 'right' ? w : 0;
    visibleLines.forEach((line, i) => {
      if (line.length === 0) {
        // Empty line (hard break) — still consume vertical space.
        const tspan = document.createElementNS(SVG_NS, 'tspan');
        tspan.setAttribute('x', String(x + lineXOffset));
        tspan.setAttribute('dy', i === 0 ? '0' : String(fontSize * lineHeight));
        tspan.textContent = ' ';
        textEl.appendChild(tspan);
        return;
      }
      line.forEach((seg, j) => {
        const tspan = document.createElementNS(SVG_NS, 'tspan');
        // Each line's FIRST tspan carries x + dy so the whole line begins at
        // the correct horizontal anchor and drops to the next baseline.
        // Continuation tspans on the same line inherit position.
        if (j === 0) {
          tspan.setAttribute('x', String(x + lineXOffset));
          tspan.setAttribute('dy', i === 0 ? '0' : String(fontSize * lineHeight));
        }
        for (const mark of seg.marks) {
          const tspanAttrs = MARK_TO_TSPAN[mark];
          if (!tspanAttrs) continue;
          for (const [k, v] of Object.entries(tspanAttrs)) {
            tspan.setAttribute(k, v);
          }
        }
        tspan.textContent = seg.text;
        textEl.appendChild(tspan);
      });
    });

    fo.parentNode.replaceChild(textEl, fo);
  }
}

/**
 * Walk all elements in an SVG clone and replace CSS var() references with
 * their computed values.  Standalone SVG images (Blob URLs) cannot access
 * the page's CSS custom properties, so every attribute and inline-style that
 * uses var(--…) must be resolved to a concrete colour / value before export.
 */
function resolveCssVars(svgRoot) {
  const cs = getComputedStyle(document.documentElement);

  // Cache resolved values to avoid repeated getComputedStyle calls
  const cache = new Map();
  function resolve(varExpr) {
    if (cache.has(varExpr)) return cache.get(varExpr);
    const val = resolveVars(varExpr, 0);
    cache.set(varExpr, val);
    return val;
  }
  // Every var(--name, fallback) in a value, with BALANCED parentheses: the fallback may itself contain parentheses
  // (rgba(0,0,0,0.06)) or another var(). The old `([^)]+)` capture stopped at the first `)`, so a light-theme export
  // of a BPMN pool wrote fill="rgba(0,0,0,0.06" - invalid, so the header painted in the default colour (audit
  // 2026-09-23).
  function resolveVars(str, depth) {
    if (depth > 8 || !str.includes('var(')) return str;
    let out = '', i = 0;
    while (i < str.length) {
      const j = str.indexOf('var(', i);
      if (j < 0) { out += str.slice(i); break; }
      out += str.slice(i, j);
      let k = j + 4, open = 1;
      while (k < str.length && open > 0) { if (str[k] === '(') open++; else if (str[k] === ')') open--; k++; }
      const inner = str.slice(j + 4, open === 0 ? k - 1 : k);
      const comma = inner.indexOf(',');
      const name = (comma < 0 ? inner : inner.slice(0, comma)).trim();
      const fallback = comma < 0 ? '' : inner.slice(comma + 1).trim();
      out += cs.getPropertyValue(name).trim() || resolveVars(fallback, depth + 1);
      i = k;
    }
    return out.trim();
  }

  // Attributes that may contain colour var() references
  const COLOR_ATTRS = ['fill', 'stroke', 'color', 'stop-color', 'flood-color'];

  const walker = document.createTreeWalker(svgRoot, NodeFilter.SHOW_ELEMENT);
  let node = walker.currentNode;
  while (node) {
    // Resolve attributes
    for (const attr of COLOR_ATTRS) {
      const v = node.getAttribute(attr);
      if (v && v.includes('var(')) {
        node.setAttribute(attr, resolve(v));
      }
    }
    // Resolve inline style properties
    if (node.style) {
      for (const attr of COLOR_ATTRS) {
        const sv = node.style.getPropertyValue(attr);
        if (sv && sv.includes('var(')) {
          node.style.setProperty(attr, resolve(sv));
        }
      }
      // Also check common non-colour style properties
      const bg = node.style.getPropertyValue('background');
      if (bg && bg.includes('var(')) node.style.setProperty('background', resolve(bg));
      const bgColor = node.style.getPropertyValue('background-color');
      if (bgColor && bgColor.includes('var(')) node.style.setProperty('background-color', resolve(bgColor));
    }
    node = walker.nextNode();
  }
}

/**
 * Bake the runtime "bg-coloured overlay clone" dashing technique into a
 * standalone SVG export. The runtime overlays rely on a CSS rule
 * (`.df-line-style-overlay { stroke: var(--bg-canvas) !important; }`) which
 * doesn't apply in a Blob-URL SVG, so the overlay would either lose its
 * stroke or render in the line's own colour. We resolve the canvas bg
 * colour and set it inline on every overlay clone so the same masking
 * effect that works on canvas survives rasterisation.
 *
 * For transparent exports there is no background colour to "blend" the
 * dashes into; we strip the overlays and fall back to writing
 * `stroke-dasharray` inline on the link <path>. This is the only way to
 * produce true transparent gaps in the stroke. Trade-off: in Safari, the
 * line's dasharray can leak into open-stroke markers (lineArrow, ER
 * notation) — a documented Safari quirk that doesn't surface on
 * non-transparent exports because we don't put dasharray on the line at all.
 */
function applyLineStyleInline(svgRoot, transparent) {
  const { graph } = pctx;
  if (!graph) return;

  if (transparent) {
    // True transparent gaps require dasharray on the line itself.
    svgRoot.querySelectorAll('.df-line-style-overlay').forEach(el => el.remove());
    for (const link of graph.getLinks()) {
      const style = link.prop('lineStyle');
      if (!style || style === 'none') continue;
      const linkEl = svgRoot.querySelector(`.joint-link[model-id="${link.id}"]`);
      if (!linkEl) continue;
      const lineEl = linkEl.querySelector('[joint-selector="line"]');
      if (!lineEl) continue;
      lineEl.setAttribute('stroke-dasharray', style);
    }
    return;
  }

  // Non-transparent: preserve the overlay-based technique. Resolve the
  // canvas bg colour once and bake it into every overlay's stroke attribute
  // so the standalone SVG renders the dashes correctly.
  const root = document.documentElement;
  const theme = root.getAttribute('data-theme');
  const cs = getComputedStyle(root);
  const bgCanvas = cs.getPropertyValue('--bg-canvas').trim() || (theme === 'dark' ? '#1A1A1A' : '#FAFAFA');
  svgRoot.querySelectorAll('.df-line-style-overlay').forEach(overlay => {
    // Over a Flow connector's Highlight State band the gaps erase to the band as it shows over the canvas (the
    // canvas does it with color-mix, css/canvas.css), so the band has no dark stripe in the export either.
    const [band, mix] = (overlay.getAttribute('data-band') || '').split(' ');
    overlay.setAttribute('stroke', (band && mixHex(band, bgCanvas, parseFloat(mix) / 100)) || bgCanvas);
    overlay.removeAttribute('style');
  });
}

/** `a` laid over `b` at opacity `t`, for two hex colours (#rgb or #rrggbb); null when either is not a hex. */
function mixHex(a, b, t) {
  const rgb = (h) => {
    const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(h).trim());
    if (!m) return null;
    const x = m[1].length === 3 ? m[1].replace(/./g, (c) => c + c) : m[1];
    return [0, 2, 4].map((i) => parseInt(x.slice(i, i + 2), 16));
  };
  const [p, q] = [rgb(a), rgb(b)];
  if (!p || !q || !Number.isFinite(t)) return null;
  return '#' + p.map((v, i) => Math.round(v * t + q[i] * (1 - t)).toString(16).padStart(2, '0')).join('');
}

// ── URL Sharing ─────────────────────────────────────────────────────

