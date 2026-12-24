// Arcade parties, the PC app's side: hosting one (open, answer requests, kick) and playing in one (join, connect,
// stream, chat). The service (cloud/src/index.js "Arcade parties") keeps the list and decides who is in; this
// file turns that into pairing limited devices on this PC, and into a stream on the other side.
//
// Host: opening a party starts the chosen app and tells the service. Each approved member pairs through a
// direct connection like a friend does, but gets only "see the stream and use a controller", limited to the
// party's one app (no app list, no launching, no quitting, no mouse or keyboard). A member that is removed,
// leaves or whose party closes is unpaired.
// Guest: join (right away or after the host's yes), then Play connects, pairs and streams. Chat goes through a
// WebSocket opened here, because the app's pages may not open connections themselves.
'use strict';

const service = require('./friends-service');

const BEAT_MS = 60 * 1000;
const CHAT_KEEP = 100;

let deps = null;
let opening = false; // a party is being opened: don't take it for a leftover
let hosted = null; // { id, code, appUuid, appName } while this PC hosts a party
let beatTimer = null;
let windowTimer = null;
let mine = null; // the party this account hosts or is in, as GET /party says
let wantPlay = false; // joined with Play in mind: start streaming as soon as the host lets us in
let chat = { socket: null, party: 0, messages: [], retry: null, closing: false };

const notify = (channel, payload) => deps.notifyRenderer(channel, payload);
const changed = () => notify('arcade:changed');

function init(d) {
  deps = d;
}

// ---- State -------------------------------------------------------------------------------------------

async function refresh() {
  if (!service.signedIn()) {
    mine = null;
    return null;
  }
  const before = JSON.stringify(mine);
  try {
    const res = await service.myParty();
    mine = res && res.party ? res.party : null;
  } catch {
    return mine; // offline for a moment: keep what we knew
  }
  if (hosted && (!mine || mine.role !== 'host' || mine.id !== hosted.id)) await forgetHosted();
  // A party this account hosts but this app knows nothing about (Moonshine was restarted): its shared window is gone,
  // so guests would see the whole PC. Close it.
  if (!opening && !hosted && mine && mine.role === 'host') {
    await service.closeParty().catch(() => {});
    mine = null;
  }
  if (!mine) stopChat();
  else if (mine.status === 'in' && chat.party !== mine.id) startChat(mine.id);
  await dropGoneMembers();
  await limitKnownMembers();
  if (JSON.stringify(mine) !== before) changed();
  return mine;
}

async function state() {
  await refresh();
  return {
    signedIn: service.signedIn(),
    party: mine,
    hosting: hosted ? { hwnd: hosted.hwnd, name: hosted.appName } : null,
    chat: localChat(),
    username: service.username(),
  };
}

// ---- Host ----------------------------------------------------------------------------------------------

const live = (id) => Boolean(hosted && hosted.id === id);

/** Is this user an approved member of the party this PC hosts? The service is asked every time. */
async function memberOk(party, user) {
  if (!live(Number(party))) return false;
  await refresh();
  return Boolean(mine && mine.role === 'host' && mine.id === hosted.id
    && mine.members.some((m) => m.user === Number(user) && m.status === 'in'));
}

async function open(opts) {
  if (!service.signedIn()) throw new Error('Sign in first (the Friends tab).');
  if ((await deps.apollo.serviceState()) !== 'running') throw new Error('Hosting isn’t on right now. Turn off Do not disturb, or wait a moment.');
  if (!deps.hub.isConnected()) throw new Error('Moonshine isn’t connected to its service right now. Try again in a moment.');
  const all = await deps.apollo.getApps().catch(() => ({ apps: [] }));
  const list = all.apps || [];
  let app = list.find((a) => a.uuid === opts.appUuid);
  let win = null;
  if (opts.hwnd) {
    if (deps.windowShareBusy()) throw new Error('You are sharing a window with a friend right now. Stop that first.');
    // Sharing one window: stream the Desktop entry, but capture only that window
    win = ((await deps.apollo.windows().catch(() => ({}))).windows || []).find((w) => w.hwnd === Number(opts.hwnd));
    if (!win) throw new Error('That window closed. Choose another.');
    app = list.find((a) => a.name === 'Desktop') || list.find((a) => a.uuid === opts.appUuid);
  }
  if (!app) throw new Error('Choose the game or app to play.');
  // Start it now so people who join find it running (they can't start apps themselves)
  if (all.current_app !== app.uuid) {
    await deps.apollo.launchApp(app.uuid);
    // Some launchers close or hand over to another program right away. Joiners would then be asked to quit what is
    // really running, so don't open the party unless the app stays up.
    let up = false;
    for (let i = 0; i < 8 && !up; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      up = ((await deps.apollo.getApps().catch(() => ({}))).current_app === app.uuid);
    }
    if (!up) throw new Error(`${app.name} didn’t start on this PC, so friends couldn’t join it. Start it yourself, then open the party.`);
  }
  if (win) await deps.apollo.setWindowShare(win.hwnd);
  const name = win ? win.title : app.name;
  let res;
  opening = true;
  try {
    res = await service.openParty({
      title: String(opts.title || '').trim() || `${service.username() || 'My'}’s Party`, game: name, maxPlayers: Number(opts.maxPlayers) || 3,
      visibility: opts.visibility === 'private' ? 'private' : 'public', askFirst: Boolean(opts.askFirst),
    });
  } catch (err) {
    opening = false;
    if (win) await deps.apollo.setWindowShare(0).catch(() => {});
    throw err;
  }
  hosted = { id: res.id, code: res.code, appUuid: app.uuid, appName: name, hwnd: win ? win.hwnd : 0 };
  opening = false;
  if (win) watchWindow();
  clearInterval(beatTimer);
  beatTimer = setInterval(() => service.beatParty().catch(() => {}), BEAT_MS);
  await refresh();
  return state();
}

