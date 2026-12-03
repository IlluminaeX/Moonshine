// Dropdown lists in Moonshine's own colours. The real <select> stays in the page (so its value, events and layout
// are unchanged); only its pop-up list is replaced, because the system's list can't be themed.
(() => {
  let menu = null;
  let owner = null;

  function close() {
    if (!menu) return;
    menu.remove();
    menu = null;
    document.removeEventListener('mousedown', outside, true);
    document.removeEventListener('keydown', keys, true);
    document.removeEventListener('scroll', follow, true);
    window.removeEventListener('resize', close);
    window.removeEventListener('blur', close);
    owner = null;
  }

  const outside = (e) => { if (menu && !menu.contains(e.target)) close(); };

  const items = () => [...menu.querySelectorAll('.dd-item:not(.disabled)')];

  function move(step) {
    const list = items();
    if (!list.length) return;
    const at = list.findIndex((n) => n.classList.contains('active'));
    const next = list[Math.max(0, Math.min(list.length - 1, at < 0 ? 0 : at + step))];
    list.forEach((n) => n.classList.toggle('active', n === next));
    next.scrollIntoView({ block: 'nearest' });
  }

  function choose(option) {
    const select = owner;
    close();
    if (option.disabled || select.value === option.value) return select.focus();
    select.value = option.value;
    select.dispatchEvent(new Event('input', { bubbles: true }));
    select.dispatchEvent(new Event('change', { bubbles: true }));
    select.focus();
  }

  function keys(e) {
    if (!menu) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); const s = owner; close(); s.focus(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      const active = menu.querySelector('.dd-item.active');
      if (active) choose(active.option);
    } else if (e.key === 'Tab') close();
  }

  function open(select) {
    close();
    owner = select;
    menu = document.createElement('div');
    menu.className = 'dd-menu';
    menu.setAttribute('role', 'listbox');
    const add = (parent, option, indent) => {
      const item = document.createElement('div');
      item.className = 'dd-item' + (indent ? ' indent' : '') + (option.disabled ? ' disabled' : '')
        + (option.selected ? ' selected active' : '');
      item.textContent = option.textContent;
      item.option = option;
      item.addEventListener('mousemove', () => {
        if (option.disabled) return;
        menu.querySelectorAll('.dd-item.active').forEach((n) => n.classList.remove('active'));
        item.classList.add('active');
      });
      item.addEventListener('click', () => choose(option));
      parent.append(item);
    };
    for (const child of select.children) {
      if (child.tagName === 'OPTGROUP') {
        const label = document.createElement('div');
        label.className = 'dd-group';
        label.textContent = child.label;
        menu.append(label);
        for (const option of child.children) add(menu, option, true);
      } else if (child.tagName === 'OPTION') add(menu, child, false);
    }
    document.body.append(menu);
    place(true);
    const current = menu.querySelector('.dd-item.selected');
    if (current) current.scrollIntoView({ block: 'nearest' });
    document.addEventListener('mousedown', outside, true);
    document.addEventListener('keydown', keys, true);
    document.addEventListener('scroll', follow, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
  }

  /** The part of the window where `node` can be seen: inside every scrolling parent, and below the title bar. */
  function visibleArea(node) {
    const bar = document.querySelector('.titlebar');
    const area = { top: bar ? bar.getBoundingClientRect().bottom : 0, bottom: window.innerHeight };
    for (let n = node.parentElement; n && n !== document.body; n = n.parentElement) {
      if (getComputedStyle(n).overflowY === 'visible') continue;
      const r = n.getBoundingClientRect();
      area.top = Math.max(area.top, r.top);
      area.bottom = Math.min(area.bottom, r.bottom);
    }
    return area;
  }

  /** Put the list under the select (above it when there is no room), and keep it there as the page scrolls. */
  function place(first) {
    const select = owner;
    const box = select.getBoundingClientRect();
    if (!first) { // the list goes when its box is cut off by the page it scrolls in (or the title bar), like the box itself
      const view = visibleArea(select);
      if (box.top < view.top - 1 || box.bottom > view.bottom + 1) return close();
    }
    menu.style.minWidth = `${box.width}px`;
    menu.style.maxWidth = `${Math.max(box.width, 420)}px`;
    const room = window.innerHeight - box.bottom - 12;
    const above = box.top - 12;
    const up = room < 180 && above > room;
    menu.classList.toggle('up', up); // the edge next to the box is squared off, so the two read as one
    menu.style.maxHeight = `${Math.max(120, Math.min(340, up ? above : room))}px`;
    menu.style.left = `${Math.max(8, Math.min(box.left, window.innerWidth - menu.offsetWidth - 8))}px`;
    menu.style.top = up ? `${Math.max(8, box.top - menu.offsetHeight - 2)}px` : `${box.bottom + 2}px`;
  }

  const follow = (e) => { if (menu && !menu.contains(e.target)) place(false); };

  const plain = (s) => s && s.tagName === 'SELECT' && !s.multiple && !(s.size > 1) && !s.disabled;

  document.addEventListener('mousedown', (e) => {
    const select = e.target.closest && e.target.closest('select');
    if (!plain(select)) return;
    e.preventDefault(); // no system list
    select.focus();
    if (menu && owner === select) close(); else open(select);
  }, true);

  document.addEventListener('keydown', (e) => {
    if (menu) return;
    const select = e.target;
    if (!plain(select)) return;
    if (e.key === 'Enter' || e.key === ' ' || (e.altKey && e.key === 'ArrowDown') || e.key === 'F4') {
      e.preventDefault();
      open(select);
    }
  }, true);
})();
