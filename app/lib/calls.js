// Voice calls: friend calls (one person or a group) and the voice chat of an Arcade party.
//
// The call room (the friends service's CallRoom, one per call) says who is in the call and passes the
// voice set-up between the devices; this file holds that WebSocket. The voice itself is done by a hidden
// window (renderer/call.js) with the microphone and one WebRTC connection per person, so it keeps working
// whatever Moonshine's main window is doing (closed to the tray, or behind a full-screen stream).
//
// Ringing: the service pushes "call-ring" over the live link to every PC and phone of the person called;
// answering or declining on one stops the others ("call-taken"), and a caller who hangs up first stops
// them all ("call-over", a missed call). With Do not disturb on, a call is declined quietly and shown as missed.
'use strict';

const path = require('path');
const { EventEmitter } = require('events');
const { BrowserWindow, ipcMain, session, globalShortcut } = require('electron');

const RING_MS = 40000; // an incoming call rings this long
const ANSWER_MS = 45000; // a caller gives up on someone this long after ringing them
const RING_EVERY_MS = 2600;
const ENGINE_IDLE_MS = 60000; // the voice window is closed this long after the last call or mic test
const TURN_KEEP_MS = 20 * 60 * 1000; // relay logins last an hour; reuse one for a while (the service limits how many)
const MUTE_KEY = 'CommandOrControl+Shift+M';
const RETRIES = 4;

const events = new EventEmitter(); // 'state' (view()) for the stream button
let deps = null; // { service, prompts, store, notifyRenderer, arcade, isDnd, toast, missed }
let engine = null;
let engineReady = null;
let engineIdle = null;
let call = null; // the call this PC is in (see join)
const rings = new Map(); // call id -> { from, people, sound }
let devices = { inputs: [], outputs: [] };
let devicesWaiting = [];
let turn = { at: 0, servers: null };
let speaking = { me: false, peers: [] };
let lastView = '';

function init(d) {
  deps = d;
  // Only the hidden voice window may use the microphone, and it never asks: Moonshine's own Settings say which one
  const ses = session.fromPartition('persist:call');
  ses.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'media'));
  ses.setPermissionCheckHandler((_wc, permission) => permission === 'media');
  setInterval(watchParty, 5000);
}

// ---- the voice window --------------------------------------------------------------------------------

function ensureEngine() {
  clearTimeout(engineIdle);
  if (engine && !engine.isDestroyed()) return engineReady;
  engine = new BrowserWindow({
    show: false, width: 1, height: 1, skipTaskbar: true, title: 'Moonshine voice',
    webPreferences: {
      preload: path.join(__dirname, '..', 'call-preload.js'),
      partition: 'persist:call',
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required',
    },
  });
  const win = engine;
  engineReady = new Promise((resolve) => { win.readyResolve = resolve; });
  win.on('closed', () => {
    if (engine === win) engine = null;
    win.readyResolve();
  });
  // If the voice window ever crashes, a call in progress gets a fresh one (and everyone re-connects)
  win.webContents.on('render-process-gone', () => {
    if (!win.isDestroyed()) win.destroy();
    if (call && call.socket) { try { call.socket.close(); } catch { /* closed */ } }
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'call.html'));
  return engineReady;
}

function command(cmd) {
  if (engine && !engine.isDestroyed()) engine.webContents.send('call:cmd', cmd);
}

/** Close the voice window once nothing needs it (no call, no mic test, no Settings page open). */
function idleEngine() {
  clearTimeout(engineIdle);
  engineIdle = setTimeout(() => {
    if (!call && !testing && engine && !engine.isDestroyed()) engine.destroy();
  }, ENGINE_IDLE_MS);
}

function engineConfig() {
  const s = deps.store;
  return {
    mic: s.get('callMic') || '',
    speaker: s.get('callSpeaker') || '',
    noiseSuppression: s.get('callNoise') !== false,
    volumes: s.get('callVolumes') || {},
    muted: Boolean(call && call.muted),
    deafened: Boolean(call && call.deafened),
    inCall: Boolean(call),
  };
}