/** Unpair every device a party let in; a device that was already paired before gets its old settings back instead. */
async function unpairGuests(only) {
  const leaving = Object.entries(deps.store.get('partyDevices') || {}).filter(([, rec]) => !only || only(rec));
  if (!leaving.length) return;
  const clients = await deps.apollo.listClients().catch(() => null);
  if (!clients) return; // the host isn't answering: they stay on the list and cleanUp tries again
  for (const [uuid, rec] of leaving) {
    await deps.apollo.disconnectClient(uuid).catch(() => {});
    const client = clients.find((c) => c.uuid === uuid);
    if (client) {
      const done = rec.restore ? deps.apollo.updateClient(client, rec.restore) : deps.apollo.unpair(uuid);
      if (!(await done.then(() => true, () => false))) continue;
    }
    if (!rec.restore) {
      const users = { ...deps.store.get('pairedDevices') };
      delete users[uuid];
      deps.store.set('pairedDevices', users);
    }
    const all = { ...deps.store.get('partyDevices') };
    delete all[uuid];
    deps.store.set('partyDevices', all);
  }
  notify('host:changed');
}

/** No party is open here, so anything still limited for one is left over from a quit or a crash. */
async function cleanUp() {
  if (!hosted && !opening) await unpairGuests();
}

/** A member who left, was removed or never got in loses the pairing they got. */
async function dropGoneMembers() {
  if (!hosted || !mine || mine.role !== 'host') return;
  const inNow = new Set(mine.members.filter((m) => m.status === 'in').map((m) => m.user));
  await unpairGuests((rec) => rec.party === hosted.id && !inNow.has(rec.user));
}

/**
 * A member who already had this PC paired (as a friend, say) would be treated as a normal device, and refused
 * while a window is shared. For the party it is limited like a new guest; its old settings come back afterwards.
 */
async function limitKnownMembers() {
  if (!hosted || !mine || mine.role !== 'host') return;
  const inNow = new Map(mine.members.filter((m) => m.status === 'in').map((m) => [String(m.username).toLowerCase(), m.user]));
  if (!inNow.size) return;
  const known = deps.store.get('partyDevices') || {};
  const owners = deps.store.get('pairedDevices') || {};
  const clients = await deps.apollo.listClients().catch(() => []);
  for (const c of clients) {
    const user = inNow.get(String((owners[c.uuid] || {}).user || '').toLowerCase());
    if (!user || known[c.uuid]) continue;
    const limits = memberSettings(deps.P);
    const restore = { perm: c.perm, require_approval: c.require_approval, only_app: c.only_app || '' };
    deps.store.set('partyDevices', { ...(deps.store.get('partyDevices') || {}), [c.uuid]: { party: hosted.id, user, restore } });
    await deps.apollo.updateClient(c, limits).catch(() => {});
  }
}

const WINDOW_GONE_MS = 2 * 60 * 1000; // how long a closed window may stay closed before the party ends

