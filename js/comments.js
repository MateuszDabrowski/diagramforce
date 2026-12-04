// comments.js - review comments on shapes (1.29.0). A comment is a Note (sf.Note) that carries a `comment` prop:
//
//   comment: { for: <cell id - a shape or a connector>, author: string, createdAt: ISO string, resolved: boolean, hidden: boolean,
//              replies?: [{ author: string, createdAt: ISO string, text: string }] }
//
// A thread is ONE card (1.29.0): the comment's text is the Note's description, and its replies render under it
// (js/shapes/core.js NoteView._displayText), so an export of a review carries the whole conversation.
//
// It is a Note on purpose (owner, 2026-11-29: "leverage the Note element"): every Note behaviour - the markdown body,
// the inline editor, auto size, colours, icons, migration, exports - applies unchanged, and this module adds only
// what makes a Note a comment:
//   - the dashed line to the commented shape, drawn by the Note's own view (js/shapes/core.js renderComment), so it
//     exports with the comment and hides with it, and no router, layout, table or check ever sees a link;
//   - the header ("Author · 30 Nov 2026", led by a tick once resolved), kept in step with the prop;
//   - follow-on-move: a comment keeps its place beside its shape when the shape moves, by drag or by Auto Layout
//     (owner: "move with the shape"), unless it is moving anyway - selected together with the shape, or inside a container
//     being dragged - or undo / redo is replaying positions it recorded itself;
//   - Show comments: one View toggle writes `hidden` on every comment, so it saves with the diagram and exports,
//     share links and embeds follow it (owner: "follow Show comments").
// The author is the Drive account's name when one is connected, else a name asked once and kept in this browser.
import * as history from './history.js?v=1.29.2';
// selection is INJECTED (deps.selectedIds), not imported: the context menu imports this module, and selection.js imports
// the context menu.
import { buildModal } from './feedback.js?v=1.29.2';
import { cctx } from './canvas/context.js?v=1.29.2';   // leaf context object: fitToCells to frame a thread
import { ganttTimelineFor } from './gantt-layout.js?v=1.29.2';
import { getIconDataUri } from './icons.js?v=1.29.2';

/** A comment's colours: a cool blue beside the Note's yellow, so the two read apart at a glance. */
export const COMMENT_STYLE = Object.freeze({ fill: '#E8F1FC', stroke: '#8AB0E6', ink: '#1D3A63', text: '#29476E' });
// 120 tall: the Note's own floor. Created shorter, the Note's grow-to-fit raised the model to 120 from inside its render,
// and the body stayed drawn at the old height while the line started from the new one.
export const COMMENT_SIZE = Object.freeze({ width: 240, height: 120 });
const AUTHOR_KEY = 'df.commentAuthor';

let graph = null, paper = null;
let deps = { editText: null, select: null, clearSelection: null, refresh: null, selectedIds: () => [], authorSource: () => '' };
const getSelectedIds = () => { try { return deps.selectedIds?.() || []; } catch { return []; } };
const byTarget = new Map();   // target id -> Set of comment ids, rebuilt on add / remove / change:comment

// A Gantt bar, phase, milestone or marker (1.29.0): its comments live ABOVE its timeline, not beside it (beside a
// bar is on top of the other rows), and they follow the element only sideways while it moves inside the timeline.
const GANTT_ITEMS = new Set(['sf.GanttTask', 'sf.GanttGroup', 'sf.GanttMilestone', 'sf.GanttMarker']);
const ganttTimelineOf = (cell) => (GANTT_ITEMS.has(cell?.get?.('type')) ? ganttTimelineFor(cell) : null);
export const isComment = (cell) => !!cell && cell.get?.('type') === 'sf.Note' && !!cell.get('comment');
export const commentTargetId = (cell) => (isComment(cell) ? cell.get('comment').for || null : null);

/** The comments on a shape, in the order they were added. */
export function commentsOf(targetId) {
  const ids = byTarget.get(targetId);
  return ids ? [...ids].map((id) => graph.getCell(id)).filter(Boolean) : [];
}

function formatDate(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}
/** The header line: "Ana · 30 Nov 2026", led by a tick once resolved ("✓ Ana · 30 Nov 2026"). The tick and the fade say
 *  resolved; the word did not fit beside a name and a date on a 240px card. */
export function commentHeader(c) {
  const text = [c?.author || '', c?.createdAt ? formatDate(c.createdAt) : ''].filter(Boolean).join(' · ') || 'Comment';
  return c?.resolved ? `✓ ${text}` : text;
}

