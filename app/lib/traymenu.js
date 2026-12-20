// The tray icon's right-click menu, drawn in Moonshine's own style (a native Windows menu can't be themed).
// Items look like Electron menu templates: { label, click, enabled, submenu } or { type: 'separator' }.
const path = require('path');
const { BrowserWindow, ipcMain, screen } = require('electron');

const WIDTH = 250;
const GAP = 6;

let win = null;
let ready = null;
let items = [];
let actions = new Map();
let anchor = null; // where the tray icon is, so the menu opens next to it

function toSpec(list, prefix = '') {
  return list.map((item, i) => {
    if (item.type === 'separator') return { sep: true };
    const id = `${prefix}${i}`;
    if (item.click) actions.set(id, item.click);
    return { id, label: item.label, enabled: item.enabled !== false, children: item.submenu ? toSpec(item.submenu, `${id}.`) : null };
  });
}

function push() {
  if (win && !win.isDestroyed() && win.isVisible()) win.webContents.send('traymenu:items', items);
}

/** Replace what the menu shows (called whenever the tray state changes). */
function setItems(list) {
  actions = new Map();
  items = toSpec(list);
  push();
}

function ensureWindow() {
  if (win && !win.isDestroyed()) return;
  win = new BrowserWindow({
    width: WIDTH, height: 200, show: false, frame: false, resizable: false, maximizable: false, minimizable: false,
    skipTaskbar: true, alwaysOnTop: true, backgroundColor: '#19131f',
    webPreferences: { preload: path.join(__dirname, '..', 'traymenu-preload.js'), backgroundThrottling: false },
  });
  win.setAlwaysOnTop(true, 'pop-up-menu');
  win.on('blur', () => { if (!win.isDestroyed()) win.hide(); });
  ready = new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
  win.loadFile(path.join(__dirname, '..', 'renderer', 'traymenu.html'));
}

function place(height) {
  if (!win || win.isDestroyed()) return;
  const point = anchor ? { x: anchor.x, y: anchor.y } : screen.getCursorScreenPoint();
  const area = screen.getDisplayNearestPoint(point).workArea;
  const icon = anchor || { x: point.x, y: point.y, width: 0, height: 0 };
  const h = Math.min(Math.max(60, Math.ceil(height)), area.height - 2 * GAP);
  const x = Math.min(Math.max(icon.x + icon.width / 2 - WIDTH / 2, area.x + GAP), area.x + area.width - WIDTH - GAP);
  const below = icon.y < area.y + area.height / 2; // taskbar at the top: open downwards
  const y = Math.min(Math.max(below ? icon.y + icon.height + GAP : icon.y - h - GAP, area.y + GAP), area.y + area.height - h - GAP);
  win.setBounds({ x: Math.round(x), y: Math.round(y), width: WIDTH, height: h });
  if (!win.isVisible()) { win.show(); win.focus(); }
}

/** Open the menu next to the tray icon (`bounds` from the tray's right-click event). */
async function show(bounds) {
  ensureWindow();
  anchor = bounds && bounds.width ? bounds : null;
  await ready;
  if (win.isDestroyed()) return;
  win.webContents.send('traymenu:items', items); // the page answers with its size, then the window is shown
}

ipcMain.on('traymenu:size', (e, height) => { if (win && e.sender === win.webContents) place(Number(height) || 60); });
ipcMain.on('traymenu:close', (e) => { if (win && e.sender === win.webContents && !win.isDestroyed()) win.hide(); });
ipcMain.on('traymenu:click', (e, id) => {
  if (!win || e.sender !== win.webContents) return;
  const action = actions.get(String(id));
  if (!win.isDestroyed()) win.hide();
  if (action) Promise.resolve().then(action).catch(() => {});
});

module.exports = { setItems, show };