/** The shared window closes: guests see black while the host picks another (Change window), up to two minutes. */
function watchWindow() {
  clearInterval(windowTimer);
  let goneSince = 0;
  windowTimer = setInterval(async () => {
    if (!hosted || !hosted.hwnd) return clearInterval(windowTimer);
    const res = await deps.apollo.windows().catch(() => null);
    if (!res) return; // host busy for a moment
    if ((res.windows || []).some((w) => w.hwnd === hosted.hwnd)) {
      goneSince = 0;
      if (res.share !== hosted.hwnd) await deps.apollo.setWindowShare(hosted.hwnd).catch(() => {}); // never leave it on the whole PC
      return;
    }
    if (!goneSince) {
      goneSince = Date.now();
      deps.say('The shared window closed. Pick another one with Change window within 2 minutes, or the party ends.');
    } else if (Date.now() - goneSince > WINDOW_GONE_MS) {
      deps.say('No window was shared for 2 minutes, so the party ended.');
      close().catch(() => {});
    }
  }, 4000);
}

/** Share a different window with the party, without ending it. */
async function changeWindow(hwnd) {
  if (!hosted || !hosted.hwnd) throw new Error('This party isn’t sharing a window.');
  const win = ((await deps.apollo.windows().catch(() => ({}))).windows || []).find((w) => w.hwnd === Number(hwnd));
  if (!win) throw new Error('That window closed. Choose another.');
  await deps.apollo.setWindowShare(win.hwnd);
  hosted.hwnd = win.hwnd;
  hosted.appName = win.title;
  watchWindow();
  await service.updateParty({ game: win.title }).catch(() => {}); // the party's name stays; the list shows the new window
  await refresh();
  return state();
}

/** Without its window there is nothing safe to show: the party ends (guests are removed first). */
async function stopWindowShare() {
  if (!hosted || !hosted.hwnd) return;
  deps.say('Window sharing stopped, so the party ended.');
  await close();
}

/** Guests are removed BEFORE the window share ends, so nobody ever sees the whole PC. */
async function forgetHosted() {
  clearInterval(windowTimer);
  clearInterval(beatTimer);
  const hwnd = hosted && hosted.hwnd;
  hosted = null;
  await unpairGuests();
  if (hwnd) await deps.apollo.setWindowShare(0).catch(() => {});
}

async function close() {
  if (hosted || (mine && mine.role === 'host')) await service.closeParty().catch(() => {});
  await forgetHosted();
  await refresh();
  return state();
}

const answer = async (user, allow) => { await service.answerParty({ user: Number(user), allow: Boolean(allow) }); await refresh(); return state(); };
const localParty = () => mine;
const localChat = () => (mine && chat.party === mine.id ? chat.messages : []);

const mute = async (user, muted) => { await service.muteParty({ user: Number(user), muted: Boolean(muted) }); await refresh(); return state(); };
const kick = async (user, block) => { await service.kickParty({ user: Number(user), block: Boolean(block) }); await refresh(); return state(); };

/** What a newly paired device from a party gets: see, hear, a controller, and only the party's app. */
function memberSettings(P) {
  return { perm: (P.list | P.view | P.controller) >>> 0, require_approval: false, only_app: hosted ? hosted.appUuid : '' };
}

/** A member's device just paired: remember whose it is, so it goes when they do. */
function rememberDevice(uuid, party, user) {
  deps.store.set('partyDevices', { ...(deps.store.get('partyDevices') || {}), [uuid]: { party, user: Number(user) } });
}

// ---- Guest ---------------------------------------------------------------------------------------------

const parties = () => service.parties();

async function join(sel) {
  const res = await service.joinParty(sel);
  wantPlay = true;
  await refresh();
  if (res.status === 'in') play().catch((err) => notify('app:toast', err.message));
  else notify('app:toast', 'Asking the host. You’ll join as soon as they say yes.');
  return state();
}

async function leave() {
  wantPlay = false;
  await service.leaveParty().catch(() => {});
  await refresh();
  return state();
}

/** Connect to the host's PC, pair if this is the first time, and start the stream. */
async function play() {
  await refresh();
  if (!mine || mine.role !== 'member' || mine.status !== 'in') throw new Error('You aren’t in a party yet.');
  const host = mine.host;
  const name = `${host.user || 'Party'}’s PC`;
  const address = await deps.tunnels.connect({ hostUuid: host.uuid, device: host.device, port: host.port, name });
  const target = { uuid: host.uuid, name, address, moonshine: true };
  let apps = await deps.moonlight.listApps(address);
  if (!apps) {
    deps.showWindow();
    const res = await deps.pairWith(target, { quiet: true });
    if (!res.ok) throw new Error(res.reason === 'cancelled' ? 'Joining cancelled.' : `Couldn’t pair with ${name}. Ask the host to check their party.`);
    apps = await deps.moonlight.listApps(address);
  }
  // Ask for the party's own app: asking for any other makes the player offer to quit the running one. A shared window
  // runs on the Desktop entry, and its party is named after the window.
  const list = apps || [];
  const pick = list.find((a) => a.name === mine.game) || list.find((a) => a.name === 'Desktop' && !list.some((b) => b.name === mine.game));
  const appName = (pick || list[0] || {}).name || mine.game;
  if (!appName) throw new Error('The party’s game isn’t running yet. Try again in a moment.');
  deps.reachCache.set(host.uuid, { at: Date.now(), address, paired: true });
  deps.startStream(target, appName);
}