function reindex() {
  byTarget.clear();
  for (const el of graph.getElements()) {
    const t = commentTargetId(el);
    if (!t) continue;
    if (!byTarget.has(t)) byTarget.set(t, new Set());
    byTarget.get(t).add(el.id);
  }
}
const redraw = (cell) => { try { paper?.findViewByModel(cell)?.renderComment?.(); } catch { /* an unrendered view redraws on render */ } };
const redrawAll = () => { for (const el of graph.getElements()) if (isComment(el)) redraw(el); };
const syncHeader = (cell) => { const h = commentHeader(cell.get('comment')); if (cell.attr('label/text') !== h) cell.attr('label/text', h); };

/** Comments on connectors: their line ends on the ROUTED path, which the paper computes as it renders. */
const redrawLinkComments = () => {
  for (const [targetId] of byTarget) { const t = graph.getCell(targetId); if (t?.isLink?.()) for (const c of commentsOf(targetId)) redraw(c); }
};

export function init(_graph, _paper, _deps = {}) {
  graph = _graph; paper = _paper; deps = { ...deps, ..._deps };
  reindex();
  paper.on('render:done', redrawLinkComments);
  graph.on('change:source change:target change:vertices change:router change:connector', (cell) => {
    if (cell.isLink?.() && byTarget.has(cell.id)) requestAnimationFrame(redrawLinkComments);
  });
  graph.on('reset', () => { reindex(); marked = new Set(); faded = new Set(); queueMicrotask(redrawAll); });
  graph.on('add remove', (cell) => {
    if (cell.isLink?.()) { if (byTarget.has(cell.id)) requestAnimationFrame(() => { for (const c of commentsOf(cell.id)) redraw(c); }); return; }
    if (!cell.isElement?.()) return;
    reindex();
    // A shape coming back (undo of a delete) or going away moves its comments' lines; a new comment draws its own.
    if (isComment(cell)) redraw(cell); else for (const c of commentsOf(cell.id)) redraw(c);
    if (!isComment(cell) && byTarget.size) queueMicrotask(redrawAll);
    if (isComment(cell)) markSelectionComments();   // a comment added to (or removed from) the selected shape
  });
  graph.on('change:comment', (cell) => { if (!isComment(cell)) return; reindex(); syncHeader(cell); redraw(cell); markSelectionComments(); });
  graph.on('change:size change:angle', (cell) => {
    if (!cell.isElement?.()) return;
    if (isComment(cell)) redraw(cell); else for (const c of commentsOf(cell.id)) redraw(c);
  });
  graph.on('change:position', (cell, pos, opt = {}) => {
    if (!cell.isElement?.()) return;
    if (isComment(cell)) { redraw(cell); return; }
    const prev = cell.previous('position');
    // A comment on a CONNECTOR follows the connector's middle: each end that moves carries it half the distance, so a
    // shape moving drags it half way and both ends moving (a layout, a selection) carry it all the way.
    if (prev && !history.isUndoRedoActive() && byTarget.size) {
      const dx = pos.x - prev.x, dy = pos.y - prev.y;
      if (dx || dy) {
        const selected = new Set(getSelectedIds());
        for (const link of graph.getConnectedLinks(cell)) {
          for (const c of commentsOf(link.id)) {
            if (selected.has(c.id) && selected.has(cell.id)) continue;
            c.translate(dx / 2, dy / 2, { commentFollow: true });
          }
        }
      }
    }
    const mine = commentsOf(cell.id);
    if (!mine.length) return;
    // SYNCHRONOUS, so a move inside Auto Layout's recordPositionsBatch lands in the same undo step as the shape's.
    if (prev && !history.isUndoRedoActive()) {
      const dx = pos.x - prev.x, dy = pos.y - prev.y;
      if (dx || dy) {
        const selected = new Set(getSelectedIds());
        // JointJS stamps a moved element's OWN id as translateBy; only another id is a container carrying it.
        const carrier = opt.translateBy && opt.translateBy !== cell.id ? graph.getCell(opt.translateBy) : null;
        const tl = !carrier && ganttTimelineOf(cell);   // a bar moving INSIDE its timeline, not with it
        for (const c of mine) {
          if (selected.has(c.id) && selected.has(cell.id)) continue;             // both moving with the selection
          if (carrier && c.isEmbeddedIn?.(carrier, { deep: true })) continue;    // moving with its container
          // A comment above the timeline stays above it: a row change would pull it into the header.
          const above = tl && c.position().y + c.size().height <= tl.position().y;
          c.translate(dx, above ? 0 : dy, { commentFollow: true });
        }
      }
    }
    for (const c of mine) redraw(c);
  });
}

