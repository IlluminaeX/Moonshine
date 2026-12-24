// The Moonshine button over a stream (like Parsec's): a small round button on the stream window (top-right to start with;
// drag it anywhere on the stream and it stays there), only while that window is in front. It is off unless turned on in
// Settings > Streaming. Shift+F12 in the player hides or shows it; Shift+Esc opens its panel (and when the button is
// hidden it appears just for that, and goes away when the panel closes). It fades when you are
// not using it. Clicking it opens a panel with the stream's options (full screen, automatic quality, stats, immersive mode,
// volume boost), the voice call (mute, deafen, who is talking, call a friend, hang up), and buttons to open Moonshine or end
// the stream, so none of that needs the stream to be left. It is a window of its own (the player is another program), kept
// exactly on top of the stream window.
// During a call with Moonshine closed (or minimised) and no stream, the same button floats on the screen as a
// small pop-out, so you can still mute or hang up. It goes away when Moonshine is opened again.
// It is shown without focus (it never takes the keyboard from the game).
'use strict';

const path = require('path');
const { BrowserWindow, ipcMain, screen } = require('electron');

const SIZE = 56; // the moon is 40px; the rest is room for its glow
const PANEL_WIDTH = 270;
// The window never moves or resizes when the panel opens (that made the moon jump): it is big enough for the panel on
// any side, centred on the moon, and the empty parts let clicks through to the stream.
const WIN_W = PANEL_WIDTH * 2;
const WIN_H = 1000;
const DEFAULT_SPOT = { right: 12, top: 12 }; // distance of the moon from the top-right corner of what it sits on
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
let pinned = false; // Shift+F12 showed it while the setting is off
let hidden = false; // Shift+F12 or the panel hid it (for this stream)
let peek = false; // Shift+Esc showed it just for its panel: it goes away again when the panel closes
let spot = null; // where the moon sits, as a distance from the top-right corner of the stream window
let dragFrom = null; // the spot when a drag began
let flip = { up: false, left: false }; // the panel opens up / to the left when there is no room below / on the right

function init(d) {
  deps = d;
  timer = setInterval(tick, CHECK_MS);
  deps.calls.events.on('state', () => tick());
}

const clamp = (v, max) => Math.round(Math.min(Math.max(0, v), Math.max(0, max)));

function currentSpot() {
  return spot || deps.store.get('streamButtonSpot') || DEFAULT_SPOT;
}

function bounds() {
  const on = deps.isStreaming() && playerRect ? playerRect : area;
  const { right, top } = currentSpot();
  const x = on.x + on.width - SIZE - clamp(right, on.width - SIZE);
  const y = on.y + clamp(top, on.height - SIZE);
  // The panel opens below and to the left of the moon, or the other way when that would leave the stream window
  if (expanded) flip = { up: y + panelHeight > on.y + on.height, left: x + SIZE - PANEL_WIDTH < on.x };
  return { x: x + SIZE / 2 - WIN_W / 2, y: y + SIZE / 2 - WIN_H / 2, width: WIN_W, height: WIN_H };
}

let wantShown = false;
let tucked = false; // shown once, now cut down to nothing (see setShown)
let shape = []; // the moon, and its panel while that is open: the parts of the window that show and take clicks
const NO_SHAPE = [{ x: 0, y: 0, width: 1, height: 1 }]; // one see-through pixel (an empty shape would mean the whole window)

/**
 * Shows the button or puts it away. Once shown the window is never really hidden: after a hide and a show, Windows no longer
 * passes clicks to the page inside it, so the panel opened but its buttons did nothing. Its shape is cut to nothing instead.
 */
function setShown(on) {
  if (!win.isVisible()) {
    if (on && !win.webContents.isLoading()) win.showInactive();
    return;
  }
  if (tucked === !on) return;
  tucked = !on;
  win.setShape(tucked ? NO_SHAPE : shape);
}

