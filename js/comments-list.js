// comments-list.js - the Comments panel (1.29.0): every review comment in the open diagram, in reading order, each
// with its replies. Click a thread to select it and frame it with its shape; Reply, Resolve and Reopen work from here,
// so a review can be walked and answered without hunting the canvas. Opened from View > All Comments and from a
// comment's right-click menu (All comments, Reply).
//
// A panel, not a dialog: it sits in the canvas's top-right corner and leaves the canvas live, so a click on a thread
// frames it while the list stays open. It re-renders from the graph on every comment change (add, remove, reply,
// resolve, a tab switch), keeping an open reply's draft and focus across the re-render.
import * as comments from './comments.js?v=1.29.2';
import { parseMarkdown } from './markdown.js?v=1.29.2';
import { kbd } from './keyboard.js?v=1.29.2';

let graph = null;
let panel = null;
let filter = 'open';          // 'open' | 'all'
let replyTo = null;           // the comment id whose reply box is open
const drafts = new Map();     // comment id -> unsent reply text
let frame = 0, moveTimer = 0;

export function init(_graph) {
  graph = _graph;
  // A connector going away renames what its comments are on, so links count too. One render per frame at most.
  graph.on('add remove reset change:comment change:attrs', () => { if (panel) schedule(); });
  // Reading order follows the comments' places; a drag fires many moves, so wait for it to settle.
  graph.on('change:position', (cell) => {
    if (!panel || !comments.isComment(cell)) return;
    clearTimeout(moveTimer);
    moveTimer = setTimeout(schedule, 200);
  });
}

const schedule = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; render(); }); };
export const isOpen = () => !!panel;
export function toggle() { if (panel) close(); else open(); }

/** Open the panel. `replyTo`: a comment cell whose reply box opens, focused (the right-click menu's Reply). */
export function open({ replyTo: cell = null } = {}) {
  const host = document.getElementById('canvas-container');
  if (!host) return;
  if (!panel) {
    panel = document.createElement('aside');
    panel.className = 'df-comments-panel';
    panel.setAttribute('aria-label', 'Comments');
    // The canvas pans and zooms on these: inside the panel they scroll it and type into it instead.
    for (const ev of ['pointerdown', 'mousedown', 'touchstart', 'wheel', 'dblclick', 'contextmenu']) {
      panel.addEventListener(ev, (e) => e.stopPropagation(), { passive: ev === 'wheel' || ev === 'touchstart' });
    }
    panel.addEventListener('keydown', onKey);
    host.appendChild(panel);
  }
  if (cell && comments.isComment(cell)) {
    replyTo = cell.id;
    if (cell.get('comment').resolved) filter = 'all';
  }
  render();
  if (replyTo) focusReply(replyTo);
  else panel.querySelector('.df-comments-panel__close')?.focus({ preventScroll: true });
}

export function close() {
  if (!panel) return;
  const hadFocus = panel.contains(document.activeElement);
  panel.remove();
  panel = null;
  replyTo = null;
  if (hadFocus) document.getElementById('canvas-container')?.focus?.({ preventScroll: true });
}

function onKey(e) {
  if (e.key !== 'Escape') return;
  e.stopPropagation();   // Escape here never clears the canvas selection
  if (e.target.closest?.('.df-comment-thread__reply')) { cancelReply(); return; }
  close();
}

function focusReply(id) {
  const ta = panel?.querySelector(`.df-comment-thread[data-id="${CSS.escape(id)}"] .df-comment-thread__reply textarea`);
  if (!ta) return;
  ta.focus({ preventScroll: true });
  ta.setSelectionRange(ta.value.length, ta.value.length);
  ta.closest('.df-comment-thread')?.scrollIntoView({ block: 'nearest' });
}
function cancelReply() {
  const id = replyTo;
  replyTo = null;
  if (id) drafts.delete(id);
  render();
  panel?.querySelector(`.df-comment-thread[data-id="${CSS.escape(id || '')}"] .df-comment-thread__main`)?.focus({ preventScroll: true });
}
async function sendReply(id) {
  const cell = graph.getCell(id);
  const text = (drafts.get(id) || '').trim();
  if (!cell || !text) return;
  const reply = await comments.addReply(cell, text);
  if (!reply) return;
  drafts.delete(id);
  replyTo = null;
  render();
}

const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const button = (cls, label, tip, onClick) => {
  const b = el('button', cls, label);
  b.type = 'button';
  if (tip) b.title = tip;
  b.addEventListener('click', onClick);
  return b;
};