// ── The selection's comments ────────────────────────────────────────────────────────────────────────────────────
// Selecting a shape or connector picks out its comments (owner, 2026-12-03: "highlight that comment or mark visually that
// it is comment for currently selected element"): their line turns solid in the selection colour, and every OTHER comment
// fades (owner's pick of four rendered options, 2026-12-04: "D looks best"), so in a diagram full of comments the
// selection's own read by elimination. Nothing fades when the selection has no comment. Classes drawn by page CSS
// (css/canvas.css), so an export, which carries no page CSS, never shows either.
const FOR_SELECTED = 'df-comment--for-selected', FADED = 'df-comment--faded';
let marked = new Set(), faded = new Set();
export function markSelectionComments(ids = getSelectedIds()) {
  if (!graph || !paper) return;
  const sel = new Set(ids), next = new Set(), fade = new Set();
  for (const id of sel) for (const c of commentsOf(id)) if (!sel.has(c.id)) next.add(c.id);
  if (next.size) for (const el of graph.getElements()) if (isComment(el) && !next.has(el.id) && !sel.has(el.id)) fade.add(el.id);
  const apply = (was, now, cls) => {
    for (const id of was) if (!now.has(id)) paper.findViewByModel(id)?.el?.classList.remove(cls);
    for (const id of now) paper.findViewByModel(id)?.el?.classList.add(cls);
  };
  apply(marked, next, FOR_SELECTED);
  apply(faded, fade, FADED);
  marked = next; faded = fade;
}

// ── Author ──────────────────────────────────────────────────────────────────────────────────────────────────────
let askedThisSession = false;
const storedAuthor = () => { try { return localStorage.getItem(AUTHOR_KEY) || ''; } catch { return ''; } };
export function rememberAuthor(name) { try { if (name) localStorage.setItem(AUTHOR_KEY, name); } catch { /* private mode */ } }

/** The Drive account's name, else the remembered one, else asked once (a skip is not asked again this session). */
async function resolveAuthor() {
  const drive = String(deps.authorSource?.() || '').trim();
  if (drive) return drive;
  const stored = storedAuthor();
  if (stored || askedThisSession) return stored;
  askedThisSession = true;
  return new Promise((resolve) => {
    let value = '';
    const { body, footer, close } = buildModal({
      title: 'Your name on comments', className: 'df-comment-author', width: '380px', zIndex: 10010,
      bodyHtml: '<p class="df-comment-author__intro">Each comment shows who wrote it. Diagramforce keeps this name in this browser, '
        + 'and you can change it on any comment.</p>'
        + '<input type="text" class="df-comment-author__input" maxlength="80" placeholder="Your name" aria-label="Your name">',
      footerHtml: '<button class="df-modal__btn df-comment-author__skip">Skip</button>'
        + '<button class="df-modal__btn df-modal__btn--primary df-comment-author__ok">Save</button>',
      onClose: () => resolve(value),
    });
    const input = body.querySelector('input');
    const ok = () => { value = input.value.trim(); rememberAuthor(value); close(); };
    footer.querySelector('.df-comment-author__ok').addEventListener('click', ok);
    footer.querySelector('.df-comment-author__skip').addEventListener('click', () => { value = ''; close(); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ok(); } });
    input.focus();
  });
}