function create() {
  area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).bounds;
  expanded = false;
  tucked = false;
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
  // Only the moon and its panel take clicks: the window's shape is just those (the page sends the panel's), so the rest of it
  // lets the stream underneath get every click. (Passing clicks through by watching the mouse did not work while the player held the mouse.)
  shape = [{ x: WIN_W / 2 - SIZE / 2, y: WIN_H / 2 - SIZE / 2, width: SIZE, height: SIZE }];
  win.setShape(shape);
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.on('closed', () => { win = null; lastSent = ''; });
  win.webContents.once('did-finish-load', () => win && !win.isDestroyed() && wantShown && win.showInactive());
  win.loadFile(path.join(__dirname, '..', 'renderer', 'streambutton.html'));
}

function snapshot() {
  const info = deps.info();
  const call = deps.calls.view();
  const inCall = new Set(call ? call.people.map((p) => p.name).concat(call.ringing) : []);
  return {
    expanded,
    flip,
    streaming: deps.isStreaming(),
    host: info.host,
    app: info.app,
    boost: info.volume,
    immersive: info.immersive,
    directMouse: info.directMouse,
    fullscreen: info.fullscreen,
    stats: info.stats,
    adaptive: info.adaptive,
    monitors: info.monitors,
    call,
    friends: call && call.kind === 'party' ? [] : deps.callable().filter((f) => !inCall.has(f.username)),
  };
}

const shown = () => (deps.store.get('streamButtonOn') === true || pinned) && !hidden;

// What happens to the button goes in the player log, so a report shows why a click did nothing
const note = (line) => { if (deps.log && deps.isStreaming()) deps.log(line); };

function tick() {
  if (!deps) return;
  const streaming = deps.isStreaming();
  if (!streaming) { playerRect = null; playerFront = false; pinned = false; hidden = false; peek = false; }
  const on = streaming ? (shown() || peek) && playerFront : Boolean(deps.calls.view() && deps.mainHidden());
  // While streaming the window stays loaded but out of sight, so the panel is already filled in when it is shown again
  if (!on && !(streaming && playerRect)) {
    if (win && !win.isDestroyed()) win.destroy();
    win = null;
    expanded = false; // a closed window has no open panel (Shift+Esc must open it again next time)
    lastSent = '';
    return;
  }
  wantShown = on;
  if (expanded && !on) note('panel closed: the stream window is no longer in front');
  if (!win) create();
  if (win && !win.isDestroyed()) {
    if (!on) expanded = false;
    if (on) {
      if (!dragFrom) win.setBounds(bounds()); // (while it is dragged the drag decides where it is)
      win.setAlwaysOnTop(true, 'screen-saver'); // a full-screen stream can pull itself back to the front (moveTop() could minimise it)
    }
    setShown(on);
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
  if (expanded !== Boolean(on)) note(on ? 'panel opened' : 'panel closed');
  expanded = Boolean(on);
  if (!expanded) peek = false;
  if (height) panelHeight = Math.min(470, Math.max(120, Math.round(Number(height)) || panelHeight));
  win.setBounds(bounds());
  lastSent = '';
  tick();
});
// Dragging the moon: the page sends how far the mouse has moved since the press (screen pixels)
ipcMain.handle('streambutton:shape', (event, rects) => {
  if (!mine(event) || !Array.isArray(rects)) return;
  const clean = rects.slice(0, 4).map((r) => ({ x: Math.round(Number(r.x)), y: Math.round(Number(r.y)), width: Math.round(Number(r.width)), height: Math.round(Number(r.height)) }))
    .filter((r) => [r.x, r.y, r.width, r.height].every(Number.isFinite) && r.width > 0 && r.height > 0);
  if (!clean.length) return;
  shape = clean;
  if (!tucked) win.setShape(shape);
});
ipcMain.handle('streambutton:drag', (event, dx, dy) => {
  if (!mine(event)) return;
  dragFrom = dragFrom || { ...currentSpot() };
  const on = deps.isStreaming() && playerRect ? playerRect : area;
  spot = { right: clamp(dragFrom.right - Number(dx) || 0, on.width - SIZE), top: clamp(dragFrom.top + Number(dy) || 0, on.height - SIZE) };
  win.setBounds(bounds());
});
ipcMain.handle('streambutton:dragEnd', (event) => {
  if (!mine(event) || !dragFrom) return;
  dragFrom = null;
  deps.store.set('streamButtonSpot', spot);
  lastSent = '';
  tick();
});
ipcMain.handle('streambutton:hide', (event) => { if (mine(event)) { hidden = true; pinned = false; peek = false; expanded = false; tick(); } });
ipcMain.handle('streambutton:resetSpot', (event) => { if (mine(event)) { spot = null; deps.store.set('streamButtonSpot', null); win.setBounds(bounds()); } });
ipcMain.handle('streambutton:mute', (event, on) => { if (mine(event)) deps.calls.setMuted(on); });
ipcMain.handle('streambutton:deafen', (event, on) => { if (mine(event)) deps.calls.setDeafened(on); });
ipcMain.handle('streambutton:hangup', (event) => { if (mine(event)) deps.calls.leave(); });
ipcMain.handle('streambutton:call', async (event, username) => {
  if (!mine(event)) return { ok: false };
  const inFriendCall = deps.calls.view() && deps.calls.view().kind === 'friend';
  return inFriendCall ? deps.calls.invite(String(username)) : deps.calls.start([String(username)]);
});
ipcMain.handle('streambutton:avatar', (event, username, version) => (mine(event) ? deps.avatar(String(username), String(version)) : null));
ipcMain.handle('streambutton:boost', (event, value) => { if (mine(event)) return deps.setBoost(Number(value)); });
ipcMain.handle('streambutton:control', (event, name, on) => {
  if (!mine(event)) return;
  note(`${name} turned ${on ? 'on' : 'off'}`);
  deps.setControl(String(name), on);
  tick(); // show the new state at once, so it isn't clicked twice
});
ipcMain.handle('streambutton:monitor', (event) => { if (mine(event)) { note('Next monitor'); deps.nextMonitor(); } });
ipcMain.handle('streambutton:open', (event) => { if (mine(event)) { note('Open Moonshine'); deps.openMoonshine(); } });
ipcMain.handle('streambutton:end', (event) => { if (mine(event)) { note('End stream'); deps.endStream(); } });