ipcMain.on('call:engine', (event, msg) => {
  if (!engine || engine.isDestroyed() || event.sender !== engine.webContents || !msg) return;
  if (msg.type === 'ready') {
    command({ type: 'config', config: { ...engineConfig(), iceServers: (call && call.ice) || [] } });
    engine.readyResolve();
  } else if (msg.type === 'signal') {
    send({ type: 'signal', to: String(msg.to), data: msg.data });
  } else if (msg.type === 'speaking') {
    speaking = { me: Boolean(msg.me), peers: Array.isArray(msg.peers) ? msg.peers : [] };
    changed();
  } else if (msg.type === 'level') {
    deps.notifyRenderer('call:level', Number(msg.level) || 0);
  } else if (msg.type === 'devices') {
    devices = { inputs: msg.inputs || [], outputs: msg.outputs || [] };
    for (const resolve of devicesWaiting.splice(0)) resolve(devices);
    deps.notifyRenderer('call:devices', devices);
  } else if (msg.type === 'error') {
    deps.toast(msg.message);
    if (call && msg.what === 'mic') { call.micError = msg.message; changed(); }
  }
});

// ---- joining and leaving -----------------------------------------------------------------------------

/**
 * Join a call: `id` is a friend call ("f…") or a party's voice ("p<party id>").
 * opts: { kind: 'friend' | 'party', title, ringing: [names being rung], from: who called }
 */
async function join(id, opts = {}) {
  if (call && call.id === id) return view();
  if (call) leave({ quiet: true });
  rings.delete(id);
  deps.prompts.cancel(`call-${id}`);
  call = {
    id,
    kind: opts.kind || (id.startsWith('p') ? 'party' : 'friend'),
    title: opts.title || '',
    from: opts.from || '',
    status: 'connecting',
    socket: null,
    you: '',
    people: new Map(), // peer -> { peer, user, name, avatar, muted, deafened }
    ringing: new Map(), // name -> timer
    muted: false,
    deafened: false,
    since: 0,
    hadOthers: false,
    attempt: 0,
    ice: null,
    micError: '',
  };
  for (const name of opts.ringing || []) expectAnswer(call, name);
  if (deps.store.get('callMuteKey') !== false) {
    try { globalShortcut.register(MUTE_KEY, () => call && setMuted(!call.muted)); } catch { /* taken by another app */ }
  }
  changed();
  connect(call);
  return view();
}

async function connect(c) {
  if (call !== c) return;
  try {
    const [ticket, ice] = await Promise.all([deps.service.hubTicket(), iceServers()]);
    c.ice = ice;
    await ensureEngine();
    if (call !== c) return;
    command({ type: 'config', config: { ...engineConfig(), iceServers: ice } });
    const url = `${deps.service.SERVICE_URL.replace(/^http/, 'ws')}/call/ws?call=${encodeURIComponent(c.id)}&ticket=${encodeURIComponent(ticket)}`;
    const ws = new WebSocket(url);
    c.socket = ws;
    let opened = false;
    ws.addEventListener('open', () => {
      opened = true;
      c.attempt = 0;
      // Speak first: it says whether we joined muted, and lets the room's own close reach us reliably
      ws.send(JSON.stringify({ type: 'state', muted: c.muted, deafened: c.deafened }));
    });
    ws.addEventListener('message', (e) => onRoom(c, e.data));
    ws.addEventListener('close', (e) => onClose(c, ws, e.code, opened));
  } catch {
    retry(c, false);
  }
}

function onClose(c, ws, code, opened) {
  if (call !== c || c.socket !== ws) return;
  c.socket = null;
  if (c.ended || code === 4001 || code === 4002) return finish(c.ended || (code === 4002 ? 'moved' : 'removed'));
  retry(c, opened);
}

function retry(c, wasOpen) {
  if (call !== c) return;
  c.attempt += 1;
  // Turned away before ever getting in (the call ended, or we weren't let in): don't keep knocking
  if ((!wasOpen && c.status === 'connecting' && c.attempt > 1) || c.attempt > RETRIES) {
    return finish(c.status === 'connecting' ? 'gone' : 'lost');
  }
  if (c.status === 'live') c.status = 'reconnecting';
  command({ type: 'reset' });
  c.people.clear();
  changed();
  c.retry = setTimeout(() => connect(c), Math.min(10000, 800 * 2 ** c.attempt));
}