// ── Actions ─────────────────────────────────────────────────────────────────────────────────────────────────────
/** Add a comment on `target`, beside it (below its earlier comments), select it and open its text for typing. */
export async function addComment(target, { edit = true } = {}) {
  if (!graph || !(target?.isElement?.() || target?.isLink?.()) || isComment(target)) return null;
  const author = await resolveAuthor();
  if (!graph.getCell(target.id)) return null;   // the shape went away while the name was asked
  const earlier = commentsOf(target.id);
  let x, y;
  if (target.isLink()) {
    // Above and right of the connector's middle (its routed path; the straight middle of its ends before it renders).
    let mid = null;
    try { mid = paper.requireView?.(target)?.getPointAtRatio?.(0.5) || null; } catch { mid = null; }
    if (!mid) {
      const s = graph.getCell(target.get('source')?.id)?.getBBox()?.center(), t = graph.getCell(target.get('target')?.id)?.getBBox()?.center();
      mid = s && t ? { x: (s.x + t.x) / 2, y: (s.y + t.y) / 2 } : { x: 0, y: 0 };
    }
    x = Math.round(mid.x + 40);
    y = Math.round(earlier.length ? Math.max(...earlier.map((c) => c.position().y + c.size().height)) + 16 : mid.y - COMMENT_SIZE.height - 40);
  } else if (ganttTimelineOf(target)) {
    ({ x, y } = ganttCommentSpot(target, ganttTimelineOf(target)));
  } else {
    const b = target.getBBox();
    x = Math.round(b.x + b.width + 40);
    y = Math.round(earlier.length ? Math.max(...earlier.map((c) => c.position().y + c.size().height)) + 16 : b.y);
  }
  const comment = { for: target.id, author, createdAt: new Date().toISOString(), resolved: false, hidden: false };
  const cell = new joint.shapes.sf.Note({
    position: { x, y }, size: { ...COMMENT_SIZE }, comment,
    attrs: {
      body: { fill: COMMENT_STYLE.fill, stroke: COMMENT_STYLE.stroke },
      fold: { fill: COMMENT_STYLE.stroke, stroke: COMMENT_STYLE.stroke },
      icon: { href: getIconDataUri('comments', COMMENT_STYLE.ink, 20) },
      label: { text: commentHeader(comment), fill: COMMENT_STYLE.ink },
      subtitle: { text: '', fill: COMMENT_STYLE.text },
    },
  });
  graph.addCell(cell);
  deps.select?.(cell.id);
  if (edit) queueMicrotask(() => deps.editText?.(cell));
  return cell;
}

/** Where a comment on a Gantt element goes: above its timeline, centred on the element, as low as it fits clear of the
 *  comments already there (a sliver's comment says what the sliver is, owner 2026-12-03). `h` / `w` are the comment's
 *  size (a note grows to fit its text, so a caller that knows it passes it); `ignore` is the comment itself, when it is
 *  already on the canvas. Scans up in 8 px steps, so notes of any height stack without overlapping. */
export function ganttCommentSpot(target, tl, { w = COMMENT_SIZE.width, h = COMMENT_SIZE.height, ignore = null } = {}) {
  const b = target.getBBox(), t = tl.getBBox();
  const GAP = 16;
  const x = Math.round(Math.max(t.x, b.x + b.width / 2 - w / 2));
  const placed = (graph?.getElements() || []).filter((c) => c.id !== ignore && isComment(c) && !c.get('comment').hidden)
    .map((c) => ({ x: c.position().x, y: c.position().y, w: c.size().width, h: c.size().height }));
  const clear = (r) => placed.every((p) => r.x + r.w + GAP <= p.x || p.x + p.w + GAP <= r.x || r.y + r.h + GAP <= p.y || p.y + p.h + GAP <= r.y);
  for (let y = t.y - 40 - h; y > t.y - 40 - h - 4000; y -= 8) {
    const r = { x, y: Math.round(y), w, h };
    if (clear(r)) return r;
  }
  return { x, y: Math.round(t.y - 40 - h), w, h };
}

/** Resolve or reopen a comment (one undo step: the prop and the header it drives). */
export function setResolved(cell, resolved) {
  if (!isComment(cell)) return;
  history.startBatch();
  try { cell.prop('comment', { ...cell.get('comment'), resolved: !!resolved }); }
  finally { history.endBatch(); }
  deps.refresh?.();   // the open panel shows the new state (the menu, not the panel, may have changed it)
}

/** Detach a comment from its shape: it stays where it is, as a comment on nothing. */
export function detach(cell) {
  if (!isComment(cell)) return;
  history.startBatch();
  try { cell.prop('comment', { ...cell.get('comment'), for: null }); }
  finally { history.endBatch(); }
  deps.refresh?.();
}

/** { total, open, hidden } - hidden is true when there are comments and every one is hidden. */
export function commentsSummary() {
  const all = graph ? graph.getElements().filter(isComment) : [];
  return { total: all.length, open: all.filter((c) => !c.get('comment').resolved).length, hidden: all.length > 0 && all.every((c) => c.get('comment').hidden) };
}

/** Show or hide every comment (View > Show comments), in one undo step. Hidden comments leave the selection. */
export function setCommentsHidden(hidden) {
  const all = graph ? graph.getElements().filter(isComment) : [];
  if (!all.length) return;
  history.startBatch();
  try { for (const c of all) if (!!c.get('comment').hidden !== !!hidden) c.prop('comment', { ...c.get('comment'), hidden: !!hidden }); }
  finally { history.endBatch(); }
  if (hidden) { const sel = new Set(getSelectedIds()); if (all.some((c) => sel.has(c.id))) deps.clearSelection?.(); }
}

