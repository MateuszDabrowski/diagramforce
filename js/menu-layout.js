// menu-layout.js - the shared layout of the app's action menus (1.29.0): the canvas right-click menu (shape, comment,
// connector, multi-select, blank canvas) and the tab menu. Owner, 2026-11-30, after four mockups:
//
//   tiles      the most-used actions, an icon over a short word. On the canvas the shared ones keep one order
//              (Clone, Copy, As PNG) and the menu's own main action comes last (Comment, Resolve). The tab menu's tiles
//              are the tab's own actions (Rename, Clone, Compare, Share): its formats get a row each, so a format's
//              copy, export and replace sit together (owner, 2026-11-30).
//   sections   a small muted icon and a label on the left, plain-text options on the right (no chips: the owner
//              found chips "not better in terms of readability"). One fixed sequence across menus, each section
//              shown only where it applies: Select, Clone, Convert, the item's own (Comment / Ends / JSON / PNG),
//              Group, Style, Order, Size, Save.
//   end        Delete or Close, alone below a separator.
//
// Every option keeps its FULL name as its accessible name ("Copy style", "Send to Back": what the menu said before,
// so a screen reader and a test still find it), shows a short word, and carries a one-sentence tooltip (owner:
// "tooltips on hover that explain in one sentence"). Pure DOM, no app imports, so any menu can use it.

/** A menu button. `cls` is the host menu's own item class, so its styles, dismissal and keyboard code keep working. */
function button(spec, cls, kind) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `${cls} df-menu__${kind}${spec.danger ? ` ${cls}--danger` : ''}${spec.checked ? ' is-checked' : ''}`;
  b.setAttribute('role', spec.checked === undefined ? 'menuitem' : 'menuitemradio');
  if (spec.checked !== undefined) b.setAttribute('aria-checked', String(!!spec.checked));
  b.setAttribute('aria-label', spec.name || spec.label);
  if (spec.id) b.dataset.action = spec.id;
  if (spec.tip) b.title = spec.tip;
  b.disabled = !!spec.disabled;
  if (spec.icon) {
    const i = document.createElement('span');
    i.className = 'df-menu__icon';
    i.setAttribute('aria-hidden', 'true');
    i.innerHTML = spec.icon;   // static app glyph markup, never user text
    b.appendChild(i);
  }
  const label = document.createElement('span');
  label.className = 'df-menu__text';
  label.textContent = spec.label;   // may be user text (a group name): textContent, never innerHTML
  b.appendChild(label);
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    if (b.disabled) return;
    spec.onSelect?.(e);
  });
  return b;
}

/**
 * Build menu rows into `root`. Returns { tiles, section, end, sep, finish }:
 *   tiles([spec])                 one row of icon tiles (skipped when empty)
 *   section(label, icon, [spec])  a labelled row of plain options (skipped when empty); `spec.full` gives an option a
 *                                 line of its own, for options too long to share one
 *   end(spec)                     a full-width row with an icon, for Delete / Close
 *   sep()                         a separator, never leading or doubled
 *   finish()                      drops a trailing separator
 * spec: { id, label, name?, tip, icon?, onSelect, disabled?, danger?, checked?, full?, br? }. `br` starts a new line of
 * options at this one (a comment's Reply · All comments, then Select shape · Detach). Falsy specs are skipped, so
 * a caller can write `cond && {...}`.
 */
export function menuBuilder(root, { itemClass = 'df-ctx-menu__item', sepClass = 'df-ctx-menu__sep' } = {}) {
  root.classList.add('df-menu');
  const row = (cls) => { const r = document.createElement('div'); r.className = cls; root.appendChild(r); return r; };
  return {
    tiles(specs) {
      const list = specs.filter(Boolean);
      if (!list.length) return;
      const r = row('df-menu__tiles');
      for (const s of list) r.appendChild(button(s, itemClass, 'tile'));
    },
    section(label, icon, specs) {
      const list = specs.filter(Boolean);
      if (!list.length) return;
      const r = row('df-menu__section');
      const head = document.createElement('span');
      head.className = 'df-menu__label';
      head.setAttribute('aria-hidden', 'true');   // the group's aria-label below names it once
      if (icon) {
        const i = document.createElement('span');
        i.className = 'df-menu__label-icon';
        i.innerHTML = icon;   // static app glyph markup
        head.appendChild(i);
      }
      head.appendChild(document.createTextNode(label));
      r.appendChild(head);
      const items = document.createElement('div');
      const lines = list.some((s) => s.br);
      items.className = 'df-menu__items' + (lines || list.some((s) => s.full) ? ' df-menu__items--stack' : '');
      items.setAttribute('role', 'group');
      items.setAttribute('aria-label', label);
      // With `br`, each line is a row of its own in a stacked column: one wrapping row would still be as wide as all
      // its options side by side, which is what widened the menu.
      let line = items;
      list.forEach((s, i) => {
        if (lines && (i === 0 || s.br)) {
          line = document.createElement('div');
          line.className = 'df-menu__line';
          items.appendChild(line);
        } else if (i > 0 && !s.full && !list[i - 1].full) {
          const dot = document.createElement('span');
          dot.className = 'df-menu__dot';
          dot.setAttribute('aria-hidden', 'true');
          dot.textContent = '·';
          line.appendChild(dot);
        }
        line.appendChild(button(s, itemClass, s.full ? 'option df-menu__option--full' : 'option'));
      });
      r.appendChild(items);
    },
    end(spec) {
      if (!spec) return;
      row('df-menu__end-row').appendChild(button(spec, itemClass, 'end'));
    },
    sep() {
      const last = root.lastElementChild;
      if (!last || last.classList.contains(sepClass)) return;
      const s = document.createElement('div');
      s.className = sepClass;
      s.setAttribute('role', 'separator');
      root.appendChild(s);
    },
    finish() {
      while (root.lastElementChild?.classList.contains(sepClass)) root.lastElementChild.remove();
    },
  };
}

/**
 * Keyboard for a built menu. Up / Down and Left / Right step through the enabled options in reading order (tiles
 * left to right, then each section), wrapping at the ends; Home / End go to the first and last. An arrow with a
 * modifier (Shift+Arrow nudges a shape) is swallowed and moves nothing. Returns true when it handled the key.
 */
export function navigateMenu(e, root) {
  const keys = ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'];
  if (!keys.includes(e.key)) return false;
  e.preventDefault();
  e.stopPropagation();
  if (e.shiftKey || e.altKey || e.metaKey || e.ctrlKey) return true;
  const items = [...root.querySelectorAll('[role^="menuitem"]:not(:disabled)')];
  if (!items.length) return true;
  const i = items.indexOf(document.activeElement);
  const fwd = e.key === 'ArrowDown' || e.key === 'ArrowRight';
  let next;
  if (e.key === 'Home') next = items[0];
  else if (e.key === 'End') next = items[items.length - 1];
  else if (i < 0) next = fwd ? items[0] : items[items.length - 1];
  else next = items[(i + (fwd ? 1 : -1) + items.length) % items.length];
  next.focus();
  return true;
}