function send(msg) {
  const ws = call && call.socket;
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

function onRoom(c, raw) {
  if (call !== c) return;
  let m;
  try { m = JSON.parse(raw); } catch { return; }
  if (m.type === 'welcome') {
    command({ type: 'reset' });
    c.you = m.you;
    c.people = new Map((m.people || []).map((p) => [p.peer, p]));
    if (c.status === 'connecting') c.since = Date.now();
    c.status = 'live';
    if (c.people.size) c.hadOthers = true;
    // The newcomer starts the voice set-up with everyone already here
    for (const p of c.people.values()) {
      c.ringing.delete(p.name);
      command({ type: 'peer', peer: p.peer, user: p.user, initiator: true });
    }
  } else if (m.type === 'joined' && m.person) {
    c.people.set(m.person.peer, m.person);
    c.hadOthers = true;
    clearTimeout(c.ringing.get(m.person.name));
    c.ringing.delete(m.person.name);
    command({ type: 'peer', peer: m.person.peer, user: m.person.user, initiator: false });
    deps.prompts.playSound(callSound());
  } else if (m.type === 'left') {
    if (!c.people.delete(m.peer)) return;
    command({ type: 'drop', peer: m.peer });
    deps.prompts.playSound(callSound(), true);
    if (endIfAlone(c)) return;
  } else if (m.type === 'state') {
    const p = c.people.get(m.peer);
    if (p) { p.muted = Boolean(m.muted); p.deafened = Boolean(m.deafened); }
  } else if (m.type === 'signal') {
    command({ type: 'signal', from: m.from, data: m.data });
    return;
  } else if (m.type === 'ringing' && m.name) {
    expectAnswer(c, m.name);
  } else if (m.type === 'declined' && m.name) {
    clearTimeout(c.ringing.get(m.name));
    c.ringing.delete(m.name);
    deps.toast(`${m.name} can’t talk right now.`);
    if (endIfAlone(c)) return;
  } else if (m.type === 'ended') {
    c.ended = m.reason || 'removed';
    return finish(c.ended);
  }
  changed();
}

/** Someone is being rung into this call: stop waiting for them after a while. */
function expectAnswer(c, name) {
  clearTimeout(c.ringing.get(name));
  c.ringing.set(name, setTimeout(() => {
    if (call !== c || !c.ringing.has(name)) return;
    c.ringing.delete(name);
    if (!endIfAlone(c, 'no-answer')) changed();
  }, ANSWER_MS));
}

/** A friend call with nobody else in it and nobody left to ring is over (a party's voice stays open). */
function endIfAlone(c, reason) {
  if (c.kind !== 'friend' || c.people.size || c.ringing.size || c.status !== 'live') return false;
  leave({ reason: reason || (c.hadOthers ? 'everyone-left' : 'no-answer') });
  return true;
}

function callSound() {
  return deps.isDnd() || deps.store.get('joinSoundOn') === false ? 'none' : deps.store.get('joinSound');
}

/** Hang up (or leave the party's voice). */
function leave({ quiet = false, reason = 'left' } = {}) {
  const c = call;
  if (!c) return;
  send({ type: 'leave' });
  c.ended = reason;
  if (c.socket) { try { c.socket.close(1000, 'left'); } catch { /* closed */ } }
  finish(reason, quiet);
}

function finish(reason, quiet) {
  const c = call;
  if (!c) return;
  call = null;
  clearTimeout(c.retry);
  for (const t of c.ringing.values()) clearTimeout(t);
  if (c.socket) { try { c.socket.close(1000, 'bye'); } catch { /* closed */ } }
  command({ type: 'end' });
  try { globalShortcut.unregister(MUTE_KEY); } catch { /* not ours */ }
  speaking = { me: false, peers: [] };
  idleEngine();
  if (!quiet) {
    const party = c.kind === 'party';
    const text = {
      'moved': 'You joined this call on another device.',
      'removed': party ? 'You left the party’s voice chat.' : 'You were removed from the call.',
      'party-closed': 'The party closed, so its voice chat ended.',
      'closed': 'The party closed, so its voice chat ended.',
      'kicked': 'The host removed you from the party.',
      'lost': 'Lost the connection to the call.',
      'gone': party ? 'Couldn’t join the party’s voice chat.' : 'That call has already ended.',
      'no-answer': 'Nobody answered.',
      'everyone-left': 'The call ended.',
    }[reason];
    if (text) deps.toast(text);
    if (reason !== 'moved') deps.prompts.playSound(callSound(), true);
  }
  changed();
}

/** Leave the party's voice when we are no longer in that party. */
function watchParty() {
  if (!call || call.kind !== 'party') return;
  const p = deps.arcade.localParty();
  const ok = p && `p${p.id}` === call.id && (p.role === 'host' || p.status === 'in');
  if (!ok) leave({ reason: 'removed' });
}

// ---- starting a call, ringing ------------------------------------------------------------------------

/** Call one friend or several. Returns { ok, message }. */
async function start(usernames) {
  try {
    const res = await deps.service.startCall(usernames);
    if (res.unavailable && res.unavailable.length) {
      deps.toast(`${res.unavailable.join(', ')} can’t take a call right now (Moonshine closed or not updated).`);
    }
    await join(res.call, { kind: 'friend', ringing: res.rung || [] });
    return { ok: true };
  } catch (err) {
    return { ok: false, message: err.message };
  }
}

async function invite(username) {
  if (!call || call.kind !== 'friend') return { ok: false, message: 'You aren’t in a call.' };
  try {
    await deps.service.inviteToCall(call.id, username);
    expectAnswer(call, username);
    changed();
    return { ok: true };
  } catch (err) {
    return { ok: false, message: err.message };
  }
}

/** A friend is calling (the live link). TVs never get here: they have no calls. */
async function onRing(msg) {
  const id = String(msg.call || '');
  const from = (msg.from && msg.from.username) || 'A friend';
  if (!/^f[A-Za-z0-9_-]{22}$/.test(id) || rings.has(id) || (call && call.id === id)) return;
  if (deps.isDnd()) {
    deps.service.declineCall(id).catch(() => {});
    deps.missed(from, 'Do not disturb was on.');
    return;
  }
  const others = (Array.isArray(msg.people) ? msg.people : []).filter((n) => n !== from && n !== deps.service.username());
  const ring = { from, sound: null };
  rings.set(id, ring);
  deps.prompts.playSound('ring');
  ring.sound = setInterval(() => deps.prompts.playSound('ring'), RING_EVERY_MS);
  deps.notifyRenderer('call:ringing', [...rings].map(([call, r]) => ({ call, from: r.from })));
  const result = await deps.prompts.ask({
    key: `call-${id}`,
    title: `${from} is calling`,
    details: [
      others.length ? `A group call with ${others.join(', ')}` : 'Voice call',
      call ? 'Answering hangs up the call you’re in.' : '',
    ].filter(Boolean),
    accept: 'Answer',
    decline: 'Decline',
    sound: 'none',
    timeoutMs: RING_MS,
  });
  clearInterval(ring.sound);
  const stillRinging = rings.get(id) === ring;
  rings.delete(id);
  deps.notifyRenderer('call:ringing', [...rings].map(([call, r]) => ({ call, from: r.from })));
  if (!stillRinging) return; // answered from the main window, or the call went away
  if (result.ok) join(id, { kind: 'friend', from });
  else if (result.declined || result.timedOut) {
    deps.service.declineCall(id).catch(() => {});
    if (result.timedOut) deps.missed(from);
  }
}

/** Answer or decline from the main window instead of the pop-up. */
function answer(id, yes) {
  const ring = rings.get(id);
  if (!ring) return;
  rings.delete(id);
  clearInterval(ring.sound);
  deps.prompts.cancel(`call-${id}`);
  deps.notifyRenderer('call:ringing', [...rings].map(([c, r]) => ({ call: c, from: r.from })));
  if (yes) join(id, { kind: 'friend', from: ring.from });
  else deps.service.declineCall(id).catch(() => {});
}

/** Answered or declined on another device of ours, or the caller gave up ("over"). */
function onStopRinging(msg, over) {
  const id = String(msg.call || '');
  const ring = rings.get(id);
  if (!ring) return;
  rings.delete(id);
  clearInterval(ring.sound);
  deps.prompts.cancel(`call-${id}`);
  deps.notifyRenderer('call:ringing', [...rings].map(([c, r]) => ({ call: c, from: r.from })));
  if (over) deps.missed(ring.from);
}

// ---- in the call -------------------------------------------------------------------------------------

function setMuted(on) {
  if (!call) return;
  call.muted = Boolean(on);
  if (!call.muted) call.deafened = false; // unmuting while deafened turns both off, like Discord
  pushState();
}

function setDeafened(on) {
  if (!call) return;
  call.deafened = Boolean(on);
  pushState();
}

function pushState() {
  command({ type: 'config', config: { muted: call.muted, deafened: call.deafened } });
  send({ type: 'state', muted: call.muted, deafened: call.deafened });
  changed();
}

/** How loud one person is for you (0 to 2), remembered per account. */
function setVolume(user, value) {
  const v = Math.min(2, Math.max(0, Number(value)));
  if (!Number.isFinite(v)) return;
  const volumes = { ...(deps.store.get('callVolumes') || {}) };
  if (Math.abs(v - 1) < 0.02) delete volumes[String(user)];
  else volumes[String(user)] = Math.round(v * 100) / 100;
  deps.store.set('callVolumes', volumes);
  command({ type: 'config', config: { volumes } });
  changed();
}

/** Settings › Voice changed (microphone, speaker, noise suppression, mute shortcut). */
function settingsChanged() {
  command({ type: 'config', config: engineConfig() });
}

let testing = false;
async function testMic(on) {
  testing = Boolean(on);
  if (testing) await ensureEngine();
  command({ type: 'test', on: testing });
  if (!testing) idleEngine();
}

async function listDevices() {
  await ensureEngine();
  const p = new Promise((resolve) => devicesWaiting.push(resolve));
  command({ type: 'devices' });
  const result = await Promise.race([p, new Promise((r) => setTimeout(() => r(devices), 4000))]);
  idleEngine();
  return result;
}

/** Relay logins for when two devices can't reach each other directly. */
async function iceServers() {
  const stun = { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] };
  if (turn.servers && Date.now() - turn.at < TURN_KEEP_MS) return [stun, ...turn.servers];
  try {
    const t = await deps.service.turnCredentials();
    turn = { at: Date.now(), servers: [{ urls: t.urls, username: t.username, credential: t.credential }] };
    return [stun, ...turn.servers];
  } catch {
    return turn.servers ? [stun, ...turn.servers] : [stun];
  }
}