function render() {
  if (!panel) return;
  // Keep what the user was doing across the re-render: the open reply's draft, its focus and caret, and the scroll.
  const active = document.activeElement;
  const typing = active?.matches?.('.df-comment-thread__reply textarea') && panel.contains(active);
  const caret = typing ? [active.selectionStart, active.selectionEnd] : null;
  const scroll = panel.querySelector('.df-comments-panel__list')?.scrollTop || 0;

  const threads = comments.listThreads();
  const open = threads.filter((t) => !t.comment.resolved);
  const shown = filter === 'open' ? open : threads;
  const summary = comments.commentsSummary();
  panel.replaceChildren();

  const head = el('div', 'df-comments-panel__head');
  head.appendChild(el('h2', 'df-comments-panel__title', 'Comments'));
  head.appendChild(el('span', 'df-comments-panel__count', threads.length
    ? `${open.length} open · ${threads.length - open.length} resolved` : 'None yet'));
  head.appendChild(button('df-comments-panel__close', '×', 'Close the comments list (Esc).', close));
  head.lastChild.setAttribute('aria-label', 'Close comments');
  panel.appendChild(head);

  const tabs = el('div', 'df-comments-panel__filter');
  tabs.setAttribute('role', 'radiogroup');
  tabs.setAttribute('aria-label', 'Show');
  for (const [value, label, tip] of [['open', `Open (${open.length})`, 'Show the comments still waiting for an answer.'], ['all', `All (${threads.length})`, 'Show every comment, resolved ones included.']]) {
    const b = button('df-comments-panel__filter-option' + (filter === value ? ' is-active' : ''), label, tip, () => { filter = value; render(); });
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(filter === value));
    tabs.appendChild(b);
  }
  panel.appendChild(tabs);

  if (summary.hidden) {
    const note = el('div', 'df-comments-panel__hidden');
    note.appendChild(el('span', null, 'Comments are hidden on the canvas.'));
    note.appendChild(button('df-comments-panel__show', 'Show them', 'Show every comment on the canvas again (View > Show Comments).', () => comments.setCommentsHidden(false)));
    panel.appendChild(note);
  }

  const list = el('ol', 'df-comments-panel__list');
  if (!shown.length) {
    const empty = el('li', 'df-comments-panel__empty', threads.length
      ? 'No open comments. Every comment here is resolved.'
      : 'No comments yet. Right-click a shape or a connector and choose Comment.');
    list.appendChild(empty);
  }
  for (const t of shown) list.appendChild(threadItem(t));
  panel.appendChild(list);
  list.scrollTop = scroll;

  if (typing && replyTo) {
    const ta = panel.querySelector(`.df-comment-thread[data-id="${CSS.escape(replyTo)}"] .df-comment-thread__reply textarea`);
    if (ta) { ta.focus({ preventScroll: true }); ta.setSelectionRange(caret[0], caret[1]); }
  }
}

function threadItem({ cell, comment, text, replies, on }) {
  const li = el('li', 'df-comment-thread' + (comment.resolved ? ' is-resolved' : ''));
  li.dataset.id = cell.id;

  const main = button('df-comment-thread__main', null, comment.hidden
    ? 'Select the shape this comment is on and frame it.'
    : 'Select this comment and frame it with its shape.', () => comments.focusThread(cell));
  main.appendChild(el('span', 'df-comment-thread__on', on ? `On ${on}` : 'Not on a shape'));
  main.appendChild(el('span', 'df-comment-thread__meta', comments.commentHeader(comment)));
  const body = el('span', 'df-comment-thread__text');
  body.innerHTML = text.trim() ? parseMarkdown(text) : '<em>No text</em>';   // parseMarkdown escapes first
  main.appendChild(body);
  li.appendChild(main);

  if (replies.length) {
    const ul = el('ul', 'df-comment-thread__replies');
    ul.setAttribute('aria-label', `${replies.length} ${replies.length === 1 ? 'reply' : 'replies'}`);
    for (const r of replies) {
      const item = el('li', 'df-comment-thread__reply-item');
      item.appendChild(el('span', 'df-comment-thread__meta', comments.replyHeader(r)));
      const rt = el('span', 'df-comment-thread__text');
      rt.innerHTML = parseMarkdown(String(r.text ?? ''));
      item.appendChild(rt);
      ul.appendChild(item);
    }
    li.appendChild(ul);
  }

  if (replyTo === cell.id) {
    const form = el('div', 'df-comment-thread__reply');
    const ta = el('textarea');
    ta.rows = 3;
    ta.placeholder = 'Write a reply';
    ta.setAttribute('aria-label', `Reply to the comment ${on ? `on ${on}` : ''}`.trim());
    ta.value = drafts.get(cell.id) || '';
    ta.addEventListener('input', () => drafts.set(cell.id, ta.value));
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); sendReply(cell.id); }
    });
    form.appendChild(ta);
    const row = el('div', 'df-comment-thread__actions');
    row.appendChild(button('df-comment-thread__action', 'Cancel', 'Close the reply without sending it (Esc).', cancelReply));
    row.appendChild(button('df-comment-thread__action df-comment-thread__action--primary', 'Reply', `Add your reply to this comment (${kbd('Ctrl+Enter')}).`, () => sendReply(cell.id)));
    form.appendChild(row);
    li.appendChild(form);
  } else {
    const row = el('div', 'df-comment-thread__actions');
    row.appendChild(button('df-comment-thread__action', 'Reply', 'Answer this comment. The reply shows under it on the canvas.', () => {
      replyTo = cell.id;
      render();
      focusReply(cell.id);
    }));
    row.appendChild(button('df-comment-thread__action', comment.resolved ? 'Reopen' : 'Resolve',
      comment.resolved ? 'Mark this comment as open again.' : 'Mark this comment as done and fade it on the canvas.',
      () => comments.setResolved(cell, !comment.resolved)));
    li.appendChild(row);
  }
  return li;
}
