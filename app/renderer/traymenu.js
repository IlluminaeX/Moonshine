const menu = document.getElementById('menu');
const open = new Set(); // ids of the sub-lists that are open
let items = [];

function build(list, sub) {
  const nodes = list.map((item) => {
    if (item.sep) {
      const line = document.createElement('div');
      line.className = 'tray-sep';
      return line;
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'tray-item';
    button.setAttribute('role', 'menuitem');
    button.disabled = !item.enabled;
    const label = document.createElement('span');
    label.textContent = item.label;
    button.append(label);
    if (item.children) {
      const arrow = document.createElement('span');
      arrow.className = 'arrow';
      arrow.textContent = open.has(item.id) ? '▾' : '▸';
      button.append(arrow);
      button.addEventListener('click', () => { if (open.has(item.id)) open.delete(item.id); else open.add(item.id); render(); });
      if (!open.has(item.id)) return button;
      const group = document.createElement('div');
      group.className = 'tray-sub';
      group.append(...build(item.children, true));
      return [button, group];
    }
    button.addEventListener('click', () => window.moonshineTray.click(item.id));
    return button;
  });
  return nodes.flat();
}

function render() {
  menu.replaceChildren(...build(items));
  const first = menu.querySelector('.tray-item:not(:disabled)');
  if (first) first.classList.add('primary'); // "Open Moonshine"
  window.moonshineTray.size(menu.offsetHeight);
}

window.moonshineTray.onItems((list) => { items = list; open.clear(); render(); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { window.moonshineTray.close(); return; }
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const buttons = [...menu.querySelectorAll('.tray-item:not(:disabled)')];
  if (!buttons.length) return;
  const at = buttons.indexOf(document.activeElement);
  const next = e.key === 'ArrowDown' ? (at + 1) % buttons.length : (at <= 0 ? buttons.length - 1 : at - 1);
  buttons[next].focus();
  e.preventDefault();
});