// The player reports where its window is (screen pixels) and whether it is in front
function setPlayerRect(r) {
  playerRect = screen.screenToDipRect(null, { x: r.x, y: r.y, width: r.width, height: r.height });
  playerFront = Boolean(r.front);
  tick();
}

// Opens or closes the panel from outside (Shift+Esc in the player opens it, even with the button turned off; clicking the stream closes it)
function setOpen(on) {
  peek = Boolean(on) && !shown();
  if (!on) peek = false;
  tick();
  if (!win || win.isDestroyed() || expanded === Boolean(on)) return;
  note(on ? 'panel opened by the player' : 'panel closed: the stream took the mouse back');
  expanded = Boolean(on);
  win.setBounds(bounds());
  lastSent = '';
  tick();
}

// Shift+F12 in the player: hide the button, or bring it back (even when it is turned off in Settings)
function toggleHidden() {
  if (!deps.isStreaming()) return;
  const showing = shown();
  hidden = showing;
  pinned = !showing;
  peek = false;
  if (hidden) expanded = false;
  tick();
}

// A new stream starts with the button as the setting says, whatever was done with it in the last one
function reset() { pinned = false; hidden = false; peek = false; expanded = false; }

// Shift+Esc on a PC where the viewer keeps their own mouse: open the panel, or close it when it is open
function toggleOpen() { setOpen(!expanded); }

function shutdown() {
  clearInterval(timer);
  if (win && !win.isDestroyed()) win.destroy();
  win = null;
}

module.exports = { init, shutdown, setOpen, toggleOpen, reset, setPlayerRect, toggleHidden, refresh: tick };