// ── Replies (1.29.0) ────────────────────────────────────────────────────────────────────────────────────────────
const repliesOf = (cell) => (Array.isArray(cell?.get?.('comment')?.replies) ? cell.get('comment').replies : []);
// set(), not prop(): prop() deep-merges an object into the old one, arrays index by index, so a shorter replies list
// kept the old entries and a deleted reply came straight back.
function writeReplies(cell, replies, { refresh = true } = {}) {
  history.startBatch();
  try { cell.set('comment', { ...cell.get('comment'), replies }); }
  finally { history.endBatch(); }
  if (refresh) deps.refresh?.();
}

/** Add a reply to a comment's thread, by the same author rule as a comment. Empty text adds nothing. Returns the reply. */
export async function addReply(cell, text) {
  const body = String(text ?? '').trim();
  if (!isComment(cell) || !body) return null;
  const author = await resolveAuthor();
  if (!graph?.getCell(cell.id)) return null;   // deleted while the name was asked
  const reply = { author, createdAt: new Date().toISOString(), text: body };
  writeReplies(cell, [...repliesOf(cell), reply]);
  return reply;
}
/** Change a reply's text; emptied, it is removed. `quiet` (the properties panel, per keystroke): write the text as
 *  typed, keep an emptied reply, and do not refresh the panel, which would rebuild the field being typed into. */
export function editReply(cell, index, text, { quiet = false } = {}) {
  const list = repliesOf(cell);
  if (!isComment(cell) || !list[index]) return;
  const body = quiet ? String(text ?? '') : String(text ?? '').trim();
  if (body === list[index].text) return;
  writeReplies(cell, (body || quiet) ? list.map((r, i) => (i === index ? { ...r, text: body } : r)) : list.filter((_, i) => i !== index), { refresh: !quiet });
}
export function deleteReply(cell, index) {
  const list = repliesOf(cell);
  if (isComment(cell) && list[index]) writeReplies(cell, list.filter((_, i) => i !== index));
}
export const replyHeader = (r) => [r?.author || '', r?.createdAt ? formatDate(r.createdAt) : ''].filter(Boolean).join(' · ') || 'Reply';

// ── The comments list (js/comments-list.js) ─────────────────────────────────────────────────────────────────────
/** A display name for what a comment is on: the shape's label, "Connector from A to B", or null for a free comment. */
export function targetName(cell) {
  const t = commentTargetId(cell) ? graph.getCell(commentTargetId(cell)) : null;
  if (!t) return null;
  const nameOf = (c) => {
    if (!c) return '';
    const v = c.get('objectName') || c.get('personName') || c.get('name') || c.get('taskLabel') || c.get('pillText')
      || c.attr('headerLabel/text') || c.attr('label/text') || '';
    return String(v).replace(/\s+/g, ' ').trim();
  };
  if (t.isLink?.()) {
    const a = nameOf(t.getSourceCell?.()), b = nameOf(t.getTargetCell?.());
    return a && b ? `Connector from ${a} to ${b}` : 'Connector';
  }
  return nameOf(t) || 'Unnamed shape';
}

/** Every comment in the open diagram, in reading order (top to bottom, then left to right), as list rows. */
export function listThreads() {
  if (!graph) return [];
  return graph.getElements().filter(isComment)
    .map((cell) => ({ cell, comment: cell.get('comment'), text: cell.attr('subtitle/text') || '', replies: repliesOf(cell), on: targetName(cell), pos: cell.position() }))
    .sort((a, b) => (Math.round(a.pos.y / 40) - Math.round(b.pos.y / 40)) || (a.pos.x - b.pos.x));
}

/** Select a comment and frame it with its shape. A hidden comment cannot be selected: its shape is framed instead. */
export function focusThread(cell) {
  if (!isComment(cell) || !graph?.getCell(cell.id)) return;
  const target = commentTargetId(cell) ? graph.getCell(commentTargetId(cell)) : null;
  const hidden = !!cell.get('comment').hidden;
  const parts = [hidden ? null : cell, target?.isElement?.() ? target : null,
    ...(target?.isLink?.() ? [target.getSourceCell?.(), target.getTargetCell?.()] : [])].filter(Boolean);
  if (hidden) { if (target) deps.select?.(target.id); } else deps.select?.(cell.id);
  if (parts.length) cctx.fitToCells?.(graph.getCellsBBox(parts));
}