const report = (user, reason) => (mine ? service.reportParty({ party: mine.id, user: Number(user), reason: String(reason || '') }) : Promise.resolve());

// ---- Chat ------------------------------------------------------------------------------------------------

function pushChat(m) {
  chat.messages.push(m);
  if (chat.messages.length > CHAT_KEEP) chat.messages.shift();
  notify('arcade:chat', m);
}

function stopChat() {
  chat.closing = true;
  clearTimeout(chat.retry);
  if (chat.socket) { try { chat.socket.close(); } catch { /* closed */ } }
  chat = { socket: null, party: 0, messages: [], retry: null, closing: false };
}

function startChat(party) {
  stopChat();
  chat.party = party;
  connectChat(party, 0);
}

async function connectChat(party, attempt) {
  if (chat.party !== party) return;
  try {
    const ticket = await service.hubTicket();
    const socket = new WebSocket(`${service.SERVICE_URL.replace(/^http/, 'ws')}/party/chat?ticket=${encodeURIComponent(ticket)}`);
    chat.socket = socket;
    socket.addEventListener('open', () => {
      attempt = 0;
      socket.send(JSON.stringify({ hello: true })); // the room delivers its own close reliably only after we've spoken
    });
    socket.addEventListener('message', (e) => {
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      if (m.type === 'history') {
        chat.messages = (m.messages || []).map((x) => ({ type: 'message', ...x }));
        notify('arcade:chat', { type: 'history', messages: chat.messages });
      } else if (m.type === 'message') pushChat(m);
      else if (m.type === 'slow') notify('arcade:chat', { type: 'slow' });
      else if (m.type === 'muted') notify('arcade:chat', { type: 'muted', muted: Boolean(m.muted) });
    });
    socket.addEventListener('close', (e) => {
      if (chat.socket !== socket) return;
      chat.socket = null;
      if (chat.party !== party || e.code === 4001) return; // we left, or were removed
      chat.retry = setTimeout(() => connectChat(party, attempt + 1), Math.min(30000, 1000 * 2 ** attempt));
    });
  } catch {
    if (chat.party === party) chat.retry = setTimeout(() => connectChat(party, attempt + 1), Math.min(30000, 1000 * 2 ** attempt));
  }
}

function say(text) {
  const s = chat.socket;
  const t = String(text || '').trim();
  if (!s || s.readyState !== WebSocket.OPEN || !t) return false;
  s.send(JSON.stringify({ text: t.slice(0, 300) }));
  return true;
}

// ---- Live notices from the service -------------------------------------------------------------------

/** A "party" message came in over the live link. */
async function onMessage(msg) {
  await refresh();
  if (msg.what === 'request' && hosted) {
    notify('app:toast', `${msg.username || 'Someone'} wants to join your party. Open the Arcade tab to answer.`);
  } else if (msg.what === 'joined' && hosted) {
    notify('app:toast', `${msg.username || 'Someone'} joined your party.`);
  } else if (msg.what === 'allowed') {
    notify('app:toast', 'The host let you in.');
    if (wantPlay) play().catch((err) => notify('app:toast', err.message));
  } else if (msg.what === 'removed') {
    wantPlay = false;
    const why = { kicked: 'The host removed you from the party.', blocked: 'You can’t be in that party.', denied: 'The host said no.' }[msg.reason];
    if (why) notify('app:toast', why);
  } else if (msg.what === 'closed' && !hosted) {
    wantPlay = false;
    notify('app:toast', 'The party closed.');
  }
}

/** Quitting Moonshine closes this PC's party, so nobody is left waiting on one that's gone. */
async function shutdown() {
  if (hosted) await close().catch(() => {});
  stopChat();
}

module.exports = {
  init, state, parties, open, close, answer, kick, mute, localParty, localChat, join, leave, play, report, say,
  memberOk, live, memberSettings, rememberDevice, onMessage, shutdown, cleanUp, hostedParty: () => hosted, stopWindowShare, changeWindow,
};
