// The party bar: a small chat window kept above the game while you are in an Arcade party, so you can read and
// answer the chat, and Leave or Report someone, without leaving the game. It never takes the keyboard from
// the game by itself: it is shown without focus, and takes it only when you click it.
// Shown for a guest while streaming, and for a host while someone else is in the party.
'use strict';

const path = require('path');
const { BrowserWindow, ipcMain, screen } = require('electron');

const WIDTH = 340;
const HEIGHT = 260;
const MIN_SIZE = 44; // minimised: a small round button
const MARGIN = 16;
const CHECK_MS = 1500;

let deps = null; // { arcade, isStreaming }
let win = null;
let timer = null;
let lastSent = '';
let minimized = false;

function init(d) {
  deps = d;
  timer = setInterval(tick, CHECK_MS);
}

/** What the bar shows right now, or null when it should be hidden. */
function snapshot() {
  const party = deps.arcade.localParty();
  if (!party || party.status !== 'in' && party.role !== 'host') return null;
  const host = party.role === 'host';
  const others = (party.members || []).filter((m) => m.status === 'in').length;
  if (host ? others === 0 : !deps.isStreaming()) return null;
  return {
    role: party.role,
    title: party.title,
    hostName: party.host ? party.host.user : '',
    players: others + 1,
    max: party.maxPlayers + 1,
    members: (party.members || []).filter((m) => m.status === 'in').map((m) => ({ user: m.user, username: m.username, muted: Boolean(m.muted) })),
    messages: deps.arcade.localChat().slice(-40),
  };
}

function create() {
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  win = new BrowserWindow({
    width: minimized ? MIN_SIZE : WIDTH,
    height: minimized ? MIN_SIZE : HEIGHT,
    x: area.x + MARGIN,
    y: area.y + area.height - (minimized ? MIN_SIZE : HEIGHT) - MARGIN,
    transparent: true,
    frame: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    show: false,
    title: 'Moonshine party',
    backgroundColor: '#00000000',
    webPreferences: { preload: path.join(__dirname, '..', 'partybar-preload.js') },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.on('closed', () => { win = null; lastSent = ''; });
  win.webContents.once('did-finish-load', () => win && !win.isDestroyed() && win.showInactive());
  win.loadFile(path.join(__dirname, '..', 'renderer', 'partybar.html'));
}

function tick() {
  if (!deps) return;
  const snap = snapshot();
  if (!snap) {
    if (win && !win.isDestroyed()) win.destroy();
    win = null;
    lastSent = '';
    return;
  }
  if (!win) create();
  if (win && !win.isDestroyed()) {
    win.setAlwaysOnTop(true, 'screen-saver'); // a full-screen game can pull itself back to the front (moveTop() could minimise it)
    const payload = { ...snap, minimized };
    const text = JSON.stringify(payload);
    if (text !== lastSent && !win.webContents.isLoading()) {
      lastSent = text;
      win.webContents.send('partybar:state', payload);
    }
  }
}

// Minimised, the bar is a small round button (click it to open the chat again); it keeps its corner of the screen
ipcMain.handle('partybar:minimize', (event, on) => {
  if (!win || event.sender !== win.webContents) return;
  minimized = Boolean(on);
  const width = minimized ? MIN_SIZE : WIDTH;
  const height = minimized ? MIN_SIZE : HEIGHT;
  const { x, y, height: was } = win.getBounds();
  win.setBounds({ x, y: y + was - height, width, height });
  lastSent = '';
});
ipcMain.handle('partybar:say', (event, text) => {
  if (!win || event.sender !== win.webContents) return;
  return deps.arcade.say(String(text || '').slice(0, 300));
});
ipcMain.handle('partybar:leave', async (event) => {
  if (!win || event.sender !== win.webContents) return;
  const party = deps.arcade.localParty();
  if (party && party.role === 'host') await deps.arcade.close();
  else await deps.arcade.leave();
});
ipcMain.handle('partybar:report', async (event, user) => {
  if (!win || event.sender !== win.webContents) return;
  await deps.arcade.report(Number(user), 'Reported from the party bar');
});

function shutdown() {
  clearInterval(timer);
  if (win && !win.isDestroyed()) win.destroy();
  win = null;
}

module.exports = { init, shutdown };