// ---- what the app shows ------------------------------------------------------------------------------

/** The call as the main window and the stream button show it (null: not in a call). */
function view() {
  if (!call) return null;
  const volumes = deps.store.get('callVolumes') || {};
  return {
    id: call.id,
    kind: call.kind,
    title: call.kind === 'party' ? call.title : '',
    status: call.status,
    since: call.since,
    muted: call.muted,
    deafened: call.deafened,
    speaking: speaking.me,
    micError: call.micError,
    people: [...call.people.values()].map((p) => ({
      peer: p.peer, user: p.user, name: p.name, avatar: p.avatar || '', muted: Boolean(p.muted), deafened: Boolean(p.deafened),
      speaking: speaking.peers.includes(p.peer), volume: Number(volumes[String(p.user)] ?? 1),
    })),
    ringing: [...call.ringing.keys()],
  };
}

function changed() {
  const v = view();
  const text = JSON.stringify(v);
  if (text === lastView) return;
  lastView = text;
  deps.notifyRenderer('call:state', v);
  events.emit('state', v);
}

/** Join the voice chat of the party we're in. */
function joinParty() {
  const p = deps.arcade.localParty();
  if (!p || (p.role !== 'host' && p.status !== 'in')) return { ok: false, message: 'You aren’t in a party.' };
  join(`p${p.id}`, { kind: 'party', title: p.title });
  return { ok: true };
}

