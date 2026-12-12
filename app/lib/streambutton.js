// The Moonshine button over a stream (like Parsec's): a small round button at the top-right corner of the stream window
// (the stream's own stats sit top-left), only while that window is in front. It is off unless turned on in Settings > Voice,
// but Shift+Esc in the player always opens it. It fades when you are not using it. Clicking it opens a panel with the voice call
// (mute, deafen, who is talking, call a friend, hang up), the stream's volume boost, and buttons to open
// Moonshine or end the stream, so none of that needs the stream to be left.
// During a call with Moonshine closed (or minimised) and no stream, the same button floats on the screen as a
// small pop-out, so you can still mute or hang up. It goes away when Moonshine is opened again.
// It is shown without focus (it never takes the keyboard from the game).
'use strict';

const path = require('path');
const { BrowserWindow, ipcMain, screen } = require('electron');

const SIZE = 112; // the moon is 44px; the rest is room for its glow
const PANEL_WIDTH = 290;
const MARGIN = 0;
const CHECK_MS = 1000;

let deps = null; // { calls, store, isStreaming, mainHidden, info, setBoost, openMoonshine, endStream, callable }
let win = null;
let timer = null;
let lastSent = '';
let expanded = false;
let panelHeight = 200;
let area = null; // what it sits on: the stream window while streaming, else the screen it was opened on
let playerRect = null; // the stream window ({x,y,width,height} in screen units) and whether it is in front
let playerFront = false;
let forced = false; // Shift+Esc opened it while the setting is off

function init(d) {
  deps = d;
  timer = setInterval(tick, CHECK_MS);
  deps.calls.events.on('state', () => tick());
}

function bounds() {
  const w = expanded ? PANEL_WIDTH : SIZE;
  const h = expanded ? panelHeight : SIZE;
  const on = deps.isStreaming() && playerRect ? playerRect : area;
  return { x: on.x + on.width - w - MARGIN, y: on.y + MARGIN, width: w, height: h };
}

function create() {
  area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).bounds;
  expanded = false;
  win = new BrowserWindow({
    ...bounds(),
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    focusable: false, // clicks work, but the keyboard stays with the game
    alwaysOnTop: true,
    skipTaskbar: true,
    show: false,
    hasShadow: false,
    title: 'Moonshine button',
    webPreferences: { preload: path.join(__dirname, '..', 'streambutton-preload.js'), backgroundThrottling: false },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.on('closed', () => { win = null; lastSent = ''; });
  win.webContents.once('did-finish-load', () => win && !win.isDestroyed() && win.showInactive());
  win.loadFile(path.join(__dirname, '..', 'renderer', 'streambutton.html'));
}

function snapshot() {
  const info = deps.info();
  const call = deps.calls.view();
  const inCall = new Set(call ? call.people.map((p) => p.name).concat(call.ringing) : []);
  return {
    expanded,
    streaming: deps.isStreaming(),
    host: info.host,
    app: info.app,
    boost: info.volume,
    immersive: info.immersive,
    directMouse: info.directMouse,
    call,
    friends: call && call.kind === 'party' ? [] : deps.callable().filter((f) => !inCall.has(f.username)),
  };
}

function tick() {
  if (!deps) return;
  const streaming = deps.isStreaming();
  if (!streaming) { playerRect = null; playerFront = false; forced = false; }
  const on = streaming ? (deps.store.get('streamButtonOn') === true || forced) && playerFront : Boolean(deps.calls.view() && deps.mainHidden());
  if (!on) {
    if (win && !win.isDestroyed()) win.destroy();
    win = null;
    lastSent = '';
    return;
  }
  if (!win) create();
  if (win && !win.isDestroyed()) {
    win.setBounds(bounds());
    win.setAlwaysOnTop(true, 'screen-saver'); // a full-screen stream can pull itself back to the front (moveTop() could minimise it)
    const text = JSON.stringify(snapshot());
    if (text !== lastSent && !win.webContents.isLoading()) {
      lastSent = text;
      win.webContents.send('streambutton:state', JSON.parse(text));
    }
  }
}

const mine = (event) => win && !win.isDestroyed() && event.sender === win.webContents;

ipcMain.handle('streambutton:expand', (event, on, height) => {
  if (!mine(event)) return;
  expanded = Boolean(on);
  if (height) panelHeight = Math.min(520, Math.max(120, Math.round(Number(height)) || panelHeight));
  win.setBounds(bounds());
  lastSent = '';
  tick();
});
ipcMain.handle('streambutton:mute', (event, on) => { if (mine(event)) deps.calls.setMuted(on); });
ipcMain.handle('streambutton:deafen', (event, on) => { if (mine(event)) deps.calls.setDeafened(on); });
ipcMain.handle('streambutton:hangup', (event) => { if (mine(event)) deps.calls.leave(); });
ipcMain.handle('streambutton:call', async (event, username) => {
  if (!mine(event)) return { ok: false };
  const inFriendCall = deps.calls.view() && deps.calls.view().kind === 'friend';
  return inFriendCall ? deps.calls.invite(String(username)) : deps.calls.start([String(username)]);
});
ipcMain.handle('streambutton:boost', (event, value) => { if (mine(event)) return deps.setBoost(Number(value)); });
ipcMain.handle('streambutton:control', (event, name, on) => { if (mine(event)) deps.setControl(String(name), on); });
ipcMain.handle('streambutton:open', (event) => { if (mine(event)) deps.openMoonshine(); });
ipcMain.handle('streambutton:end', (event) => { if (mine(event)) deps.endStream(); });

// The player reports where its window is (screen pixels) and whether it is in front
function setPlayerRect(r) {
  playerRect = screen.screenToDipRect(null, { x: r.x, y: r.y, width: r.width, height: r.height });
  playerFront = Boolean(r.front);
  tick();
}

// Opens or closes the panel from outside (Shift+Esc in the player opens it, even with the button turned off; clicking the stream closes it)
function setOpen(on) {
  forced = Boolean(on);
  tick();
  if (!win || win.isDestroyed() || expanded === Boolean(on)) return;
  expanded = Boolean(on);
  win.setBounds(bounds());
  lastSent = '';
  tick();
}

function shutdown() {
  clearInterval(timer);
  if (win && !win.isDestroyed()) win.destroy();
  win = null;
}

module.exports = { init, shutdown, setOpen, setPlayerRect };