ipcMain.handle('call:state', () => ({ call: view(), ringing: [...rings].map(([c, r]) => ({ call: c, from: r.from })) }));
ipcMain.handle('call:start', (_e, usernames) => start((Array.isArray(usernames) ? usernames : [usernames]).map(String).slice(0, 9)));
ipcMain.handle('call:invite', (_e, username) => invite(String(username || '')));
ipcMain.handle('call:answer', (_e, id, yes) => answer(String(id || ''), Boolean(yes)));
ipcMain.handle('call:joinParty', () => joinParty());
ipcMain.handle('call:leave', () => leave());
ipcMain.handle('call:mute', (_e, on) => setMuted(on));
ipcMain.handle('call:deafen', (_e, on) => setDeafened(on));
ipcMain.handle('call:volume', (_e, user, value) => setVolume(Number(user), value));
ipcMain.handle('call:devices', () => listDevices());
ipcMain.handle('call:test', (_e, on) => testMic(on));

function shutdown() {
  leave({ quiet: true });
  for (const id of [...rings.keys()]) onStopRinging({ call: id }, false);
}

module.exports = {
  init, events, view, join, joinParty, leave, start, invite, setMuted, setDeafened, settingsChanged,
  onRing, onStopRinging, shutdown, inCall: () => Boolean(call),
};
