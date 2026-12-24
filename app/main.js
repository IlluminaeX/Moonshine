// Moonshine: one window to host (Apollo) and connect (Moonlight).
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const os = require('os');
const { execFile } = require('child_process');
const { pathToFileURL } = require('url');
const {
  app, BrowserWindow, Tray, ipcMain, dialog, nativeImage, nativeTheme, shell, protocol, net,
  powerMonitor, clipboard, desktopCapturer,
} = require('electron');

const store = require('./lib/store');
const apollo = require('./lib/apollo');
const moonlight = require('./lib/moonlight');
const library = require('./lib/library');
const beta = require('./lib/beta');
const wol = require('./lib/wol');
const gameDetect = require('./lib/game-detect');
const discord = require('./lib/discord-presence');
const { activity: discordActivityFor } = require('./lib/discord-activity');
const files = require('./lib/files');
const wifi = require('./lib/wifi');
const streamSettings = require('./lib/stream-settings');
const tailscale = require('./lib/tailscale');
const invite = require('./lib/invite');
const prompts = require('./lib/prompts');
const trayMenu = require('./lib/traymenu');
const partyBar = require('./lib/partybar');
const streamButton = require('./lib/streambutton');
const localApi = require('./lib/local-api');
const service = require('./lib/friends-service');
const hub = require('./lib/hub');
const tunnels = require('./lib/tunnels');
const { findPc, knownAddresses, isTailnetAddress, isPrivateAddress } = require('./lib/account-pcs');
const arcade = require('./lib/arcade');
const calls = require('./lib/calls');
const webplay = require('./lib/webplay');
const settingsSync = require('./lib/settings-sync');
const updater = require('./lib/updater');
const speedtest = require('./lib/speedtest');

let mainWindow = null;
let tray = null;
let quitting = false;
let streamProcess = null;
let streamAddress = ''; // the address the running stream uses
let streamStarting = false;
let pairProcess = null;

const icon = nativeImage.createFromPath(path.join(__dirname, 'assets', 'moonshine.png'));
app.setAppUserModelId('Moonshine.App'); // the player uses the same id (patches/moonlight-qt.patch), so Windows shows one taskbar button for both
const BOX_ART_DIR = path.join(process.env.LOCALAPPDATA || '', 'Moonshine', 'Moonshine', 'cache', 'boxart');

// A second copy (a link click, a second shortcut) only hands its arguments to the running one and quits.
// app.quit() lets this file finish loading, so startup below checks `primary` to skip windows and timers.
const primary = app.requestSingleInstanceLock();
if (!primary) app.quit();

// boxart://<host uuid>/<app id> serves the box art Moonlight has cached.
protocol.registerSchemesAsPrivileged([{ scheme: 'boxart', privileges: { standard: true, secure: true } }]);

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1000,
    height: 720,
    minWidth: 720,
    minHeight: 520,
    title: 'Moonshine',
    icon,
    backgroundColor: '#0e0a14',
    // Moonshine draws its own title bar; Windows still supplies the minimize, maximize and close buttons
    // (so snap layouts keep working), painted in the app's colours. No menu bar, so Alt does nothing.
    // The buttons are one pixel shorter than our 38px bar so the divider line under it (the bar's last row) runs
    // the full width instead of vanishing under them.
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#0e0a14', symbolColor: '#f7f1f3', height: 37 },
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
  });
  mainWindow.removeMenu();
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url);
    return { action: 'deny' };
  });
  // Windows sometimes brings the window forward without giving its page the keyboard (after a popup or a
  // native confirm closes, or on restoring from minimised), so text boxes ignore typing until you click
  // away and back. Hand the keyboard to the page whenever the window gains focus.
  const giveKeyboard = () => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.focus();
  };
  mainWindow.on('focus', giveKeyboard);
  mainWindow.on('show', giveKeyboard);
  mainWindow.on('restore', giveKeyboard);
  // Closing hides to the tray so friends can still connect.
  mainWindow.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
}

function showWindow() {
  if (!mainWindow) createWindow();
  mainWindow.show();
  mainWindow.focus();
  mainWindow.webContents.focus();
}

function notifyRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

async function refreshTray() {
  if (!tray) return;
  const state = await apollo.serviceState();
  const recent = store.get('recentHosts');
  const update = updater.getState();
  const dnd = isDnd();
  tray.setToolTip(['Moonshine', dnd ? 'do not disturb (closed to streams)' : ''].filter(Boolean).join(' · '));
  const dndItem = dnd ? {
    label: `Turn off Do not disturb${untilText(store.get('dndUntil')) ? ` (on${untilText(store.get('dndUntil'))})` : ''}`,
    click: () => setDnd(0),
  } : {
    label: 'Do not disturb',
    submenu: [
      { label: 'For 1 hour', click: () => setDnd(Date.now() + 60 * 60000) },
      { label: 'Until tomorrow morning', click: () => setDnd(nextMorning()) },
      { label: 'Until I turn it off', click: () => setDnd(-1) },
    ],
  };
  trayMenu.setItems([
    { label: 'Open Moonshine', click: showWindow },
    ...(['available', 'downloading', 'ready'].includes(update.status) ? [{
      label: update.status === 'downloading' ? `Downloading Moonshine ${update.version}…` : `Update to Moonshine ${update.version}`,
      enabled: update.status !== 'downloading',
      click: installUpdate,
    }] : []),
    { type: 'separator' },
    dndItem,
    ...(recent.length ? [{
      label: 'Connect to',
      submenu: recent.map((h) => ({ label: `${h.name}: ${h.app}`, click: () => startStream(h, h.app) })),
    }] : []),
    { type: 'separator' },
    { label: 'Quit', click: () => { quitting = true; app.quit(); } },
  ]);
}

// ---- Host: pairing and stream requests ----------------------------------------------
// The host engine holds every stream request from a device set to "ask before streaming" until
// this PC's user answers, and reports pairing requests: ones from another Moonshine, which sent its
// PIN along and only need an Accept, and ones that need the PIN typed. Moonshine polls for all of
// them and shows its own prompts (lib/prompts.js).

const PAIRING_MAX_AGE_S = 5 * 60; // older "needs a PIN" entries are devices that gave up
const INVITE_QUIET_MS = 15000;

const prompted = new Set(); // request keys that have had (or are having) their prompt
// Friends this PC invited to play: their address -> until when. Their pairing request and stream
// request are let through without a popup, since inviting them was the yes. Only for this short window:
// the device's own "ask before streaming" setting stays on, so the next time they connect it asks again.
const INVITE_VALID_MS = 2 * 60 * 1000;
const invitedFriends = new Map();
function wasInvited(address) {
  const until = invitedFriends.get(address);
  return Boolean(until && until > Date.now());
}
// Friends invited through the friends service (any connection, so no address to go by): username -> until
const invitedUsers = new Map();
/** Was whoever is behind this address invited to play (a friend's tunnel or Tailscale/LAN address)? */
function wasInvitedUser(address) {
  const src = tunnels.friendForSource(address);
  return userInvited((src && src.username) || friendAddresses.get(address));
}
function userInvited(who) {
  const until = who && invitedUsers.get(who);
  return Boolean(until && until > Date.now());
}
// Addresses of friends' devices (Tailscale or same home network) and your own (Tailscale only) -> their username
let friendAddresses = new Map();
/** Does this address belong to a device signed in to this PC's own account? (Vouched for by the service or by Tailscale.) */
function isOwnAddress(address) {
  const me = service.username();
  if (!me) return false;
  const src = tunnels.friendForSource(address);
  if (src && (src.invite || src.party)) return false;
  return ((src && src.username) || friendAddresses.get(address) || '').toLowerCase() === me.toLowerCase();
}
const openPrompts = new Set(); // request keys whose prompt is on screen or queued
// Addresses with a Moonshine pairing request in hand. Its PIN came with the request, so the host's
// "needs a PIN" entry for that address must not raise the PIN prompt. Value: Infinity while the
// request is open, then the time it finished.
const invitePairing = new Map();
let managedChecked = false;

/** Tailscale's { name, user } for a tailnet address; null for any other address. */
async function tailnetDevice(address) {
  return isTailnetAddress(address) ? tailscale.whois(address).catch(() => null) : null;
}

function fromLine(address, device) {
  if (device && device.user) return device.user;
  const friend = tunnels.friendForSource(address);
  if (friend) return `${friend.username || 'A Moonshine friend'}, connected directly`;
  return address ? `From ${address}` : '';
}

/** Remember which Tailscale user a paired device belongs to, to show in the Devices list. */
function rememberUser(uuid, user) {
  if (user) store.set('pairedDevices', { ...store.get('pairedDevices'), [uuid]: { user } });
}

/** The device a pairing just added. The handshake finishes a moment after the PIN is accepted. */
async function waitForNewClient(before, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const added = (await apollo.listClients()).find((c) => !before.has(c.uuid));
    if (added || Date.now() >= deadline) return added || null;
    await new Promise((r) => setTimeout(r, 500));
  }
}

/**
 * Wait for the pairing attempt that belongs to a request: one from the same address, started after
 * the request was made. Returns its request id (for submitPin, so the PIN can only land on this exact
 * attempt even if another pairing is also in progress), or '' if it never arrived.
 */
async function pairingAttemptArrived(offer, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { offers = [], pairing = [] } = await apollo.pendingRequests();
    if (!offers.some((o) => o.id === offer.id)) return ''; // expired
    const match = pairing.find((p) => p.address === offer.address && p.at >= offer.at);
    if (match) return match.id;
    if (Date.now() >= deadline) return '';
    await new Promise((r) => setTimeout(r, 500));
  }
}

/** A friend's Moonshine asked to pair and sent its PIN along (lib/invite.js), so Accept is all it takes. */
async function promptForOffer(offer) {
  try {
    const src = tunnels.friendForSource(offer.address);
    if (src && src.invite && !inviteLive(src.invite)) { // an invite that ended can't pair any more
      await apollo.decidePair(offer.id, false);
      return;
    }
    const device = await tailnetDevice(offer.address);
    const name = (device && device.name) || offer.name;
    const friend = friendAddresses.get(offer.address) || (src || {}).username;
    const partyMember = Boolean(src && src.party && arcade.live(src.party));
    if (src && src.party && !partyMember) { // a party that closed can't pair any more
      await apollo.decidePair(offer.id, false);
      return;
    }
    const choice = wasInvited(offer.address) || friend || partyMember ? { ok: true, checked: false } : await prompts.ask({
      key: `offer:${offer.id}`,
      title: `${name} wants to pair with this PC`,
      details: [fromLine(offer.address, device), 'Once paired, it can ask to stream from this PC.'],
      accept: 'Accept',
      decline: 'Decline',
      checkbox: 'Let it stream without asking each time',
    });
    if (choice.cancelled) return; // the request expired
    if (!choice.ok) {
      await apollo.decidePair(offer.id, false);
      return;
    }

    const before = new Set((await apollo.listClients()).map((c) => c.uuid));
    const requestId = await pairingAttemptArrived(offer);
    if (!requestId || !(await apollo.submitPin(offer.pin, name, 0, requestId))) {
      await apollo.decidePair(offer.id, false);
      notifyRenderer('app:toast', `Pairing with ${name} didn’t complete. Ask them to try again.`);
      return;
    }
    const added = await waitForNewClient(before);
    if (added) {
      rememberUser(added.uuid, friend || (device && device.user));
      const asGuest = Boolean(src && src.invite);
      if (asGuest) attachInviteDevice(src.invite, added.uuid);
      if (partyMember) {
        arcade.rememberDevice(added.uuid, src.party, src.partyUser);
        await setUpNewDevice(added, arcade.memberSettings(P));
        await apollo.decidePair(offer.id, true);
        notifyRenderer('host:changed');
        return;
      }
      // A phone or PC on your own account is yours: it streams without asking each time
      const ownDevice = isOwnAddress(offer.address);
      await setUpNewDevice(added, ownDevice ? { require_approval: false, perm: OWN_DEVICE_PERMS }
        : choice.checked || asGuest ? { require_approval: false } : {});
      if (!asGuest) await replaceStaleDevice(added, friend || (device && device.user)).catch(() => {});
      await limitFriendDevices().catch(() => {});
    }
    await apollo.decidePair(offer.id, true);
    if (!friend) notifyRenderer('app:toast', `Paired with ${name}.`); // friends pair quietly
    notifyRenderer('host:changed');
  } finally {
    invitePairing.set(offer.address, Date.now());
  }
}

/** A device paired the plain Moonlight way is showing a PIN and waiting for it to be typed here. */
async function promptForPin(request) {
  const device = await tailnetDevice(request.address);
  const choice = await prompts.ask({
    key: `pin:${request.id}`,
    title: 'A device wants to pair with this PC',
    details: [fromLine(request.address, device), 'Type the PIN it’s showing. Only pair devices you trust.'],
    accept: 'Pair',
    decline: 'Ignore',
    pin: true,
    name: device ? device.name : '',
  });
  if (!choice.ok) return;

  const before = new Set((await apollo.listClients()).map((c) => c.uuid));
  await apollo.submitPin(choice.pin, choice.name, 0, request.id);
  const added = await waitForNewClient(before, 8000);
  if (added) {
    // A friend connecting directly is known by their Moonshine name, so files can be sent to them
    const friendUser = (tunnels.friendForSource(request.address) || {}).username || friendAddresses.get(request.address);
    const owner = friendUser || (device && device.user);
    rememberUser(added.uuid, owner);
    await setUpNewDevice(added, isOwnAddress(request.address) ? { require_approval: false, perm: OWN_DEVICE_PERMS } : {}).catch(() => {});
    await replaceStaleDevice(added, owner).catch(() => {});
    await limitFriendDevices().catch(() => {});
    notifyRenderer('app:toast', `Paired with ${added.name}. It will ask before each stream.`);
    notifyRenderer('host:changed');
  } else {
    notifyRenderer('app:toast', 'Pairing didn’t complete. The PIN may have been wrong; try again from that device.');
  }
}

/** A paired device set to "ask before streaming" wants to start or rejoin a stream. */
// A PC is either watching a stream or hosting one, never both. Otherwise two PCs can watch each other (the picture
// repeats forever), or a guest's controllers reach this PC and are sent on to the PC it is watching, and the sound doubles.
let lastChainToast = 0;
async function refuseChain(guests) {
  const others = guests.filter((g) => !isOwnDevice(g.uuid));
  if (!others.length) return;
  await Promise.all(others.map((g) => apollo.disconnectClient(g.uuid).catch(() => {})));
  if (Date.now() - lastChainToast < 60000) return;
  lastChainToast = Date.now();
  notifyRenderer('app:toast', `${others.map((g) => g.name).join(', ')} was disconnected: you can’t host a stream while you’re watching another one. Leave that stream first.`);
}

/** A device paired as a stranger that turns out to be yours: from now on it is treated as your own. */
async function claimOwnDevice(request) {
  if (isOwnDevice(request.uuid) || lentOut(request.uuid) || !isOwnAddress(request.address)) return false;
  const client = (await apollo.listClients()).find((c) => c.uuid === request.uuid);
  if (!client) return false;
  rememberUser(client.uuid, service.username());
  await apollo.updateClient(client, { require_approval: false, perm: OWN_DEVICE_PERMS, only_app: '' });
  notifyRenderer('host:changed');
  return true;
}

const ownFixed = new Map(); // device uuid -> how it stood when it was last put right (so a change the host won't keep isn't tried forever)

/**
 * Your own devices always have everything and never ask; there is no setting for it. This puts right any that don't: one
 * paired long ago, or one that took over an old entry's settings. Limits of a running party or shared window, and a
 * change made for one stream on its guest card, stay until those end.
 */
async function fullAccessForOwnDevices(clients) {
  if (isHostingOff()) return; // everyone asks then (see enforcePause); your own devices are let in by promptForStream
  for (const c of clients) {
    if (!isOwnDevice(c.uuid) || lentOut(c.uuid) || c.uuid in (store.get('sessionPerm') || {})) continue;
    if ((c.perm & OWN_DEVICE_PERMS) >>> 0 === OWN_DEVICE_PERMS && !c.require_approval && !c.only_app) continue;
    const now = `${c.perm}|${c.require_approval}|${c.only_app || ''}`;
    if (ownFixed.get(c.uuid) === now) continue;
    ownFixed.set(c.uuid, now);
    await apollo.updateClient(c, { perm: (c.perm | OWN_DEVICE_PERMS) >>> 0, require_approval: false, only_app: '' }).catch(() => ownFixed.delete(c.uuid));
  }
}

async function promptForStream(request) {
  if (await claimOwnDevice(request)) {
    letIn.set(request.uuid, Date.now());
    await apollo.decideStream(request.id, true);
    return;
  }
  if (streamProcess && !isOwnDevice(request.uuid)) { // watching another PC: see refuseChain
    await apollo.decideStream(request.id, false);
    return;
  }
  if (isHostingOff() && (mayStay(request.uuid) || isOwnDevice(request.uuid))) { // Do Not Disturb: someone coming back, or you
    letIn.set(request.uuid, Date.now());
    await apollo.decideStream(request.id, true);
    return;
  }
  // A browser (lib/webplay.js) asks from this PC itself, so it is known by its device, not its address
  const web = webplay.viewerFor(request.uuid);
  const src = web || tunnels.friendForSource(request.address);
  if (src && src.invite) { // an invite guest: the link was the yes, for as long as it lasts
    const ok = inviteLive(src.invite);
    if (ok) { letIn.set(request.uuid, Date.now()); if (isHostingOff()) stayDevices.set(request.uuid, Date.now()); }
    await apollo.decideStream(request.id, ok);
    return;
  }
  if (src && src.party) { // a party member: being let into the party was the yes
    const ok = arcade.live(src.party);
    if (ok) { letIn.set(request.uuid, Date.now()); if (isHostingOff()) stayDevices.set(request.uuid, Date.now()); }
    await apollo.decideStream(request.id, ok);
    return;
  }
  if (web ? userInvited(web.username) : wasInvited(request.address) || wasInvitedUser(request.address)) {
    letIn.set(request.uuid, Date.now());
    await apollo.decideStream(request.id, true);
    return;
  }
  const device = web ? null : await tailnetDevice(request.address);
  const choice = await prompts.ask({
    key: `stream:${request.id}`,
    title: web ? `${web.username || 'Someone'} wants to play on this PC in a browser` : `${request.name || 'A device'} wants to stream from this PC`,
    details: [request.app ? `App: ${request.app}` : '', web ? `${web.name || 'A web browser'}, from Moonshine’s web player` : fromLine(request.address, device)],
    accept: 'Allow',
    decline: 'Decline',
    checkbox: 'Don’t ask again for this device',
  });
  if (choice.cancelled) return; // the request already timed out on the host
  if (choice.ok) letIn.set(request.uuid, Date.now());
  if (choice.ok && choice.checked) {
    const client = (await apollo.listClients()).find((c) => c.uuid === request.uuid);
    if (client) await apollo.updateClient(client, { require_approval: false });
    notifyRenderer('host:changed');
  }
  await apollo.decideStream(request.id, choice.ok);
}

/** A friend's Moonshine invites this PC's user to join a stream on their PC. */
async function promptForInvite(inv) {
  const device = await tailnetDevice(inv.address);
  const who = device && device.user ? device.user.replace(/@.*$/, '') : inv.name;
  const choice = await prompts.ask({
    key: `invite:${inv.id}`,
    title: `${who} invites you to play`,
    details: [`${inv.app} on ${inv.name}`, fromLine(inv.address, device)],
    accept: 'Join',
    decline: 'Not now',
  });
  if (choice.cancelled) return; // the invite expired
  await apollo.decideInvite(inv.id, choice.ok).catch(() => {});
  if (choice.ok) joinInvite(inv).catch((err) => notifyRenderer('app:toast', err.message));
}

// ---- Sending files between PCs ---------------------------------------------------------------
// transfers: id -> { id, dir: 'in'|'out', name, pc, size, sent, state, error, path }
const transfers = new Map();
const sendSignals = new Map();
const taking = new Set();

function fileSize(n) {
  const units = ['bytes', 'KB', 'MB', 'GB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${i ? n.toFixed(n < 10 ? 1 : 0) : n} ${units[i]}`;
}

function setTransfer(t) {
  transfers.set(t.id, { ...transfers.get(t.id), ...t });
  // Keep at most 20: the oldest finished ones go first
  for (const [id, old] of transfers) {
    if (transfers.size <= 20) break;
    if (old.state === 'done' || old.state === 'failed' || old.state === 'cancelled') transfers.delete(id);
  }
  transfers.get(t.id).at = Date.now();
  notifyRenderer('files:changed');
}

/**
 * A received file's name, safe to show and save: no invisible text-direction marks (U+202E can make
 * "photo" + "gnp.exe" read as "photoexe.png"), and not a name Windows reserves (CON, NUL, COM1...).
 */
function cleanFileName(name) {
  const s = String(name || 'file').replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, '').trim() || 'file';
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s) ? `_${s}` : s;
}
const RISKY_TYPES = /^\.(exe|msi|msix|bat|cmd|com|scr|ps1|vbs|vbe|js|jse|wsf|hta|lnk|reg|jar|dll|cpl|appx|appxbundle|iso|img|vhd|vhdx)$/i;

/** Mark a saved file as downloaded from another computer, so Windows warns before running it. */
function markDownloaded(file) {
  try { fs.writeFileSync(`${file}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n'); } catch { /* not NTFS */ }
}

/** True when a paired device is on this PC's own account (your phone), which needs no asking to send a file. */
function isOwnDevice(uuid) {
  const me = service.username();
  const owner = deviceUser(uuid);
  return Boolean(me && owner && owner.toLowerCase() === me.toLowerCase());
}

const deviceUser = (uuid) => ((store.get('pairedDevices') || {})[uuid] || {}).user || '';
/** "Bypass file restrictions" was switched on for this person (their account name, all their devices). */
const fileBypass = (user) => Boolean(user) && Boolean((store.get('fileBypass') || {})[String(user).toLowerCase()]);
/** "Allow launching apps" was switched on for this person (their account name, all their devices). Off by default. */
const launchApps = (user) => Boolean(user) && Boolean((store.get('launchApps') || {})[String(user).toLowerCase()]);
/**
 * People without "Allow launching apps" only get the whole PC: the host limits their devices to the "Desktop" entry
 * (its own per-device app limit, so they see no other app and can't start one). Your own devices, people with the
 * option on, and devices already limited to a party's or a shared app are left as they are.
 */
async function limitFriendDevices() {
  const list = await apollo.getApps().catch(() => null);
  const desktop = list && (list.apps || []).find((a) => a.name === apollo.DESKTOP_APP);
  if (!desktop) return;
  for (const c of await apollo.listClients().catch(() => [])) {
    const user = deviceUser(c.uuid);
    if (!user || isOwnDevice(c.uuid) || lentOut(c.uuid) || (c.only_app && c.only_app !== desktop.uuid)) continue;
    const want = launchApps(user) ? '' : desktop.uuid;
    // Pressing play starts (or joins) the Desktop entry, which the host treats like any app: it needs the "start" bit too
    const perm = ((c.perm | P.list | P.view | P.launch) >>> 0);
    const changes = {};
    if ((c.only_app || '') !== want) changes.only_app = want;
    if (perm !== (c.perm >>> 0) && !(store.get('sessionPerm') || {})[c.uuid]) changes.perm = perm;
    if (Object.keys(changes).length) await apollo.updateClient(c, changes).catch(() => {});
  }
}
/** Your own devices and people with the bypass option: no asking, and no limits on files. */
const filesUnrestricted = (uuid) => isOwnDevice(uuid) || fileBypass(deviceUser(uuid));

const DRIVING_MS = 1500;
/**
 * True when someone without the bypass option is steering this PC's mouse right now. A guest could otherwise
 * drag a file onto their own picture, or click Accept on their own offer, while nobody is at this PC.
 */
async function guestDriving() {
  const guests = await apollo.guests().catch(() => []);
  return guests.some((g) => !filesUnrestricted(g.uuid) && [g.mouse, g.touch].some((ms) => ms >= 0 && ms < DRIVING_MS));
}

/** A paired device wants to send this PC's user a file. */
async function promptForFile(f) {
  const name = cleanFileName(f.name);
  const ext = path.extname(name);
  if (filesUnrestricted(f.uuid)) { // your own device, or someone with the bypass option: no asking
    await apollo.decideFile(f.id, true).catch(() => {});
    setTransfer({ id: `in:${f.id}`, dir: 'in', name, pc: f.from, size: f.size, sent: 0, state: 'receiving' });
    return;
  }
  const choice = await prompts.ask({
    key: `file:${f.id}`,
    title: `${f.from} wants to send you a file`,
    details: [
      `${name} (${fileSize(f.size)})`,
      RISKY_TYPES.test(ext) ? `This is a ${ext.toLowerCase()} file: it can run programs. Only accept it if you trust ${f.from}.`
        : ext ? `File type: ${ext.toLowerCase()}` : 'This file has no type (extension).',
      'It will be saved in Downloads\\Moonshine.',
    ],
    accept: 'Accept',
    decline: 'Decline',
  });
  if (choice.cancelled) return; // the sender gave up, or it timed out
  if (choice.ok && await guestDriving()) { // the "Accept" click came from a guest's mouse
    await apollo.decideFile(f.id, false).catch(() => {});
    notifyRenderer('app:toast', 'A guest is using this PC’s mouse, so the file was declined. Try again when you’re at your PC.');
    return;
  }
  await apollo.decideFile(f.id, choice.ok).catch(() => {});
  if (choice.ok) setTransfer({ id: `in:${f.id}`, dir: 'in', name, pc: f.from, size: f.size, sent: 0, state: 'receiving' });
}

/**
 * The PC we are streaming from offers a file (its user dropped it on us on their Friends tab). Only the
 * device watching that PC asks; the file comes straight from that PC's host, through the stream's own
 * address (so it works over a direct connection or the relay too), and is saved in Downloads\Moonshine.
 */
async function onWatchingOffer(msg) {
  const uuid = String(msg.watching || '').toUpperCase();
  if (!uuid || !streamProcess || streamUuid.toUpperCase() !== uuid) return;
  const from = (msg.from && msg.from.username) || 'The host';
  const name = cleanFileName(String(msg.name || 'file'));
  const size = Number(msg.size) || 0;
  const ext = path.extname(name);
  const answer = (status) => hub.isConnected() && service.answerFileOffer({ id: msg.id, device: msg.from && msg.from.device, status }).catch(() => {});
  const own = from.toLowerCase() === String(service.username() || '').toLowerCase(); // your own PC never asks
  const choice = own ? { ok: true } : await prompts.ask({
    key: `file:${msg.id}`,
    title: `${from} wants to send you a file`,
    details: [
      `${name} (${fileSize(size)})`,
      RISKY_TYPES.test(ext) ? `This is a ${ext.toLowerCase()} file: it can run programs. Only accept it if you trust ${from}.` : 'It will be saved in Downloads\\Moonshine.',
    ],
    accept: 'Accept',
    decline: 'Decline',
  });
  if (!choice.ok) { answer('declined'); return; }
  answer('accepted');
  const address = streamAddress;
  const plain = /^(\[.*\]|[^:]+):\d+$/.test(address);
  const { host: hostName, port: addrPort } = library.splitAddress(address);
  const base = `http://${hostName.includes(':') ? `[${hostName}]` : hostName}:${plain ? addrPort : Number(msg.port) || library.DEFAULT_PORT}`;
  const id = `in:${msg.id}`;
  const dir = path.join(app.getPath('downloads'), 'Moonshine');
  let tmp = '';
  try {
    await fs.promises.mkdir(dir, { recursive: true });
    let dest = path.join(dir, name);
    for (let n = 2; fs.existsSync(dest); n++) dest = path.join(dir, `${path.basename(name, ext)} (${n})${ext}`);
    tmp = `${dest}.moonshine-part`;
    const fh = await fs.promises.open(tmp, 'w');
    try {
      for (let offset = 0; offset < size;) {
        const q = new URLSearchParams({ id: msg.id, key: msg.key, offset: String(offset) });
        const res = await fetch(`${base}/moonshine/take?${q}`, { signal: AbortSignal.timeout(30000) });
        if (!res.ok) throw new Error(res.status === 404 ? 'The file isn’t offered any more.' : 'Couldn’t get the file.');
        const piece = Buffer.from(await res.arrayBuffer());
        if (!piece.length) throw new Error('The file ended early.');
        await fh.write(piece, 0, piece.length, offset);
        offset += piece.length;
        setTransfer({ id, dir: 'in', name, pc: from, size, sent: offset, state: 'receiving' });
      }
    } finally {
      await fh.close();
    }
    await fs.promises.rename(tmp, dest);
    markDownloaded(dest);
    setTransfer({ id, dir: 'in', name: path.basename(dest), pc: from, size, sent: size, state: 'done', path: dest });
    notifyRenderer('app:toast', `${from} sent you ${path.basename(dest)}. It’s in Downloads\\Moonshine.`);
    answer('done');
  } catch (err) {
    if (tmp) fs.rm(tmp, { force: true }, () => {});
    setTransfer({ id, dir: 'in', name, pc: from, size, state: 'failed', error: err.message });
    answer('failed');
  }
}

/** A file has arrived on the host: copy it out to Downloads\Moonshine and let the host delete it. */
async function takeFile(f) {
  if (taking.has(f.id)) return; // once only; if it fails, that is shown, and the host drops its copy after 15 minutes
  taking.add(f.id);
  const transfer = { id: `in:${f.id}`, dir: 'in', pc: f.from, size: f.size };
  const dir = path.join(app.getPath('downloads'), 'Moonshine');
  const name = cleanFileName(f.name);
  const ext = path.extname(name);
  let tmp = '';
  try {
    await fs.promises.mkdir(dir, { recursive: true });
    let dest = path.join(dir, name);
    for (let n = 2; fs.existsSync(dest); n++) dest = path.join(dir, `${path.basename(name, ext)} (${n})${ext}`);
    tmp = `${dest}.moonshine-part`;
    const fh = await fs.promises.open(tmp, 'w');
    try {
      for (let offset = 0; offset < f.size;) {
        const piece = await apollo.fileData(f.id, offset);
        if (!piece.length) throw new Error('The file ended early.');
        await fh.write(piece, 0, piece.length, offset);
        offset += piece.length;
        setTransfer({ ...transfer, name, sent: offset, state: 'saving' });
      }
    } finally {
      await fh.close();
    }
    await fs.promises.rename(tmp, dest);
    markDownloaded(dest);
    await apollo.fileTaken(f.id).catch(() => {});
    setTransfer({ ...transfer, name: path.basename(dest), sent: f.size, state: 'done', path: dest });
    notifyRenderer('app:toast', `${f.from} sent you ${path.basename(dest)}. It’s in Downloads\\Moonshine.`);
  } catch (err) {
    if (tmp) fs.rm(tmp, { force: true }, () => {});
    setTransfer({ ...transfer, name, state: 'failed', error: err.message });
  }
}

/** Send files to a PC (from the PC list's button, a drop on it, or a drop onto its stream). */
async function sendFiles(pc, paths) {
  let address = pc.address;
  if (tunnels.isTunnelAddress(address)) address = await tunnels.ensureFor(address);
  for (const file of paths) {
    const id = `out:${crypto.randomUUID()}`;
    const signal = {};
    sendSignals.set(id, signal);
    const name = path.basename(file);
    setTransfer({ id, dir: 'out', name, pc: pc.name, size: 0, sent: 0, state: 'asking' });
    files.send({ ...pc, address }, file, ({ state, sent, size }) => setTransfer({ id, state, sent, size }), signal)
      .catch((err) => {
        const mine = signal.cancelled || err.message === 'Cancelled.';
        if (mine || err.code === 'cancelled') setTransfer({ id, state: 'cancelled', error: mine ? 'You cancelled it.' : err.message });
        else setTransfer({ id, state: 'failed', error: err.message });
        if (err.code === 'cancelled') notifyRenderer('app:toast', err.message);
        else if (err.code !== 'declined' && !mine) notifyRenderer('app:toast', err.message);
      })
      .finally(() => sendSignals.delete(id));
  }
}

/**
 * Send files to a friend's phone (Moonshine for Android). This PC offers each file through the friends
 * service (a name, a size and a one-time key); the phone asks its user "Save it?" and, on yes, fetches the
 * file from this PC's host over the same connection a stream would use. Nothing is uploaded anywhere.
 */
const phoneOffers = new Map(); // offer id -> { transfer id, name, pc, device, signal }

async function sendToPhone(user, device, phoneName, paths) {
  const ownPhone = user === 'me' || (Boolean(user) && Boolean(service.username()) && user.toLowerCase() === service.username().toLowerCase()); // 'me' is your own card
  if (isHostingOff() && !ownPhone) throw new Error('Hosting is off, so files can’t be sent from this PC. Turn off Do not disturb on the Friends tab.');
  await offerFiles(phoneName || user, paths, (self) => ({ device, hostUuid: self.uuid }));
}

/**
 * Send files to someone watching this PC right now (a drop on them on the Friends tab, or their Send file
 * button). The offer goes to their account; only the device that is streaming this PC asks them, and it
 * fetches the file from this PC's host over the stream's own connection.
 */
async function sendToGuest(user, label, paths) {
  if (!user) throw new Error('Files can only be sent to friends and party members watching with a Moonshine account.');
  await offerFiles(label || user, paths, (self) => ({ username: user, watching: self.uuid }));
}

/** Offer each file through the friends service: `target(self)` says who gets the offer. */
async function offerFiles(who, paths, target) {
  if (await guestDriving()) throw new Error('A guest is using this PC’s mouse right now, so files can’t be sent from it.');
  if (!hub.isConnected()) throw new Error('Moonshine isn’t connected to its service right now.');
  if ((await apollo.serviceState()) !== 'running') throw new Error('Hosting isn’t on right now. Turn off Do not disturb, or wait a moment. Files are fetched from this PC’s host.');
  const cfg = await apollo.getConfig().catch(() => ({}));
  const port = Number(cfg.port) || library.DEFAULT_PORT;
  const self = await library.serverInfo('127.0.0.1', port);
  if (!self) throw new Error('Hosting isn’t on right now. Turn off Do not disturb, or wait a moment.');
  for (const file of paths) {
    const offerId = crypto.randomBytes(12).toString('hex');
    const key = crypto.randomBytes(24).toString('base64url');
    const id = `out:${offerId}`;
    const name = path.basename(file);
    const signal = {};
    let size = 0;
    try {
      size = await apollo.shareFile(offerId, key, file);
      if (!size) throw new Error(`Couldn’t read ${name}.`);
      setTransfer({ id, dir: 'out', name, pc: who, size, sent: 0, state: 'asking' });
      sendSignals.set(id, signal);
      phoneOffers.set(offerId, { id, who, signal, accepted: false });
      await service.sendFileOffer({ ...target(self), id: offerId, port, key, name, size });
    } catch (err) {
      apollo.unshareFile(offerId).catch(() => {});
      phoneOffers.delete(offerId);
      sendSignals.delete(id);
      setTransfer({ id, dir: 'out', name, pc: who, size, sent: 0, state: 'failed', error: err.message });
      notifyRenderer('app:toast', err.message);
      continue;
    }
    watchPhoneOffer(offerId).catch(() => {});
  }
}

/** Follow one offer: waiting for the phone's answer, then how much it has fetched. */
async function watchPhoneOffer(offerId) {
  const started = Date.now();
  for (;;) {
    await new Promise((r) => setTimeout(r, 1000));
    const offer = phoneOffers.get(offerId);
    if (!offer) return; // declined, finished or failed: already shown
    const end = (state, error) => {
      setTransfer({ id: offer.id, state, error });
      apollo.unshareFile(offerId).catch(() => {});
      phoneOffers.delete(offerId);
      sendSignals.delete(offer.id);
    };
    if (offer.signal.cancelled) return end('cancelled', 'You cancelled it.');
    let share;
    try { share = (await apollo.shares()).find((s) => s.id === offerId); } catch { continue; }
    if (!share) return end(offer.accepted ? 'done' : 'failed', offer.accepted ? undefined : 'No answer.');
    if (share.sent > 0 || offer.accepted) setTransfer({ id: offer.id, state: share.state === 'done' ? 'done' : 'sending', sent: share.sent, size: share.size });
    if (share.state === 'done') {
      apollo.unshareFile(offerId).catch(() => {});
      phoneOffers.delete(offerId);
      sendSignals.delete(offer.id);
      notifyRenderer('app:toast', `${offer.who} has the file.`);
      return;
    }
    if (!offer.accepted && share.sent === 0 && Date.now() - started > 3 * 60 * 1000) return end('failed', `${offer.who} didn’t answer.`);
  }
}

/** The phone answered a file offer. */
function onFileAnswer(msg) {
  const offer = phoneOffers.get(String(msg.id || ''));
  if (!offer) return;
  if (msg.status === 'accepted') {
    offer.accepted = true;
    setTransfer({ id: offer.id, state: 'sending' });
  } else if (msg.status === 'declined' || msg.status === 'failed' || msg.status === 'cancelled') {
    const id = String(msg.id);
    apollo.unshareFile(id).catch(() => {});
    phoneOffers.delete(id);
    sendSignals.delete(offer.id);
    if (msg.status === 'cancelled') {
      setTransfer({ id: offer.id, state: 'cancelled', error: `${offer.who} cancelled the download.` });
      notifyRenderer('app:toast', `${offer.who} cancelled the download.`);
      return;
    }
    const declined = msg.status === 'declined';
    setTransfer({ id: offer.id, state: 'failed', error: declined ? `${offer.who} declined the file.` : `${offer.who} couldn’t get the file.` });
    if (!declined) notifyRenderer('app:toast', `${offer.who} couldn’t get the file.`);
  }
}

ipcMain.handle('files:sendToGuest', (_e, user, label, paths) => sendToGuest(String(user || ''), String(label || ''), (paths || []).filter(Boolean)));
ipcMain.handle('files:sendToPhone', (_e, user, device, name, paths) => sendToPhone(String(user || ''), Number(device), String(name || ''), (paths || []).filter(Boolean)));

ipcMain.handle('files:list', () => [...transfers.values()].reverse());
ipcMain.handle('files:send', (_e, pc, paths) => sendFiles(pc, (paths || []).filter(Boolean)));
ipcMain.handle('files:pick', async (_e, pc) => {
  const res = await dialog.showOpenDialog(mainWindow, { title: `Send files to ${pc.name}`, properties: ['openFile', 'multiSelections'] });
  if (!res.canceled && res.filePaths.length) await sendFiles(pc, res.filePaths);
  return !res.canceled;
});
ipcMain.handle('files:cancel', async (_e, id) => {
  id = String(id || '');
  const s = sendSignals.get(id);
  if (s) s.cancelled = true;
  const t = transfers.get(id);
  if (id.startsWith('in:') && t && t.state === 'receiving') { // a file arriving here: the sender's next piece is refused
    await apollo.decideFile(id.slice(3), false).catch(() => {});
    setTransfer({ id, state: 'cancelled', error: 'You cancelled it.' });
  }
});
ipcMain.handle('files:show', (_e, id) => {
  const t = transfers.get(id);
  if (t && t.path) shell.showItemInFolder(t.path);
});
ipcMain.handle('files:clear', () => {
  for (const [id, t] of transfers) if (t.state === 'done' || t.state === 'failed' || t.state === 'cancelled') transfers.delete(id);
  notifyRenderer('files:changed');
});

/** Connect to the PC that invited us: pair first if needed (they let it through), then stream. */
async function joinInvite(inv) {
  if (streamProcess) throw new Error('End the stream you’re in first.');
  const ipv6 = inv.address.includes(':');
  const host = ipv6 ? `[${inv.address}]` : inv.address;
  const address = inv.port === library.DEFAULT_PORT ? inv.address : `${host}:${inv.port}`;
  const info = await library.serverInfo(inv.address, inv.port, 4000);
  if (!info) throw new Error(`Couldn’t reach ${inv.name}. They may have stopped hosting.`);
  const target = { uuid: info.uuid, name: store.get('pcNames')[info.uuid] || info.name, address, moonshine: true };
  if (!(await moonlight.listApps(address))) {
    showWindow();
    const res = await pairWith(target);
    notifyRenderer('pair:state', null);
    if (!res.ok) throw new Error(res.reason === 'cancelled' ? 'Joining cancelled.' : `Couldn’t pair with ${target.name}.`);
  }
  startStream(target, inv.app);
}

// ---- Host: what new devices may do ------------------------------------------------------------
// The host's permission bits (src/crypto.h in upstream/apollo). A device paired from now on gets the
// set chosen in the Devices list, however it paired; devices paired before keep theirs.

const P = { list: 1 << 24, view: 1 << 25, launch: 1 << 26, controller: 1 << 8, touch: 1 << 9, pen: 1 << 10,
  mouse: 1 << 11, keyboard: 1 << 12, clipboardSet: 1 << 16, clipboardRead: 1 << 17, serverCommands: 1 << 20 };
const NEW_DEVICE_PERMS = {
  controller: P.list | P.view | P.launch | P.controller,
  full: P.list | P.view | P.launch | P.controller | P.touch | P.pen | P.mouse | P.keyboard
    | P.clipboardSet | P.clipboardRead,
  watch: P.list | P.view,
};
const OWN_DEVICE_PERMS = (NEW_DEVICE_PERMS.full | P.serverCommands) >>> 0; // your own devices: everything

function newDevicePerm() {
  return (NEW_DEVICE_PERMS[store.get('newDevicePerm')] ?? NEW_DEVICE_PERMS.controller) >>> 0;
}

function markKnown(uuids) {
  store.set('knownDevices', [...new Set([...(store.get('knownDevices') || []), ...uuids])]);
}

/** Give a just-paired device the default permissions (and any other settings), once. */
async function setUpNewDevice(client, extra = {}) {
  markKnown([client.uuid]);
  const changes = { perm: newDevicePerm(), ...extra };
  await apollo.updateClient(client, changes);
  Object.assign(client, changes);
}

/**
 * A device that pairs again (a new stream identity, as after reinstalling or switching players) is the same
 * computer as its older entry: same name, same owner. It takes over that entry's settings and the old one goes.
 */
async function replaceStaleDevice(added, user) {
  if (!user) return;
  const users = { ...store.get('pairedDevices') };
  const stale = (await apollo.listClients()).filter((c) => c.uuid !== added.uuid && c.name === added.name
    && !c.connected && (users[c.uuid] || {}).user === user);
  if (!stale.length) return;
  const old = stale[0];
  const settings = Object.fromEntries(['perm', 'display_mode', 'do', 'undo', 'require_approval', 'always_use_virtual_display',
    'enable_legacy_ordering', 'only_app'].filter((k) => old[k] !== undefined).map((k) => [k, old[k]]));
  await apollo.updateClient(added, settings);
  Object.assign(added, settings);
  for (const c of stale) {
    await apollo.unpair(c.uuid).catch(() => {});
    delete users[c.uuid];
  }
  store.set('pairedDevices', users);
}

/** Catch devices paired some other way (one-time code, the web page): new uuids get the defaults. */
async function setUpUnknownDevices(clients) {
  const known = store.get('knownDevices');
  if (!known) {
    markKnown(clients.map((c) => c.uuid)); // first look: everything already paired keeps its settings
    return;
  }
  for (const c of clients) {
    // Checked again each time: a browser being added (lib/webplay.js) gets its own settings, not these
    if (webplay.pairing() || (store.get('knownDevices') || []).includes(c.uuid)) continue;
    await setUpNewDevice(c).catch(() => {});
  }
}

// ---- Host: pausing, and do not disturb ---------------------------------------------------------
// "Hosting off" keeps the host engine running (stopping it needs a Windows admin prompt each time) but closed:
// every device has to ask, every ask is declined, anyone watching is disconnected, no pairing, and friends see
// the PC as not hosting. That way devices can still be managed while hosting is off. Do not disturb silences notifications.
const isHostingOff = () => Boolean(store.get('hostingOff'));
const isDnd = () => { const u = store.get('dndUntil'); return u === -1 || u > Date.now(); };
const clockTime = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const untilText = (u) => (u === -1 ? '' : ` until ${clockTime(u)}`);

/** 8 AM tomorrow (or today, before 8 AM). */
function nextMorning() {
  const d = new Date();
  if (d.getHours() >= 8) d.setDate(d.getDate() + 1);
  d.setHours(8, 0, 0, 0);
  return d.getTime();
}

// Do Not Disturb keeps anyone new out, except people let in by an invite link or an Arcade party (the host made that
// invitation on purpose). Whoever is already streaming when it turns on stays, and someone who drops out (not kicked)
// can come back within STAY_GRACE.
const STAY_GRACE = 30000;
const stayDevices = new Map(); // device uuid -> when it was last seen connected
const isGuestRequest = (address) => {
  const src = tunnels.friendForSource(address);
  return Boolean(src && ((src.invite && inviteLive(src.invite)) || (src.party && arcade.live(src.party))));
};
const mayStay = (uuid) => stayDevices.has(uuid) && Date.now() - stayDevices.get(uuid) < STAY_GRACE;

/** While hosting is off: every device asks first (remembering which didn't have to), and only those allowed to stay stay. */
async function enforcePause(clients) {
  const skipped = { ...store.get('pauseSkipped') };
  for (const c of clients) if (c.connected && stayDevices.has(c.uuid)) stayDevices.set(c.uuid, Date.now());
  for (const uuid of stayDevices.keys()) if (!mayStay(uuid)) stayDevices.delete(uuid);
  for (const c of clients) {
    if (c.require_approval) continue;
    if (!lentOut(c.uuid)) { // a share's or party's "don't ask" is temporary: nothing to bring back afterwards
      skipped[c.uuid] = true;
      store.set('pauseSkipped', skipped);
    }
    await apollo.updateClient(c, { require_approval: true }).catch(() => {});
  }
  for (const c of clients) if (c.connected && !stayDevices.has(c.uuid) && !isOwnDevice(c.uuid)) await apollo.disconnectClient(c.uuid).catch(() => {});
}

function hostingChanged() {
  refreshTray();
  notifyRenderer('host:changed');
  presenceOnce();
}

/** Turn hosting off: the host stays up, closed to everyone. */
async function stopHosting() {
  store.set('hostingOff', true);
  const clients = await apollo.listClients().catch(() => []);
  for (const c of clients) if (c.connected) stayDevices.set(c.uuid, Date.now()); // already in: they stay
  await enforcePause(clients);
  hostingChanged();
}

async function resumeHosting() {
  const skipped = store.get('pauseSkipped');
  store.set('hostingOff', false);
  store.set('pauseSkipped', {});
  stayDevices.clear();
  const clients = await apollo.listClients().catch(() => []);
  for (const c of clients) {
    if (skipped[c.uuid] && c.require_approval) await apollo.updateClient(c, { require_approval: false }).catch(() => {});
  }
  hostingChanged();
}

function setDnd(until) {
  store.set('dndUntil', until);
  syncHostingToDnd();
  refreshTray();
  presenceOnce(); // friends see the ring change
  notifyRenderer('app:dnd', dndState());
}

function dndState() {
  return { on: isDnd(), until: store.get('dndUntil') };
}

/** Do not disturb is the only way to close this PC to streams: the host closes with it and opens again when it ends. */
function syncHostingToDnd() {
  const on = isDnd();
  if (on === isHostingOff()) return;
  (on ? stopHosting() : resumeHosting()).catch(() => {});
}

/** Every 15 seconds: end a do not disturb whose time is up. */
function checkSchedules() {
  const d = store.get('dndUntil');
  if (d > 0 && d <= Date.now()) setDnd(0);
}

ipcMain.handle('host:setNewDevicePerm', (_e, preset) => {
  if (!NEW_DEVICE_PERMS[preset]) throw new Error('Unknown permission set.');
  store.set('newDevicePerm', preset);
});
ipcMain.handle('beta:list', () => beta.list());
ipcMain.handle('beta:set', (_e, id, on) => { beta.set(String(id), on); return beta.list(); });
// Voice settings (Settings › Voice): microphone, speaker, noise suppression, the mute key and the stream button
ipcMain.handle('call:getSettings', () => ({
  mic: store.get('callMic'), speaker: store.get('callSpeaker'), noise: store.get('callNoise') !== false,
  muteKey: store.get('callMuteKey') !== false, streamButton: store.get('streamButtonOn') === true,
}));
ipcMain.handle('call:setSettings', (_e, c) => {
  if ('mic' in c) store.set('callMic', String(c.mic || ''));
  if ('speaker' in c) store.set('callSpeaker', String(c.speaker || ''));
  if ('noise' in c) store.set('callNoise', Boolean(c.noise));
  if ('muteKey' in c) store.set('callMuteKey', Boolean(c.muteKey));
  if ('streamButton' in c) store.set('streamButtonOn', Boolean(c.streamButton));
  calls.settingsChanged();
});
// "What's new": shown once in the main window after updating (whatsnew/whatsnew.json, also used by the Android app)
function whatsNew() {
  const current = app.getVersion();
  let seen = store.get('whatsNewSeen');
  if (!seen) {
    // First run of a version with this note: only an update (not a fresh install) shows it. An update is a
    // restart by the updater, or someone who has used Moonshine before (signed in, or streamed somewhere)
    const used = Boolean(store.get('serviceToken')) || (store.get('recentHosts') || []).length > 0;
    if (!used && !process.argv.some((a) => a === '--updated=done')) { store.set('whatsNewSeen', current); return null; }
    seen = '0.0.0';
  }
  if (updater.compareVersions(current, seen) <= 0) return null;
  let versions = [];
  try {
    versions = JSON.parse(fs.readFileSync(path.join(__dirname, 'whatsnew', 'whatsnew.json'), 'utf8')).versions || [];
  } catch { /* no notes: nothing to show */ }
  const shown = versions.filter((v) => updater.compareVersions(v.version, seen) > 0 && updater.compareVersions(v.version, current) <= 0).slice(0, 12); // everything since the last version seen (not just the latest few)
  if (!shown.length) { store.set('whatsNewSeen', current); return null; }
  return { version: current, versions: shown };
}
ipcMain.handle('app:whatsNew', () => whatsNew());
ipcMain.handle('app:whatsNewSeen', () => store.set('whatsNewSeen', app.getVersion()));

ipcMain.handle('notify:get', () => ({ notice: store.get('joinNotice') !== false, soundOn: store.get('joinSoundOn') !== false, sound: store.get('joinSound') }));
ipcMain.handle('notify:set', (_e, c) => {
  if ('notice' in c) store.set('joinNotice', Boolean(c.notice));
  if ('soundOn' in c) store.set('joinSoundOn', Boolean(c.soundOn));
  if ('sound' in c && /^[a-z]{3,12}$/.test(String(c.sound))) store.set('joinSound', String(c.sound));
});
ipcMain.handle('app:dnd', () => dndState());
ipcMain.handle('app:setDnd', (_e, on) => setDnd(on ? -1 : 0));

// ---- Host: who is watching right now ---------------------------------------------------------

const JOIN_NOTICE_MS = 5 * 1000; // how long a "joined your stream" notice stays up
const REJOIN_QUIET_MS = 60 * 1000; // a device reconnecting within this long isn't news
const letIn = new Map(); // device uuid -> when this PC's user allowed or invited its stream
let watching = null; // device uuids streaming from this PC (null until the first look)
const leftAt = new Map(); // device uuid -> when it stopped streaming
const kickedAt = new Map(); // device uuid -> when this PC's user removed it (no "left" notice for what you did yourself)
/** This PC's user removed a device: no "left" notice here, and a friend's device is told, as a quick message from you. */
function markKicked(uuid) {
  kickedAt.set(uuid, Date.now());
  stayDevices.delete(uuid); // kicked: no coming back during Do Not Disturb
  const user = deviceUser(uuid);
  if (user && !isOwnDevice(uuid)) service.sendMessage(user, 'You were removed from my stream.').catch(() => {});
}
const guestNames = new Map(); // device uuid -> its name, for the notice when it leaves

/** The chosen "someone joined" sound ('none' when sounds are off or do not disturb is on). */
const noticeSound = () => (isDnd() || store.get('joinSoundOn') === false ? 'none' : store.get('joinSound'));

/** Someone stopped streaming from this PC: the same notice and chime as a join, the other way round. */
async function noticeLeave(uuid) {
  if (store.get('joinNotice') === false) return;
  const who = ((store.get('pairedDevices')[uuid] || {}).user || '').replace(/@.*$/, '');
  const name = guestNames.get(uuid);
  const device = (who && renamedGuestPc(who, name)) || name || ''; // nicknames everywhere: the friend's, and the name you gave their PC
  await prompts.ask({
    key: `left:${uuid}:${Date.now()}`,
    title: `${who ? friendLabel(who) : device || 'A device'} left your stream`,
    details: [who ? device : ''],
    accept: 'Dismiss',
    sound: noticeSound(),
    reverseSound: true,
    timeoutMs: JOIN_NOTICE_MS,
  });
}

/** The name you gave a friend's PC, if this device is one of their PCs (matched by its name; a friend with one PC needs no match). */
function renamedGuestPc(user, deviceName) {
  const friend = ((friendsCache.data && friendsCache.data.friends) || []).find((f) => f.username === user);
  const pcs = (friend && friend.pcs) || [];
  const pc = pcs.find((p) => p.name && deviceName && p.name.toLowerCase() === deviceName.toLowerCase()) || (pcs.length === 1 ? pcs[0] : null);
  return (pc && store.get('pcNames')[pc.hostUuid]) || '';
}

/** Someone joined a stream on this PC without being asked about: say so, with a Kick button. */
async function noticeJoin(guest) {
  if (store.get('joinNotice') === false) return;
  const key = `joined:${guest.uuid}:${Date.now()}`;
  const who = (store.get('pairedDevices')[guest.uuid] || {}).user;
  const device = (who && renamedGuestPc(who.replace(/@.*$/, ''), guest.name)) || guest.name;
  const inv = inviteForDevice(guest.uuid);
  const choice = await prompts.ask({
    key,
    title: inv ? `${guest.name || 'A guest'} joined with your invite link` : (who ? `${friendLabel(who.replace(/@.*$/, ''))} joined on ${device || 'a device'}` : `${guest.name || 'A device'} joined your stream`),
    details: inv ? ['They’re your guest until they leave. Kick ends the invite.', ''] : ['It was let in without asking, as set for this device.'],
    accept: 'Dismiss',
    decline: 'Kick',
    danger: true,
    sound: noticeSound(), // heard over a game
    timeoutMs: JOIN_NOTICE_MS, // counted from when it shows, with a bar running down
  });
  if (!choice.declined) return;
  if (inv) {
    await endInvite(inv.id, 'kicked');
    notifyRenderer('app:toast', `Kicked ${guest.name || 'your guest'}. The invite link is finished.`);
    return;
  }
  markKicked(guest.uuid);
  await apollo.disconnectClient(guest.uuid).catch(() => {});
  // Ask before it streams again, so a kick doesn't just let it straight back in
  const client = (await apollo.listClients().catch(() => [])).find((c) => c.uuid === guest.uuid);
  if (client) await apollo.updateClient(client, { require_approval: true }).catch(() => {});
  notifyRenderer('app:toast', `Kicked ${guest.name || 'that device'}. It has to ask before streaming again.`);
  notifyRenderer('host:changed');
}

let hostingSeen = null; // whether the host service was running at the last look
let hostGame = ''; // the app running on this PC's host for a stream ('' when none)
let streamApp = ''; // the app this PC is streaming from another PC ('' when not streaming)
let streamHost = ''; // and the name of the PC it comes from
let streamUuid = ''; // and its id (a file it offers us is for the stream from it)

// ---- Discord status: what this PC is hosting or streaming, with a Join button -------------------
// The status shows under the Discord application the Moonshine sign-in uses (its id is public).
const DISCORD_APP_ID = '1573416935054385273';
let hostApp = ''; // the app running on this PC's host while someone streams ('' when none)
let hostGuests = 0; // how many are watching it
let hostUuidSeen = ''; // this PC's host id
let discordSince = 0; // when the current activity began

/** What Discord should show right now (null = nothing). A game's name is only shown when sharing it is on. */
function discordActivity() {
  return discordActivityFor({
    on: Boolean(store.get('discordStatus')),
    share: store.get('shareGame'),
    hostApp, hostGame, hostGuests, streamApp, streamHost,
    since: discordSince,
    user: service.signedIn() ? service.username() : '',
    hostUuid: hostUuidSeen,
    serviceUrl: service.SERVICE_URL,
  });
}

function updateDiscord() {
  const on = Boolean(hostApp || streamApp);
  if (on && !discordSince) discordSince = Math.floor(Date.now() / 1000);
  if (!on) discordSince = 0;
  discord.setActivity(discordActivity());
}

/**
 * Someone pressed Join on a friend's Discord status (the link opens moonshine://play?h=&u=&a=). No question:
 * pressing Join was the question. This only joins a friend's PC that is online and hosting right now, and the
 * host's own "ask first" setting still decides whether it lets this PC in.
 */
const joinAsked = new Map(); // "host|app" -> when it was last handled
async function offerJoin(hostUuid, username, appName) {
  if (!/^[\w-]{8,64}$/.test(hostUuid) || !/^[\w.-]{1,40}$/.test(username || '')) return;
  if (username.toLowerCase() === String(service.username()).toLowerCase()) return;
  // The link can arrive twice (the page opens it by itself, and Discord can send it too): join once
  const handled = `${hostUuid}|${appName || ''}`;
  if (Date.now() - (joinAsked.get(handled) || 0) < 20000) return;
  joinAsked.set(handled, Date.now());
  if (!service.signedIn()) { showWindow(); notifyRenderer('app:toast', 'Sign in to Moonshine first, then press Join again.'); return; }
  if (isDnd()) { notifyRenderer('app:toast', 'Do not disturb is on, so Join was ignored.'); return; }
  const who = friendLabel(username);
  notifyRenderer('app:toast', `Joining ${who}’s stream…`);
  joinFriendGame(username, hostUuid, `${who}’s PC`, appName || 'Desktop').catch((err) => notifyRenderer('app:toast', err.message));
}

let seenGame = { at: 0, name: '' };
/** The game in front on this PC (Steam's running game, or a fullscreen game), checked at most every 10 seconds. */
async function gameInFront() {
  if (Date.now() - seenGame.at < 10000) return seenGame.name;
  seenGame = { at: Date.now(), name: await gameDetect.detect().catch(() => '') };
  return seenGame.name;
}

/** What friends see this PC playing (if its user shares that). */
function currentGame() {
  return store.get('shareGame') ? (streamApp || hostGame) : '';
}

/** Every 2 seconds: notice devices joining, and tell friends straight away when the count changes. */
async function watchGuests() {
  try {
    const running = (await apollo.serviceState().catch(() => '')) === 'running';
    if (hostingSeen !== null && running !== hostingSeen) {
      // Friends see "hosting" change in seconds (again a bit later: the host takes a moment to answer)
      presenceOnce();
      setTimeout(presenceOnce, 8000);
    }
    hostingSeen = running;
    if (running) {
      const clients = await apollo.listClients();
      await setUpUnknownDevices(clients);
      await unpairRemoved(clients);
      if ((store.get('accountGone') || []).length) await unpairGone();
      // The host can run commands saved for a device when it connects. Moonshine doesn't use that: saving a device turns it off
      for (const c of clients) if (c.allow_client_commands) await apollo.updateClient(c, {}).catch(() => {});
      // Left over from a Moonshine that closed or crashed while a window was shared or a party was open
      if (!invShare) await restoreInvitedDevices();
      await arcade.cleanUp();
      if (isHostingOff()) await enforcePause(clients);
      await fullAccessForOwnDevices(clients);
      const apps = await apollo.getApps().catch(() => null);
      const current = apps && (apps.apps || []).find((a) => a.uuid && a.uuid === apps.current_app);
      // While someone streams, the real game beats the app's name ("Desktop"); only looked at when it's shared
      const shared = windowShareInfo(); // sharing one window: friends see its name
      const game = shared ? shared.title : current ? ((store.get('shareGame') && await gameInFront()) || current.name) : '';
      if (game !== hostGame) {
        hostGame = game;
        presenceOnce(); // friends see what's playing in seconds
      }
      const guests = await apollo.guests();
      await endSessionPerms(clients, new Set(guests.map((g) => g.uuid)));
      hostApp = current ? current.name : '';
      hostGuests = guests.filter((g) => !isOwnDevice(g.uuid)).length; // your own devices don't count
      if (streamProcess) await refuseChain(guests);
      updateDiscord();
      const now = new Set(guests.map((g) => g.uuid));
      for (const g of guests) guestNames.set(g.uuid, g.name);
      if (watching) {
        for (const g of guests) {
          if (watching.has(g.uuid)) continue;
          const allowed = letIn.get(g.uuid);
          const rejoined = leftAt.get(g.uuid);
          const quiet = (allowed && Date.now() - allowed < REJOIN_QUIET_MS) || (rejoined && Date.now() - rejoined < REJOIN_QUIET_MS);
          if (!quiet && !isHostingOff() && !isOwnDevice(g.uuid)) noticeJoin(g).catch(() => {}); // no popup or chime for yourself
        }
        for (const uuid of watching) {
          if (now.has(uuid)) continue;
          leftAt.set(uuid, Date.now());
          if (!isHostingOff() && !isOwnDevice(uuid) && !(kickedAt.get(uuid) > Date.now() - 30000)) noticeLeave(uuid).catch(() => {});
        }
        const changed = now.size !== watching.size || [...now].some((u) => !watching.has(u));
        if (changed) presenceOnce(); // friends see "Hosting · 2 connected" go back to "Free" in seconds
      }
      watching = now;
      inviteTick(now).catch(() => {});
      inviteShareTick(clients, guests).catch(() => {});
    } else {
      inviteTick(new Set()).catch(() => {});
      watching = null;
      if (hostApp) { hostApp = ''; hostGuests = 0; updateDiscord(); }
      if (hostGame) { hostGame = ''; presenceOnce(); }
    }
  } catch {
    watching = null; // the host is restarting
  }
  setTimeout(watchGuests, 2000);
}

function raisePrompt(key, show) {
  prompted.add(key);
  openPrompts.add(key);
  show()
    .catch((err) => console.error('Request prompt failed:', err.message))
    .finally(() => openPrompts.delete(key));
}

async function pollHostRequests() {
  let delay = 1000;
  try {
    const { streams = [], pairing = [], offers = [], invites = [], files: incoming = [] } = await apollo.pendingRequests();
    const live = new Set();
    for (const f of incoming) {
      const key = `file:${f.id}`;
      if (f.state === 'done') { takeFile(f); continue; }
      if (f.state === 'receiving') {
        const t = transfers.get(`in:${f.id}`);
        if (t && t.state === 'receiving' && t.sent !== f.received) setTransfer({ id: t.id, sent: f.received, size: f.size });
        continue;
      }
      if (f.state !== 'waiting') continue;
      if (!isOwnDevice(f.uuid) && (isHostingOff() || isDnd())) { // your own devices always get through, even paused or on do not disturb
        if (!prompted.has(key)) {
          prompted.add(key);
          apollo.decideFile(f.id, false).catch(() => {});
          if (isDnd()) notifyRenderer('app:toast', `${f.from} tried to send you ${f.name}. Do not disturb declined it.`);
        }
        continue;
      }
      live.add(key);
      if (!prompted.has(key)) raisePrompt(key, () => promptForFile(f));
    }
    for (const id of taking) {
      if (!incoming.some((f) => f.id === id)) taking.delete(id); // the host has let it go
    }
    // A file that was arriving and is gone from the host: its sender cancelled it (or stopped answering)
    for (const [tid, t] of transfers) {
      if (t.dir === 'in' && t.state === 'receiving' && Date.now() - (t.at || 0) > 4000 && !incoming.some((f) => `in:${f.id}` === tid)) {
        setTransfer({ id: tid, state: 'cancelled', error: `${t.pc} cancelled the transfer.` });
        notifyRenderer('app:toast', `${t.pc} cancelled sending ${t.name}.`);
      }
    }
    if (!managedChecked) {
      managedChecked = true;
      apollo.ensureManaged().catch(() => { managedChecked = false; });
    }

    for (const request of streams) {
      const key = `stream:${request.id}`;
      if (isHostingOff() && !isGuestRequest(request.address) && !mayStay(request.uuid) && !isOwnDevice(request.uuid) && !isOwnAddress(request.address)) {
        if (!prompted.has(key)) {
          prompted.add(key);
          apollo.decideStream(request.id, false).catch(() => {});
        }
        continue;
      }
      live.add(key);
      if (!prompted.has(key)) raisePrompt(key, () => promptForStream(request));
    }
    for (const offer of offers) {
      const key = `offer:${offer.id}`;
      if (isHostingOff() && !isGuestRequest(offer.address) && !isOwnAddress(offer.address)) {
        if (!prompted.has(key)) {
          prompted.add(key);
          apollo.decidePair(offer.id, false).catch(() => {});
        }
        continue;
      }
      live.add(key);
      if (!prompted.has(key)) {
        invitePairing.set(offer.address, Infinity);
        raisePrompt(key, () => promptForOffer(offer));
      }
    }
    for (const inv of invites) {
      const key = `invite:${inv.id}`;
      if (tunnels.isTunnelSource(inv.address)) {
        if (!prompted.has(key)) {
          prompted.add(key);
          apollo.decideInvite(inv.id, false).catch(() => {});
        }
        continue;
      }
      if (isDnd()) {
        // Do not disturb: the friend sees "not now", and this PC's user hears about it in the window
        if (!prompted.has(key)) {
          prompted.add(key);
          apollo.decideInvite(inv.id, false).catch(() => {});
          notifyRenderer('app:toast', `${inv.name} invited you to play ${inv.app}. Do not disturb answered “not now”.`);
        }
        continue;
      }
      live.add(key);
      if (!prompted.has(key)) raisePrompt(key, () => promptForInvite(inv));
    }
    for (const request of pairing) {
      const key = `pin:${request.id}`;
      const invited = invitePairing.get(request.address);
      if (invited !== undefined && Date.now() - invited < INVITE_QUIET_MS) {
        prompted.add(key); // Moonshine's own pairing flow is handling (or just handled) this one
        continue;
      }
      if (request.age > PAIRING_MAX_AGE_S) continue;
      if (isHostingOff()) { prompted.add(key); continue; } // closed: nobody gets a PIN box to pair with
      live.add(key);
      if (!prompted.has(key)) raisePrompt(key, () => promptForPin(request));
    }
    // Withdraw prompts whose request went away (timed out, or the device gave up).
    for (const key of openPrompts) {
      if (!live.has(key)) prompts.cancel(key);
    }
  } catch {
    delay = 5000; // host stopped, restarting, or not signed in yet
  }
  setTimeout(pollHostRequests, delay);
}

// ---- IPC: Host ---------------------------------------------------------------

ipcMain.handle('host:status', async () => {
  const [state, ts] = await Promise.all([apollo.serviceState(), tailscale.status()]);
  let audio = null;
  let loginNeeded = false;
  if (state === 'running') {
    try {
      const cfg = await apollo.getConfig();
      audio = {
        mode: cfg.audio_capture_mode || 'system',
        app: cfg.audio_capture_app || '',
      };
    } catch (err) {
      loginNeeded = /already has a login|rejected/.test(err.message);
    }
  }
  return {
    service: state,
    tailscale: ts ? { ip: ts.self.ip, name: ts.self.name, dnsName: ts.self.dnsName } : null,
    tailscaleInstalled: tailscale.installed(),
    audio,
    loginNeeded,
    startAtLogin: store.get('startAtLogin'),
    off: isHostingOff(),
    newDevicePerm: NEW_DEVICE_PERMS[store.get('newDevicePerm')] ? store.get('newDevicePerm') : 'controller',
  };
});

/** Start the host program if it's stopped, without opening it to anyone (hosting off keeps it closed). Tries again while it isn't up yet. */
function wakeHost(tries) {
  apollo.serviceState().then(async (state) => {
    if (state === 'running' || state === 'not-installed' || tries <= 0) return;
    if (state === 'stopped') await apollo.setServiceQuiet(true).catch(() => {});
    setTimeout(() => wakeHost(tries - 1), 4000);
  }).catch(() => {});
}
ipcMain.handle('host:wake', () => wakeHost(3));

ipcMain.handle('host:login', (_e, user, password) => apollo.setCredentials(user, password));

ipcMain.handle('host:setAudio', (_e, mode, appName) =>
  apollo.updateConfig({ audio_capture_mode: mode, audio_capture_app: appName }));

/** Which graphics makers this PC has ('nv', 'amd', 'qsv'), to show the matching encoder settings first. */
let gpuVendorsCache = null;
ipcMain.handle('host:gpuVendors', () => new Promise((resolve) => {
  if (gpuVendorsCache) return resolve(gpuVendorsCache);
  execFile('powershell.exe', ['-NoProfile', '-Command', '(Get-CimInstance Win32_VideoController).Name -join \"`n\"'], { windowsHide: true, timeout: 10000 }, (err, stdout) => {
    const names = String(stdout || '').toLowerCase();
    const found = [];
    if (/nvidia|geforce|quadro/.test(names)) found.push('nv');
    if (/amd|radeon/.test(names)) found.push('amd');
    if (/intel/.test(names)) found.push('qsv');
    gpuVendorsCache = err ? [] : found;
    resolve(gpuVendorsCache);
  });
}));

ipcMain.handle('host:processes', () => new Promise((resolve) => {
  execFile('tasklist.exe', ['/fo', 'csv', '/nh'], { windowsHide: true }, (err, stdout) => {
    const names = new Set((stdout || '').split(/\r?\n/)
      .map((line) => line.split('","')[0].replace(/^"/, ''))
      .filter((n) => n.toLowerCase().endsWith('.exe')));
    resolve([...names].sort((a, b) => a.localeCompare(b)));
  });
}));

// ---- IPC: Devices ------------------------------------------------------------

const CLIENT_SETTINGS = ['name', 'perm', 'display_mode', 'require_approval', 'always_use_virtual_display',
  'enable_legacy_ordering', 'only_app'];

ipcMain.handle('host:clients', async () => {
  const users = store.get('pairedDevices');
  const list = await apollo.getApps().catch(() => null);
  const desktop = list && (list.apps || []).find((a) => a.name === apollo.DESKTOP_APP);
  return (await apollo.listClients()).map((c) => ({
    uuid: c.uuid,
    connected: Boolean(c.connected),
    user: users[c.uuid] ? users[c.uuid].user : '',
    own: isOwnDevice(c.uuid),
    fileBypass: fileBypass(users[c.uuid] && users[c.uuid].user),
    launchApps: launchApps(users[c.uuid] && users[c.uuid].user),
    ...Object.fromEntries(CLIENT_SETTINGS.map((k) => [k, c[k]])),
    only_app: desktop && c.only_app === desktop.uuid ? '' : c.only_app, // the "Desktop only" limit is shown as "Allow launching apps" instead
  }));
});

const SESSION_PERM_GRACE = 30000; // someone who drops and rejoins within this keeps what they were given
const permGoneAt = new Map(); // device uuid -> when it was last seen disconnected

/** Put back the saved permissions of devices that were changed for one stream and have since disconnected (after a short grace). */
async function endSessionPerms(clients, connected) {
  const kept = store.get('sessionPerm') || {};
  const left = { ...kept };
  for (const [uuid, perm] of Object.entries(kept)) {
    const c = clients.find((x) => x.uuid === uuid);
    if (c && connected.has(uuid)) { permGoneAt.delete(uuid); continue; }
    if (c) {
      if (!permGoneAt.has(uuid)) permGoneAt.set(uuid, Date.now());
      if (Date.now() - permGoneAt.get(uuid) < SESSION_PERM_GRACE) continue;
    }
    permGoneAt.delete(uuid);
    delete left[uuid];
    if (c) await apollo.updateClient(c, { perm }).catch(() => { left[uuid] = perm; });
  }
  if (Object.keys(left).length !== Object.keys(kept).length) store.set('sessionPerm', left);
}

// `session`: the change is for this stream only (the guest cards on the Friends tab); the person's saved permissions
// (the Devices list) come back when they disconnect. A change from the Devices list also becomes what they go back to.
ipcMain.handle('host:updateClient', async (_e, uuid, changes, session = false) => {
  const client = (await apollo.listClients()).find((c) => c.uuid === uuid);
  if (!client) throw new Error('That device is no longer paired.');
  const allowed = Object.fromEntries(Object.entries(changes).filter(([k]) => CLIENT_SETTINGS.includes(k)));
  const kept = store.get('sessionPerm') || {};
  if (allowed.perm !== undefined && (session || uuid in kept)) {
    store.set('sessionPerm', { ...kept, [uuid]: session && uuid in kept ? kept[uuid] : (session ? client.perm : allowed.perm) });
  }
  if (typeof changes.fileBypass === 'boolean') { // kept here, per account (not in the host)
    const user = String(deviceUser(uuid)).toLowerCase();
    if (user) store.set('fileBypass', { ...store.get('fileBypass'), [user]: changes.fileBypass });
  }
  if (typeof changes.launchApps === 'boolean') {
    const user = String(deviceUser(uuid)).toLowerCase();
    if (user) store.set('launchApps', { ...store.get('launchApps'), [user]: changes.launchApps });
    await limitFriendDevices().catch(() => {});
  }
  if (typeof changes.user === 'string') { // whose device this is (a phone or TV paired by hand has no owner yet)
    const users = { ...store.get('pairedDevices') };
    if (changes.user) users[uuid] = { ...users[uuid], user: changes.user.slice(0, 40) };
    else delete users[uuid];
    store.set('pairedDevices', users);
    if (isOwnDevice(uuid) && allowed.perm === undefined) allowed.perm = OWN_DEVICE_PERMS;
  }
  if (Object.keys(allowed).length) await apollo.updateClient(client, allowed);

  // Renaming a friend's device here also renames their PC in Connect, when it's clearly the same
  // PC: it has the device's old name, or it's the only PC of the Tailscale user the device belongs to.
  if (allowed.name && allowed.name !== client.name) {
    const old = String(client.name || '').toLowerCase();
    const user = (store.get('pairedDevices')[uuid] || {}).user;
    const ofUser = user ? lastHosts.filter((h) => h.tailnetUser === user) : [];
    const same = lastHosts.filter((h) => [h.name, h.ownName].some((n) => n && n.toLowerCase() === old));
    for (const h of same.length ? same : ofUser.length === 1 ? ofUser : []) renamePc(h.uuid, allowed.name);
  }
});

// Who is streaming: a device paired by a friend shows under their account name (or the nickname you gave
// them) and not under the name of their PC.
ipcMain.handle('host:guests', async () => {
  const users = store.get('pairedDevices');
  return (await apollo.guests().catch(() => [])).map((g) => {
    const user = ((users[g.uuid] || {}).user || '').replace(/@.*$/, '');
    if (!user) return g;
    // Their Discord profile picture (the version tells the card when it changed). The service serves it for friends,
    // your own account and party members; for anyone else it says no, and the card keeps its letter.
    const friend = ((friendsCache.data && friendsCache.data.friends) || []).find((x) => x.username === user);
    return { ...g, name: friendLabel(user), device: g.name, user, avatar: (friend && friend.avatar) || '1' };
  });
});

/** The upload limit shared by everyone watching, in Mbps (0 = none). Saved, and applied at once. */
ipcMain.handle('host:getBandwidth', async () => {
  const cfg = await apollo.getConfig().catch(() => ({}));
  return (Number(cfg.moonshine_total_bitrate) || 0) / 1000;
});
ipcMain.handle('host:setBandwidth', async (_e, mbps) => {
  const kbps = Math.max(0, Math.min(10000000, Math.round((Number(mbps) || 0) * 1000)));
  await apollo.saveConfig({ moonshine_total_bitrate: kbps }); // no restart: streams keep going
  await apollo.setBandwidth(kbps);
  return kbps / 1000;
});
/** The lowest frame rate a stream may drop to (0 = automatic). Read when the next stream starts, so no restart. */
ipcMain.handle('host:getMinFps', async () => Number((await apollo.getConfig().catch(() => ({}))).minimum_fps_target) || 0);
ipcMain.handle('host:setMinFps', async (_e, fps) => {
  await apollo.saveConfig({ minimum_fps_target: Math.max(0, Math.min(1000, Math.round(Number(fps) || 0))) });
});
ipcMain.handle('host:setPadOrder', (_e, pads) => apollo.setPadOrder(pads));
ipcMain.handle('host:disconnectClient', (_e, uuid) => { markKicked(uuid); return apollo.disconnectClient(uuid); });

async function unpairDevice(uuid) {
  markKicked(uuid);
  await apollo.unpair(uuid);
  const users = { ...store.get('pairedDevices') };
  delete users[uuid];
  store.set('pairedDevices', users);
}
ipcMain.handle('host:unpair', (_e, uuid) => unpairDevice(uuid));

/**
 * One of your devices was signed out of your account (it may be lost or stolen): this PC stops letting it in. Noted
 * first and done once the host answers (watchGuests), since the news can come while the host is still starting.
 */
async function unpairRemoved(clients) {
  const names = store.get('removedDevices');
  if (!names.length || !service.signedIn()) return;
  const gone = clients.filter((c) => names.includes(c.name) && isOwnDevice(c.uuid));
  for (const c of gone) await unpairDevice(c.uuid);
  store.set('removedDevices', store.get('removedDevices').filter((n) => !names.includes(n)));
  if (gone.length) notifyRenderer('host:changed');
}

// ---- IPC: host settings, applications, logs --------------------------------

/** Run an Apollo call, turning "not running" / "needs login" into states the UI can show. */
async function apolloCall(fn) {
  const state = await apollo.serviceState();
  if (state !== 'running') return { ok: false, reason: state === 'not-installed' ? 'not-installed' : 'stopped' };
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    if (/already has a login|rejected the login/.test(err.message)) return { ok: false, reason: 'login' };
    throw err;
  }
}

ipcMain.handle('apollo:getConfig', () => apolloCall(() => apollo.getConfig()));
ipcMain.handle('apollo:saveConfig', (_e, changes) => apolloCall(() => apollo.updateConfig(changes)));
ipcMain.handle('apollo:getApps', () => apolloCall(() => apollo.getApps()));
ipcMain.handle('apollo:saveApp', (_e, entry) => apolloCall(() => apollo.saveApp(entry)));
ipcMain.handle('apollo:deleteApp', async (_e, uuid) => {
  const apps = await apollo.getApps().catch(() => ({ apps: [] }));
  if ((apps.apps || []).some((a) => a.uuid === uuid && a.name === apollo.DESKTOP_APP)) return { ok: false, reason: 'desktop' };
  return apolloCall(() => apollo.deleteApp(uuid));
});
ipcMain.handle('apollo:reorderApps', (_e, order) => apolloCall(() => apollo.reorderApps(order)));
// The pictures of this PC's applications, as data addresses (they are small .png files on this PC)
ipcMain.handle('apollo:appImages', (_e, names) => {
  const assets = [path.join(path.dirname(app.getPath('exe')), 'host', 'assets'), path.join(__dirname, '..', 'build', 'apollo', 'assets')];
  const out = {};
  for (const name of Array.isArray(names) ? names.slice(0, 200) : []) {
    const wanted = String(name || '');
    if (!/\.png$/i.test(wanted)) continue;
    const file = [...assets.map((dir) => path.join(dir, wanted)), wanted].find((p) => { try { return fs.statSync(p).size < 3e6; } catch { return false; } });
    if (file) out[wanted] = 'data:image/png;base64,' + fs.readFileSync(file).toString('base64');
  }
  return out;
});
ipcMain.handle('apollo:launchApp', (_e, uuid) => apolloCall(() => apollo.launchApp(uuid)));
ipcMain.handle('apollo:closeApp', () => apolloCall(() => apollo.closeApp()));
ipcMain.handle('apollo:getLogs', () => apolloCall(() => apollo.getLogs()));
ipcMain.handle('apollo:restart', () => apolloCall(() => apollo.restart()));
ipcMain.handle('apollo:resetDisplay', () => apolloCall(() => apollo.resetDisplay()));

// ---- Diagnostics: one block of text covering both host and client, for pasting into a bug report ---
// Deliberately leaves out passwords, tokens, device names, IP addresses and anyone else's identity:
// this is meant to be safe to paste somewhere Dani or a friend doesn't control, like a support channel.

const redact = (text) => text
  .replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, 'x.x.x.x') // IPv4
  .replace(/\[[0-9a-fA-F:]*:[0-9a-fA-F:]*\]/g, '[::x]') // IPv6, always bracketed in our own logging
  .replace(/[A-Za-z]:\\Users\\[^\\\s]+/g, 'C:\\Users\\<you>');

/** The last few error/warning lines from Apollo's log, with addresses and paths scrubbed. */
function recentHostProblems(fullLog) {
  const lines = fullLog.split(/\r?\n/).filter((l) => /\b(Error|Fatal|Warning):/.test(l));
  return lines.slice(-40).map(redact).join('\n') || '(none)';
}

async function buildDiagnostics() {
  const lines = [];
  const push = (label, value) => lines.push(`${label}: ${value}`);

  push('Moonshine', `${app.getVersion()} on ${os.platform()} ${os.release()} (${os.arch()})`);

  const hostState = await apollo.serviceState().catch(() => 'unknown');
  push('Hosting', isHostingOff() ? 'off' : hostState);
  if (hostState === 'running') {
    try {
      const clients = await apollo.listClients();
      const connected = clients.filter((c) => c.connected).length;
      const openAccess = clients.filter((c) => c.require_approval === false).length;
      push('Paired devices', `${clients.length} total, ${connected} connected now, ${openAccess} set to not ask`);
      push('New devices get', store.get('newDevicePerm') || 'controller');
    } catch { lines.push('Paired devices: (could not read)'); }
  }
  push('Do not disturb', isDnd() ? `on${untilText(store.get('dndUntil'))}` : 'off');
  push('Last told friends', lastHostingSent || 'nothing yet');
  push('Join notifications', `${store.get('joinNotice') !== false ? 'on' : 'off'}, sound ${store.get('joinSoundOn') !== false ? 'on' : 'off'}`);

  push('Friends service', service.signedIn() ? `signed in, live link ${hub.isConnected() ? 'up' : 'down'}` : 'not signed in');
  const invites = Object.values(hostInvites());
  push('Invite links', `${invites.filter((i) => i.status === 'open').length} unused, ${invites.filter((i) => i.status === 'claimed').length} in use`);
  const guest = guestInfo();
  push('Joined by invite', guest ? `yes (${guest.host.name})` : 'no');

  const td = tunnels.diagnostics();
  push('Direct connections', `${td.outgoing} open (${td.outgoingRelayed} relayed), ${td.outgoingConnecting} connecting, ${td.incoming} incoming`);

  const ss = streamSettings.get();
  push('Stream settings', `${ss.resolution || 'default'} resolution, ${ss.fps || 'default'} fps, codec ${ss.videoCodec}, auto-tuned quality ${ss.autoQuality ? 'on' : 'off'}, full color ${beta.isOn('fullColor') ? 'on' : 'off'}, virtual display ${ss.virtualDisplay ? 'on' : 'off'}`);

  const upd = updater.getState();
  push('Updates', `checks ${store.get('updateEvery') || 'day'}, last check: ${upd.status}`);

  let hostLog = '(hosting is off)';
  if (hostState === 'running') {
    try { hostLog = recentHostProblems(await apollo.getLogs()); } catch { hostLog = '(could not read the host log)'; }
  }

  return `${lines.join('\n')}\n\nRecent host errors/warnings:\n${hostLog}`;
}

/** The host's saved logs (the current one and the last few), oldest first, scrubbed, as much as will fit. */
function hostLogFiles() {
  const dir = path.join(path.dirname(app.getPath('exe')), 'host', 'config');
  const parts = [];
  for (const name of ['host.log.5', 'host.log.4', 'host.log.3', 'host.log.2', 'host.log.1', 'host.log']) {
    try { parts.push(`---- ${name} ----\n${fs.readFileSync(path.join(dir, name), 'utf8').split(/\r?\n/).map(redact).join('\n')}`); } catch { /* not there */ }
  }
  return parts.join('\n\n');
}

/** "Send a problem report": what the person wrote, then everything useful: diagnostics, last stream, the host's saved logs. */
ipcMain.handle('app:sendProblem', async (_e, note) => {
  if (!service.signedIn()) throw new Error('Sign in to Moonshine first, so the report can reach us.');
  let hostLog = hostLogFiles();
  if (!hostLog && (await apollo.serviceState().catch(() => '')) === 'running') {
    try { hostLog = (await apollo.getLogs()).split(/\r?\n/).map(redact).join('\n'); } catch { /* none */ }
  }
  const log = `${await buildDiagnostics()}\n\n${playerLogText() || lastSavedPlayerLog() || '(no stream yet, so no player log)'}\n\n---- Host log ----\n${hostLog || '(none)'}`;
  await service.reportProblem({ platform: 'pc', version: app.getVersion(), note: String(note || '').slice(0, 1000), log: log.slice(-REPORT_LOG_MAX) });
  return true;
});

ipcMain.handle('friends:profile', (_e, username) => service.profile(String(username)));

ipcMain.handle('apollo:browse', async (_e, kind) => {
  const filters = kind === 'image'
    ? [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg'] }]
    : [{ name: 'Programs', extensions: ['exe', 'bat', 'cmd', 'lnk', 'url'] }, { name: 'All files', extensions: ['*'] }];
  const res = await dialog.showOpenDialog(mainWindow, {
    properties: kind === 'folder' ? ['openDirectory'] : ['openFile'],
    filters: kind === 'folder' ? undefined : filters,
  });
  return res.canceled ? null : res.filePaths[0];
});

// ---- Updates (lib/updater.js) ----------------------------------------------------------

// Updating takes two steps from the window: "prepare" says what installing would interrupt and Moonshine's
// own dialog asks; then "install" downloads, checks and installs in one go (one progress bar), closing Moonshine only at the end.

/** The version on offer and what installing it now would cut off. */
async function prepareUpdate() {
  const watching = await apollo.guests().catch(() => []);
  const warnings = [];
  if (streamProcess) warnings.push('Your stream will close.');
  if (watching.length) {
    warnings.push(`${watching.length === 1 ? 'The device watching this PC' : `The ${watching.length} devices watching this PC`} will be disconnected.`);
  }
  return { version: updater.getState().version, warnings };
}

/** From the tray: open the window and start the same flow there. */
function installUpdate() {
  showWindow();
  notifyRenderer('update:ask');
}

// Besides at startup, Moonshine looks for a new version this often (Settings picks which)
const DAY_MS = 24 * 60 * 60 * 1000;
const UPDATE_EVERY_MS = { day: DAY_MS, '3days': 3 * DAY_MS, week: 7 * DAY_MS, launch: 0 };
ipcMain.handle('update:getEvery', () => (store.get('updateEvery') in UPDATE_EVERY_MS ? store.get('updateEvery') : 'day'));
ipcMain.handle('update:setEvery', (_e, value) => {
  if (value in UPDATE_EVERY_MS) store.set('updateEvery', value);
});
ipcMain.handle('update:get', () => updater.getState());
ipcMain.handle('update:check', () => updater.check());
ipcMain.handle('update:prepare', async () => {
  const { status } = updater.getState();
  if (status !== 'available' && status !== 'ready') throw new Error('There is no update to install.');
  return prepareUpdate();
});
// Repair: the newest installer run over this one puts back anything missing (host, service, drivers)
ipcMain.handle('update:repair', async () => {
  if (['downloading', 'installing'].includes(updater.getState().status)) throw new Error('Moonshine is already updating.');
  const state = await updater.check({ repair: true });
  if (state.status !== 'available') throw new Error(state.message || 'Couldn’t reach the download. Check your internet and try again.');
  return runInstall();
});
ipcMain.handle('update:install', () => runInstall());
async function runInstall() {
  try {
    await updater.download();
  } catch (err) {
    throw new Error(updater.getState().error || err.message);
  }
  if (streamProcess) { try { streamProcess.kill(); } catch { /* gone */ } }
  await updater.install(() => { quitting = true; app.quit(); });
  return true;
}

const START_TABS = ['friends', 'arcade', 'settings'];
ipcMain.handle('app:startTab', () => (START_TABS.includes(store.get('startTab')) ? store.get('startTab') : 'friends'));
ipcMain.handle('app:setStartTab', (_e, tab) => { if (START_TABS.includes(tab)) store.set('startTab', tab); });
ipcMain.handle('app:setStartAtLogin', (_e, enabled) => {
  app.setLoginItemSettings({ openAtLogin: enabled, args: ['--hidden'] });
  store.set('startAtLogin', enabled);
});

// ---- IPC: Connect ------------------------------------------------------------

function withBoxArt(uuid, apps) {
  return apps.map((a) => ({
    ...a,
    boxArt: fs.existsSync(path.join(BOX_ART_DIR, uuid, `${a.id}.png`)) ? `boxart://${uuid}/${a.id}` : '',
  }));
}

/**
 * Every host Moonshine can show: PCs Moonlight has saved, GameStream hosts on the LAN,
 * and tailnet peers. Hosts that are Moonshine themselves are marked `moonshine`.
 * This PC's own host is left out.
 */
let hostSearch = null;
/** Looks for PCs; a search already running is joined, not started twice. */
function findHosts() {
  hostSearch = hostSearch || searchHosts().finally(() => { hostSearch = null; });
  return hostSearch;
}

async function searchHosts() {
  const [saved, lan, ts, self] = await Promise.all([
    library.readSavedHosts(), library.discoverLan(), tailscale.status(), library.serverInfo('127.0.0.1'),
  ]);
  const hosts = new Map();
  const merge = (uuid, fields) => {
    if (self && uuid === self.uuid) return;
    const host = hosts.get(uuid) || {
      uuid, name: '', address: '', addressRank: 0, online: false, busy: false, saved: false, paired: false,
      moonshine: false, tailnetUser: '', apps: [],
    };
    const { address, addressRank = 0, ...rest } = fields;
    for (const [k, v] of Object.entries(rest)) {
      if (v || !host[k]) host[k] = v;
    }
    // A PC can answer on several addresses. Keep the best one whatever order the lookups finish in:
    // Tailscale first (it works from anywhere, and it's where Moonshine's pairing requests go).
    if (address && addressRank >= host.addressRank) {
      host.address = address;
      host.addressRank = addressRank;
    }
    hosts.set(uuid, host);
  };
  const RANK = { saved: 1, lan: 2, tailnet: 3 };
  const reach = async (address, port, addressRank, fields = {}) => {
    const info = await library.serverInfo(address, port);
    if (info) {
      rememberMac(info, address);
      const full = info.port === library.DEFAULT_PORT ? address : `${address}:${port}`;
      merge(info.uuid, {
        name: info.name, address: full, addressRank,
        online: true, busy: info.busy, moonshine: Boolean(await invite.probe(full)), ...fields,
      });
    }
  };

  for (const h of saved) merge(h.uuid, { name: h.name, saved: true, apps: h.apps });
  await Promise.all([
    ...saved.map(async (h) => {
      for (const a of h.addresses) {
        await reach(a.address, a.port, RANK.saved);
        if (hosts.get(h.uuid)?.online) break;
      }
    }),
    ...lan.map((a) => reach(a.address, a.port, RANK.lan)),
    ...(ts ? ts.peers.map((peer) => reach(peer.ip, library.DEFAULT_PORT, RANK.tailnet, { tailnetUser: peer.user })) : []),
  ]);

  // Pairing is only certain once Moonlight can list the host's apps.
  await Promise.all([...hosts.values()].filter((h) => h.online).map(async (h) => {
    const apps = await moonlight.listApps(h.address);
    h.paired = Boolean(apps);
    if (apps) h.apps = apps;
  }));

  const names = store.get('pcNames');
  lastHosts = [...hosts.values()]
    .map((h) => ({ ...h, ownName: h.name, name: names[h.uuid] || h.name, apps: withBoxArt(h.uuid, h.apps) }))
    .sort((a, b) => (b.online - a.online) || (b.paired - a.paired) || a.name.localeCompare(b.name));
  return lastHosts;
}

let lastHosts = []; // what the Connect tab last showed

/**
 * Merge a per-PC list the friends service keeps for you (names, volume boosts) into the one stored here.
 * The service's list wins; an entry only this PC has is sent up once; one the service dropped is dropped here.
 * Returns the new list when something changed here, else null.
 */
function mergeSynced(remote, valueKey, syncedKey, send, eligible = () => true) {
  if (!remote || typeof remote !== 'object') return null;
  const local = { ...store.get(valueKey) };
  const synced = new Set(store.get(syncedKey) || []);
  let changed = false;
  for (const [uuid, value] of Object.entries(remote)) {
    if (local[uuid] !== value) { local[uuid] = value; changed = true; }
  }
  for (const uuid of Object.keys(local)) {
    if (uuid in remote || !eligible(uuid)) continue;
    if (synced.has(uuid)) { delete local[uuid]; changed = true; } else send(uuid, local[uuid]);
  }
  store.set(syncedKey, Object.keys(remote).concat(Object.keys(local).filter((u) => !(u in remote) && !synced.has(u) && eligible(u))));
  if (!changed) return null;
  store.set(valueKey, local);
  return local;
}

/** Your own PC names are kept by the friends service, so a PC renamed on your phone is renamed here too. */
function syncPcNames(remote) {
  const local = mergeSynced(remote, 'pcNames', 'pcNamesSynced', (uuid, name) => service.setPcName(uuid, name).catch(() => {}));
  if (!local) return;
  lastHosts = lastHosts.map((h) => ({ ...h, name: local[h.uuid] || h.ownName || h.name }));
  notifyRenderer('friends:changed');
}

/** Give a PC your own name in Moonshine ('' goes back to the name it gives itself). */
function renamePc(uuid, name) {
  if (service.signedIn()) service.setPcName(uuid, name).catch(() => {});
  const names = { ...store.get('pcNames') };
  const host = lastHosts.find((h) => h.uuid === uuid);
  const oldName = host ? host.name : names[uuid];
  if (name) names[uuid] = name;
  else delete names[uuid];
  store.set('pcNames', names);
  if (host) host.name = name || host.ownName;
  // The tray's recent list remembers names too
  const shown = name || (host && host.ownName);
  if (oldName && shown) {
    store.set('recentHosts', store.get('recentHosts').map((r) => (r.name === oldName ? { ...r, name: shown } : r)));
    refreshTray();
  }
}

// ---- Volume boost: a PC's stream played up to 10x louder -------------------------------------
// The player reads the boost from a small file twice a second, and writes it there when changed with
// Ctrl+Alt+Shift+Up/Down, so the slider here and the keys there stay in step.

let streamVolumeKey = ''; // which PC the current stream's boost belongs to
const volumeFile = () => path.join(app.getPath('userData'), 'stream-volume.txt');

// The stream's immersive mode and mouse style: a small file the player reads and writes back (see
// moonlight-qt input.cpp), so the stream button and the player's own shortcuts always agree.
const controlFile = () => path.join(app.getPath('userData'), 'stream-control.txt');
// fullscreen / stats / adaptive stay null until the player has said how they stand (it must not be told a guess)
let streamControl = { immersive: false, directMouse: true, fullscreen: null, stats: null, adaptive: null };
let monitorPresses = 0; // the player shows the next monitor each time this number goes up
let streamMonitors = 0; // how many the player says there are to switch between
function writeStreamControl() {
  const { immersive, directMouse, ...extra } = streamControl;
  const lines = [`immersive=${immersive ? 1 : 0}`, `mouse=${directMouse ? 'absolute' : 'relative'}`,
    ...Object.entries(extra).filter(([, on]) => on !== null).map(([name, on]) => `${name}=${on ? 1 : 0}`),
    ...(monitorPresses ? [`monitor=${monitorPresses}`] : [])];
  try { fs.writeFileSync(controlFile(), `${lines.join('\n')}\n`); } catch { /* the player just keeps its defaults */ }
}
function watchStreamControl(on) {
  fs.unwatchFile(controlFile());
  if (!on) return;
  fs.watchFile(controlFile(), { interval: 500 }, () => {
    try {
      const text = fs.readFileSync(controlFile(), 'utf8');
      const immersive = /immersive=1/.test(text);
      if (immersive !== streamControl.immersive) streamSettings.set({ immersive }); // turned on or off in the stream: stays that way next time
      const flag = (name) => { const m = text.match(new RegExp(`${name}=([01])`)); return m ? m[1] === '1' : null; };
      streamControl = { immersive, directMouse: /mouse=absolute/.test(text), fullscreen: flag('fullscreen'), stats: flag('stats'), adaptive: flag('adaptive') };
    } catch { /* read again next time */ }
  });
}
const volumeKey = (host) => host.uuid || host.address;
const clampVolume = (v) => Math.round(Math.min(10, Math.max(1, Number(v) || 1)) * 100) / 100;

function volumeFor(key) {
  return clampVolume(store.get('volumeBoost')[key]);
}

const isHostUuid = (key) => /^[0-9A-Za-z-]{8,64}$/.test(key);
const volumePushes = new Map(); // host uuid -> timer: the slider moves a lot, so only the last value is sent

function saveVolume(key, value) {
  const all = { ...store.get('volumeBoost') };
  if (value === 1) delete all[key];
  else all[key] = value;
  store.set('volumeBoost', all);
  if (!isHostUuid(key) || !service.signedIn()) return;
  clearTimeout(volumePushes.get(key));
  volumePushes.set(key, setTimeout(() => {
    volumePushes.delete(key);
    service.setPcVolume(key, value).catch(() => {});
  }, 600));
}

/** Your volume boosts are kept by the friends service, so every device you're signed in on plays them the same. */
function syncVolumes(remote) {
  const before = { ...store.get('volumeBoost') };
  const local = mergeSynced(remote, 'volumeBoost', 'volumeSynced', (uuid, value) => service.setPcVolume(uuid, value).catch(() => {}), isHostUuid);
  if (!local) return;
  // Something changed on another device: the open sliders (and a running stream) follow
  for (const key of new Set([...Object.keys(before), ...Object.keys(local)])) {
    const value = clampVolume(local[key]);
    if (value === clampVolume(before[key])) continue;
    if (streamProcess && key === streamVolumeKey) writeVolumeFile(value);
    notifyRenderer('stream:volume', { key, value });
  }
}

function writeVolumeFile(value) {
  try {
    fs.writeFileSync(volumeFile(), value.toFixed(2));
  } catch {
    // the player keeps the last value it read
  }
}

function setVolume(key, value) {
  const v = clampVolume(value);
  saveVolume(key, v);
  if (streamProcess && key === streamVolumeKey) writeVolumeFile(v);
  return v;
}

// Files dropped onto the stream window: the player appends each path to this file, and they're
// sent to the PC being streamed (the stream itself carries no files).
const dropFile = () => path.join(app.getPath('userData'), 'stream-drops.txt');

// ---- The player's own log: what reached this PC while watching (for "Save player log") ----------------------
// The player writes one line of numbers a second to statsFile; its messages are kept here (scrubbed).
const statsFile = () => path.join(app.getPath('userData'), 'player-stats.csv');
const PLAYER_LOG_LINES = 400;
const PLAYER_LOG_KEEP_MS = 2 * 60 * 1000; // a reconnect within this joins the same log
let playerLog = { lines: [], host: '', app: '', started: 0, ended: 0 };

function playerLogStart(host, appName) {
  const t = Date.now();
  if (playerLog.ended && t - playerLog.ended < PLAYER_LOG_KEEP_MS && playerLog.host === host) {
    playerLog.lines.push('---- reconnected ' + new Date(t).toISOString() + ' ----');
  } else {
    playerLog = { lines: [], host, app: appName, started: t, ended: 0 };
    try { fs.writeFileSync(statsFile(), ''); } catch { /* the log just stays empty */ }
  }
  playerLog.ended = 0;
}

function playerLogAdd(chunk) {
  for (const line of String(chunk).split(/\r?\n/)) {
    // (the video decoder's chatter would push out the lines that matter)
    if (!line.trim() || /MOONSHINE_DROPPED|FFmpeg: \[(hevc|h264|av1) @|^[\s\d]+$/.test(line)) continue;
    playerLog.lines.push(redact(line));
  }
  if (playerLog.lines.length > PLAYER_LOG_LINES) playerLog.lines.splice(0, playerLog.lines.length - PLAYER_LOG_LINES);
}

/** Totals over the per-second lines: time_ms, fps, received fps, lost frames, late frames, loss %, rtt, rtt variance, host ms, decode ms. */
const parsePlayerStats = (csv) => csv.split(/\r?\n/).filter(Boolean).map((l) => l.split(',').map(Number)).filter((r) => r.length >= 10 && r.every((n) => !Number.isNaN(n)));

function summarizePlayerStats(csv) {
  const rows = parsePlayerStats(csv);
  if (!rows.length) return 'No video statistics were recorded (the stream may not have started).';
  const col = (i) => rows.map((r) => r[i]);
  const avg = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);
  const valid = (i) => col(i).filter((x) => x >= 0);
  const f = (n, d = 1) => n.toFixed(d);
  const bad = rows.filter((r) => r[3] > 0).length;
  const topFps = Math.max(...col(1));
  const slow = rows.filter((r) => r[1] < 0.85 * topFps).length;
  const reading = bad > rows.length * 0.1 ? 'Reading: many seconds lost frames on the way, so the connection (or the host\u2019s upload or Wi-Fi) is the likely cause.'
    : avg(valid(8)) > 25 ? 'Reading: the host spent long on each frame, so the host PC is struggling to encode.'
      : avg(valid(9)) > 12 ? 'Reading: this PC is slow to decode. Try another codec or a lower resolution.'
        : 'Reading: nothing stands out.';
  return [
    'Seconds recorded: ' + rows.length,
    'Frames per second shown: average ' + f(avg(col(1))) + ', lowest ' + f(Math.min(...col(1))),
    'Frames lost on the way: ' + col(3).reduce((s, x) => s + x, 0) + ' in total, ' + bad + ' seconds had losses, worst second ' + f(Math.max(...col(5))) + '% lost',
    'Frames dropped by this PC (too late to show): ' + col(4).reduce((s, x) => s + x, 0),
    'Round trip to the host: average ' + f(avg(col(6).filter((x) => x > 0))) + ' ms, worst ' + Math.max(...col(6)) + ' ms',
    'Time the host took per frame: average ' + f(avg(valid(8))) + ' ms, worst second ' + f(Math.max(0, ...valid(8))) + ' ms',
    'Decoding time on this PC: average ' + f(avg(valid(9)), 2) + ' ms, worst second ' + f(Math.max(0, ...valid(9)), 2) + ' ms',
    'Seconds with the frame rate clearly below its usual: ' + slow,
    reading,
  ].join('\n');
}

/** After a stream: keep the player's log in a file, so it survives a restart (the last 5 are kept). */
function savePlayerLog() {
  try {
    const dir = path.join(app.getPath('userData'), 'player-logs');
    fs.mkdirSync(dir, { recursive: true });
    const text = playerLogText();
    if (text) fs.writeFileSync(path.join(dir, `player-${new Date(playerLog.started || Date.now()).toISOString().replace(/[:.]/g, '-')}.log`), text);
    for (const old of fs.readdirSync(dir).filter((f) => f.endsWith('.log')).sort().slice(0, -5)) fs.unlinkSync(path.join(dir, old));
  } catch { /* a log that can't be saved isn't worth stopping for */ }
}

/** The newest saved player log ('' if none): for a report sent after a restart. */
function lastSavedPlayerLog() {
  try {
    const dir = path.join(app.getPath('userData'), 'player-logs');
    const newest = fs.readdirSync(dir).filter((f) => f.endsWith('.log')).sort().pop();
    return newest ? fs.readFileSync(path.join(dir, newest), 'utf8') : '';
  } catch { return ''; }
}

/** The last stream as text for a report: summary and every second. '' if nothing was streamed yet. */
function playerLogText() {
  let csv = '';
  try { csv = fs.readFileSync(statsFile(), 'utf8'); } catch { /* nothing yet */ }
  if (!playerLog.started && !csv) return '';
  const head = [
    'Moonshine ' + app.getVersion() + ' player log',
    'Watching: ' + (playerLog.app || '?') + (playerLog.started ? ' (started ' + new Date(playerLog.started).toISOString() + ')' : ''),
    'Columns of the per-second lines: time(ms), fps shown, fps received, frames lost, frames late, loss %, rtt ms, rtt variance ms, host ms per frame (-1: unknown), decode ms (-1: unknown)',
  ].join('\n');
  return head + '\n\n' + summarizePlayerStats(csv) + '\n\n---- What the player said ----\n' + (playerLog.lines.join('\n') || '(nothing)') + '\n\n---- Every second ----\n' + (csv.trim() || '(none)') + '\n';
}
const REPORT_LOG_MAX = 8 * 1024 * 1024; // what a report may hold (Discord takes files up to 25 MB)
let dropTarget = null;
let dropRead = 0;
function watchDropFile(pc) {
  fs.unwatchFile(dropFile());
  dropTarget = pc;
  dropRead = 0;
  if (!pc) return;
  try { fs.writeFileSync(dropFile(), ''); } catch { return; }
  fs.watchFile(dropFile(), { interval: 400 }, () => {
    let text;
    try { text = fs.readFileSync(dropFile(), 'utf8'); } catch { return; }
    const fresh = text.slice(dropRead);
    const end = fresh.lastIndexOf('\n');
    if (end < 0) return;
    dropRead += end + 1;
    const paths = fresh.slice(0, end).split('\n').map((s) => s.trim()).filter(Boolean);
    if (paths.length && dropTarget) sendFiles(dropTarget, paths).catch((err) => notifyRenderer('app:toast', err.message));
  });
}

let stopWifi = null;
/** Steadier Wi-Fi (always on): while a stream runs, ask the Wi-Fi adapters not to scan (they go back by themselves). */
function holdWifi(on) {
  if (stopWifi) stopWifi();
  stopWifi = on ? wifi.hold() : null;
}

/** While streaming: pick up a boost changed with the player's keys. */
function watchVolumeFile(on) {
  fs.unwatchFile(volumeFile());
  if (!on) return;
  fs.watchFile(volumeFile(), { interval: 500 }, () => {
    let v;
    try {
      v = clampVolume(parseFloat(fs.readFileSync(volumeFile(), 'utf8')));
    } catch {
      return;
    }
    if (!streamVolumeKey || v === volumeFor(streamVolumeKey)) return;
    saveVolume(streamVolumeKey, v);
    notifyRenderer('stream:volume', { key: streamVolumeKey, value: v });
  });
}

ipcMain.handle('connect:volume', (_e, key) => volumeFor(key));
ipcMain.handle('connect:setVolume', (_e, key, value) => setVolume(key, value));

// ---- Auto-reconnect: a stream whose connection drops (or whose player crashes) is picked up again ----
// Moonshine's player reports a dropped connection ("MOONSHINE_DROPPED" on stderr) instead of showing
// an error, and leaves the game running on the host. Moonshine then starts the same game again,
// which resumes it, a few times with growing waits before giving up.

const RECONNECT_WAITS_MS = [1500, 3000, 5000, 8000, 12000]; // one per try
const STEADY_MS = 20000; // a stream that ran this long is working again: the tries start over
let reconnectTries = 0;
let reconnectTimer = null;
let reconnectFor = null; // { host, appName } while waiting to reconnect
let endedByUser = false;

function stopReconnecting() {
  clearTimeout(reconnectTimer);
  reconnectTimer = null;
  reconnectFor = null;
  reconnectTries = 0;
}

/** The stream dropped (or a try to get it back failed): try again, or give up after the last try. */
function scheduleReconnect(host, appName, reason) {
  reconnectTries += 1;
  if (reconnectTries > RECONNECT_WAITS_MS.length) {
    const tries = reconnectTries - 1;
    stopReconnecting();
    notifyRenderer('stream:state', { active: false, error: `Lost the connection to ${host.name} and couldn’t get it back after ${tries} tries.${reason ? ` (${reason})` : ''}` });
    showWindow();
    return;
  }
  reconnectFor = { host, appName };
  notifyRenderer('stream:state', {
    active: true, reconnecting: true, host: host.name, app: appName, attempt: reconnectTries, attempts: RECONNECT_WAITS_MS.length,
    volumeKey: volumeKey(host), volume: volumeFor(volumeKey(host)),
  });
  showWindow();
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    startStream(host, appName, { resumed: true });
  }, RECONNECT_WAITS_MS[reconnectTries - 1]);
}

// ---- Stream quality remembered per network (home Wi-Fi vs a hotspot) ------------------------------------
// When a long stream had lost frames, the next one on the same network and PC starts lower; a clean one
// raises it again until it is no longer needed. Nothing is remembered for more than 30 days.
const QUALITY_KEEP_MS = 30 * 24 * 3600 * 1000;
const QUALITY_AUTO_MBPS = 20; // what "automatic" counts as when a stream with automatic quality had trouble
const QUALITY_GONE_MBPS = 30; // a remembered rate this high is no longer a limit
function networkKey() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal || /^(100\.|169\.254\.)/.test(a.address)) continue; // not Tailscale or link-local
      const mask = a.netmask.split('.').map(Number);
      return a.address.split('.').map((n, i) => Number(n) & mask[i]).join('.');
    }
  }
  return '';
}
function rememberQuality(key, used, configured, startedAt) {
  if (!key || Date.now() - startedAt < 3 * 60 * 1000) return;
  let csv = '';
  try { csv = fs.readFileSync(statsFile(), 'utf8'); } catch { return; }
  const rows = parsePlayerStats(csv);
  if (rows.length < 120) return;
  const troubled = rows.filter((r) => r[3] > 0).length / rows.length;
  const all = Object.fromEntries(Object.entries(store.get('networkQuality') || {}).filter(([, v]) => Date.now() - v.at < QUALITY_KEEP_MS));
  if (troubled > 0.1) {
    all[key] = { mbps: Math.max(4, Math.round((used || QUALITY_AUTO_MBPS) * 0.7)), at: Date.now() };
  } else if (all[key] && troubled < 0.02) {
    const raised = Math.round(used * 1.15) + 1;
    if (raised >= (configured || QUALITY_GONE_MBPS)) delete all[key];
    else all[key] = { mbps: raised, at: Date.now() };
  }
  store.set('networkQuality', Object.fromEntries(Object.entries(all).slice(-30)));
}

/** Is this one of your own account's PCs? (Decides whether copy and paste is shared by default.) */
function isOwnPc(uuid) {
  const same = (p) => String(p.hostUuid || '').toUpperCase() === String(uuid).toUpperCase();
  return Boolean(uuid) && ((friendsCache.data && friendsCache.data.mine) || []).some(same);
}

async function startStream(host, appName, { resumed = false } = {}) {
  if (streamProcess || streamStarting) return;
  if (hostGuests > 0) { // see refuseChain
    notifyRenderer('app:toast', 'Someone is streaming from your PC. End that first (or ask them to leave), then you can watch another stream.');
    return;
  }
  if (!resumed) stopReconnecting(); // a new stream replaces one being reconnected
  reconnectFor = null;
  endedByUser = false;
  const requested = host; // as asked for: a direct connection's address is opened again on a reconnect
  if (tunnels.isTunnelAddress(host.address)) {
    streamStarting = true;
    try {
      host = { ...host, address: await tunnels.ensureFor(host.address) };
    } catch (err) {
      if (resumed && !endedByUser) scheduleReconnect(requested, appName, err.message);
      else notifyRenderer('app:toast', err.message);
      return;
    } finally {
      streamStarting = false;
    }
    if (streamProcess) return;
    if (endedByUser) return; // stopped while the connection was opening
    const rec = tunnels.recordFor(requested.address);
    if (rec && tunnels.isRelayed(rec.hostUuid)) {
      notifyRenderer('app:toast', 'No direct path to that PC, so Moonshine is using a relay. It works, with a little more delay.');
    }
  }
  if (!resumed) {
    const recent = store.get('recentHosts').filter((h) => h.app && !(h.address === host.address && h.app === appName));
    store.set('recentHosts', [{ name: host.name, address: host.address, uuid: host.uuid || '', app: appName }, ...recent].slice(0, 5));
    refreshTray();
  }

  let errorOutput = '';
  let slowStart = false; // the PC took the stream, but its answer never came
  streamVolumeKey = volumeKey(host);
  writeVolumeFile(volumeFor(streamVolumeKey));
  const reconnects = streamSettings.get().autoReconnect !== false;
  const startedAt = Date.now();
  // This PC's own settings (if it has any) over the defaults. A direct connection's address is
  // local, so the PC is told apart by the uuid it was asked for with.
  let forThisPc = streamSettings.getFor(requested.uuid ? requested : host);
  const qualityKey = `${networkKey()}|${requested.uuid || host.uuid || host.address}`;
  const configuredMbps = forThisPc.bitrateMbps;
  const remembered = (store.get('networkQuality') || {})[qualityKey];
  if (remembered && (!configuredMbps || remembered.mbps < configuredMbps)) {
    forThisPc = { ...forThisPc, bitrateMbps: remembered.mbps };
    if (!resumed) notifyRenderer('app:toast', `Starting at ${remembered.mbps} Mbps, because that worked better on this network last time.`);
  }
  playerLogStart(host.address, appName);
  // --absolute-mouse: your own pointer on the stream from the first moment (no key combo needed)
  streamProcess = moonlight.stream(host.address, appName, [...streamSettings.toArgs(forThisPc), '--absolute-mouse'], {
    ...streamSettings.toEnv(forThisPc, isOwnPc(requested.uuid || host.uuid)), MOONSHINE_STATS_FILE: statsFile(), MOONSHINE_VOLUME_FILE: volumeFile(), MOONSHINE_CONTROL_FILE: controlFile(), MOONSHINE_DROP_FILE: dropFile(), ...(reconnects ? { MOONSHINE_RECONNECT: '1' } : {}),
    MOONSHINE_ESC_MENU: '1', // Shift+Esc opens the Moonshine button on every stream
  });
  streamButton.reset();
  streamControl = { immersive: Boolean(forThisPc.immersive), directMouse: true, fullscreen: null, stats: null, adaptive: null }; // your own pointer on the stream is the normal way to use the mouse
  monitorPresses = 0;
  streamMonitors = 0;
  writeStreamControl();
  watchStreamControl(true);
  watchVolumeFile(true);
  holdWifi(true);
  watchDropFile({ uuid: requested.uuid || host.uuid, name: host.name, address: requested.address });
  streamAddress = host.address;
  streamApp = appName;
  streamHost = host.name;
  streamUuid = requested.uuid || host.uuid || '';
  presenceOnce();
  updateDiscord();
  streamProcess.stderr.on('data', (chunk) => {
    const rects = [...String(chunk).matchAll(/MOONSHINE_RECT (-?\d+) (-?\d+) (\d+) (\d+) (\d)/g)];
    if (rects.length) {
      const [, x, y, width, height, front] = rects[rects.length - 1].map(Number);
      streamButton.setPlayerRect({ x, y, width, height, front });
    }
    const monitors = String(chunk).match(/MOONSHINE_MONITORS (\d+)/);
    if (monitors) { streamMonitors = Number(monitors[1]); streamButton.refresh(); }
    if (chunk.includes('MOONSHINE_BUTTON')) streamButton.toggleHidden();
    else if (chunk.includes('MOONSHINE_ESC_TOGGLE')) streamButton.toggleOpen();
    else if (chunk.includes('MOONSHINE_ESC')) streamButton.setOpen(true);
    else if (chunk.includes('MOONSHINE_CAPTURE')) streamButton.setOpen(false);
    errorOutput = (errorOutput + chunk).slice(-4000); // only the end is needed, for the error message
    playerLogAdd(chunk);
    // A PC's first stream after Moonshine opens there can be slow to start, and the answer can get lost: the player
    // then gives up (10060 = timed out). Try once more instead of showing its error; it works once the PC is ready.
    if (!slowStart && !resumed && reconnects && !endedByUser && /RTSP .+ request failed: 10060/.test(errorOutput)) {
      slowStart = true;
      playerLogAdd('Starting timed out: trying once more');
      streamProcess.kill();
    }
  });
  if (streamProcess.stdout) streamProcess.stdout.on('data', playerLogAdd);
  streamProcess.on('exit', (code) => {
    streamProcess = null;
    streamButton.refresh();
    playerLog.ended = Date.now();
    playerLogAdd('Player closed (code ' + code + ')');
    savePlayerLog();
    rememberQuality(qualityKey, forThisPc.bitrateMbps, configuredMbps, startedAt);
    watchVolumeFile(false);
    watchStreamControl(false);
    holdWifi(false);
    watchDropFile(null);
    streamAddress = '';
    streamApp = '';
    streamHost = '';
    streamUuid = '';
    presenceOnce();
    updateDiscord();
    for (const ms of [4000, 10000]) setTimeout(() => { friendsCache = { ...friendsCache, at: 0 }; }, ms);
    const dropped = /MOONSHINE_DROPPED/.test(errorOutput);
    if (dropped) service.checkFriends().catch(() => {}); // lost the stream by itself: is that PC still there?
    // The player crashed (Windows crash code, or its own crash handler's line): the game is still running on the
    // host, so it's picked up again the same way
    const crashed = !dropped && ((Number(code) >>> 0) >= 0xC0000000 || /Unhandled exception!/.test(errorOutput));
    if (crashed) playerLogAdd('Player crashed: reconnecting');
    const lastLine = errorOutput.trim().split(/\r?\n/).filter((l) => !/MOONSHINE_DROPPED/.test(l)).pop();
    if (Date.now() - startedAt >= STEADY_MS) reconnectTries = 0; // it was working: a fresh set of tries
    // Dropped, or a try to get it back that didn't start: try (again), unless the user ended it
    if (reconnects && !endedByUser && (dropped || crashed || slowStart || (resumed && code))) {
      scheduleReconnect(requested, appName, dropped || crashed || slowStart ? '' : lastLine);
      return;
    }
    stopReconnecting();
    notifyRenderer('stream:state', { active: false, error: code ? (lastLine || 'The stream ended with an error.') : null });
    showWindow();
  });
  notifyRenderer('stream:state', { active: true, host: host.name, app: appName, volumeKey: streamVolumeKey, volume: volumeFor(streamVolumeKey) });
  if (mainWindow) mainWindow.minimize();
}

/**
 * Pair this PC with a host. The PIN is shown either way. A Moonshine host gets it with the request,
 * so its user only has to accept; on any other host the PIN has to be typed in.
 */
async function pairWith(host, { quiet = false } = {}) {
  if (tunnels.isTunnelAddress(host.address)) {
    try {
      host = { ...host, address: await tunnels.ensureFor(host.address) };
    } catch (err) {
      return { ok: false, reason: 'error', message: err.message };
    }
  }
  const pin = String(crypto.randomInt(0, 10000)).padStart(4, '0');
  let requestId;
  try {
    requestId = await invite.requestPairing(host.address, pin, os.hostname());
  } catch (err) {
    return { ok: false, reason: ['closed', 'disabled', 'busy'].includes(err.reason) ? err.reason : 'error' };
  }
  if (!quiet) notifyRenderer('pair:state', { pin, host: host.name, moonshine: Boolean(requestId) });

  pairProcess = moonlight.pair(host.address, pin);
  const child = pairProcess;
  const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));

  if (requestId) {
    // Also stop waiting if pairing ends by itself (cancelled here, or the PIN was typed on the host).
    const decision = await Promise.race([invite.waitForDecision(host.address, requestId), exited.then(() => 'exited')]);
    if (decision === 'declined' || decision === 'timeout') {
      if (pairProcess === child) pairProcess = null;
      child.kill();
      return { ok: false, reason: decision };
    }
    if (decision === 'accepted') {
      // The host only says so once this PC is on its list. Moonshine's own player then ends by
      // itself; the official one waits on an OK box nobody can see, so don't wait for it for long.
      const ended = await Promise.race([exited.then(() => true), new Promise((r) => setTimeout(() => r(false), 10000))]);
      if (!ended && pairProcess === child) {
        pairProcess = null;
        child.kill();
        return { ok: true };
      }
    }
  }
  const code = await exited;
  const cancelled = pairProcess !== child;
  pairProcess = null;
  if (cancelled) return { ok: false, reason: 'cancelled' };
  return code === 0 ? { ok: true } : { ok: false, reason: 'error' };
}

/**
 * Pair with a PC from the friends list. One reached some other way (home network, Tailscale, a forwarded port) can't
 * tell whose device is asking and would ask its user, so pairing goes through a direct connection when one can be
 * made: there the service vouches for the account. Afterwards the PC is used at the address it was found at.
 */
async function pairWithAccountPc(host, opts) {
  const pc = tunnels.isTunnelAddress(host.address) ? null : await friendPcByUuid(host.uuid);
  if (pc && !pc.guest && pc.tunnel && pc.device && hub.isConnected()) {
    const wasOpen = Boolean(tunnels.openAddress(host.uuid));
    const address = await tunnels.connect({ hostUuid: host.uuid, device: pc.device, port: pc.port, name: host.name }).catch(() => '');
    if (address) {
      const res = await pairWith({ ...host, address }, opts);
      if (!wasOpen) tunnels.closeFor(host.uuid);
      if (res.ok || res.reason !== 'error') return res;
    }
  }
  return pairWith(host, opts);
}

ipcMain.handle('connect:hosts', async () => ({ tailscale: Boolean(await tailscale.status()), hosts: await findHosts() }));

ipcMain.handle('connect:pair', async (_e, host) => {
  const res = await withPairLock(() => pairWithAccountPc(host)); // after any pairing running in the background
  if (res.ok) markFriendPcPaired(host.uuid);
  if (res.ok) reachCache.delete(host.uuid); // the Friends tab shows it paired straight away
  return res;
});

/**
 * The Friends list: every PC Moonshine knows, with who it belongs to on Tailscale and whether it's
 * free, in a game, or hosting (and for how many). A quick check of the PCs found last time;
 * `full` looks for PCs again first.
 */
ipcMain.handle('friends:status', (_e, full, manual) => friendsStatus(full, manual));

const probes = new Map(); // address -> { at, run }: one look at a PC is shared for a few seconds
function probeHost(address, port) {
  const key = `${address}:${port}`;
  const seen = probes.get(key);
  if (seen && Date.now() - seen.at < 4000) return seen.run;
  const run = library.serverInfo(address, port, 1000);
  probes.set(key, { at: Date.now(), run });
  return run;
}

async function friendsStatus(full, manual = false) {
  // A search takes a while, so nothing waits for it: the list shows what is known at once, and a change shows when it finishes.
  if (full || !lastHosts.length) {
    const had = lastHosts.length;
    findHosts().then(() => { if (!had || lastHosts.length !== had) notifyRenderer('friends:changed'); }).catch(() => {});
  }
  const ts = await tailscale.status();
  const me = ts ? ts.self.user : '';
  const pcs = await Promise.all(lastHosts.map(async (h) => {
    const { host: address, port } = library.splitAddress(h.address);
    const info = address ? await probeHost(address, port) : null;
    if (info) rememberMac(info, address);
    const hello = info && h.moonshine ? await invite.probe(h.address) : null;
    return {
      uuid: h.uuid, name: h.name, ownName: h.ownName, user: h.tailnetUser || '', address: h.address,
      kind: info ? connectionKind(h.address, h.uuid) : '', ms: info ? msBucket(info.ms) : 0, canWake: !info && canWake(h.uuid),
      paired: h.paired, moonshine: h.moonshine, saved: h.saved, online: Boolean(info),
      busy: Boolean(info && info.busy), guests: hello && Number.isFinite(hello.guests) ? hello.guests : null,
    };
  }));
  // Friends' Windows PCs that are off right now still belong in the list
  const known = new Set(lastHosts.map((h) => h.address.replace(/:\d+$/, '')));
  const away = ts ? ts.allPeers.filter((p) => !p.online && p.os === 'windows' && p.user && p.user !== me && !known.has(p.ip)) : [];
  for (const p of away) {
    pcs.push({ uuid: `tailnet-${p.id}`, name: p.name, ownName: p.name, user: p.user, address: '', paired: false, moonshine: false, saved: false, online: false, busy: false, guests: null });
  }
  // A friend's PC that just came online isn't in the last search yet
  const unseen = ts ? ts.peers.some((p) => p.os === 'windows' && p.user !== me && !known.has(p.ip)) : false;

  // The service list: pushed changes keep it current while the live link is up, so only the Refresh
  // button (or a search without the link) asks the service again
  if (manual) await service.checkFriends().catch(() => {}); // the Refresh button: friends that don't answer show offline
  const account = await accountFriends(manual || (full && !hub.isConnected()));
  // A PC that's both a Moonshine friend's and on Tailscale is listed once, under the friend
  const accountUuids = new Set(account.pcs.map((p) => p.uuid));
  const merged = [...pcs.filter((p) => !accountUuids.has(p.uuid) && p.user), ...account.pcs];
  return {
    me, tailscale: Boolean(ts), pcs: merged, unseen, alerts: store.get('friendAlerts'), shareGame: store.get('shareGame'), discordStatus: store.get('discordStatus'),
    version: app.getVersion(), service: account.service,
    self: { name: hostName || os.hostname(), hosting: hostingSeen === true && !isHostingOff() }, invites: inviteList(),
  };
}

// ---- Moonshine accounts: friends by username -------------------------------------------------

const FRIENDS_CACHE_MS = 15000; // without the live link
const FRIENDS_LIVE_CACHE_MS = 5 * 60 * 1000; // with it: the service pushes changes, this is a safety net
const REACH_CACHE_MS = 60000;
let friendsCache = { at: 0, data: null, error: '' };
const reachCache = new Map(); // host uuid -> { at, address, paired }

async function serviceFriends(fresh = false) {
  if (!service.signedIn()) return null;
  const maxAge = hub.isConnected() ? FRIENDS_LIVE_CACHE_MS : FRIENDS_CACHE_MS;
  if (!fresh && friendsCache.data && Date.now() - friendsCache.at < maxAge) return friendsCache.data;
  try {
    const data = await service.friends();
    friendsCache = { at: Date.now(), data, error: '' };
    syncPcNames(data.names);
    syncVolumes(data.volumes);
    friendAddresses = knownAddresses(data, service.username()); // to let their pairing requests through
    return data;
  } catch (err) {
    friendsCache = { at: Date.now(), data: friendsCache.data, error: err.message };
    return friendsCache.data;
  }
}

const isIpLiteral = (h) => /^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(':');
// Addresses that only work from the same network (home ranges, loopback, link-local, IPv6 private)
const isLocalHost = (h) => isPrivateAddress(h) || /^(127\.|169\.254\.|::1$|fe[89ab][0-9a-f]:|f[cd][0-9a-f]{2}:)/i.test(h);

/**
 * How this PC reaches that one: 'lan' (same network), 'tailscale', 'direct' (a tunnel Moonshine opened
 * through both routers), 'relay', or 'internet' (that PC's public address: its router lets connections in,
 * by port forwarding or UPnP). A name (not an address) counts as the same network, as before.
 */
function connectionKind(address, hostUuid) {
  if (!address) return '';
  if (tunnels.isTunnelAddress(address)) return tunnels.isRelayed(hostUuid) ? 'relay' : 'direct';
  const host = library.splitAddress(address).host;
  if (isTailnetAddress(host)) return 'tailscale';
  return isIpLiteral(host) && !isLocalHost(host) ? 'internet' : 'lan';
}

/** A delay in ms rounded to the nearest 10 (10 means under 20), so a list doesn't redraw for every wobble. */
const msBucket = (ms) => (ms > 0 ? (ms < 20 ? 10 : Math.round(ms / 10) * 10) : 0);

/** How long the host at this address takes to answer, in ms (0 when it doesn't). */
async function pingMs(address) {
  const { host, port } = library.splitAddress(address);
  const info = await library.serverInfo(host, port, 1500);
  return info ? info.ms : 0;
}

/** Keep a PC's network (MAC) address while it's on this PC's own network, so it can be woken later. */
function rememberMac(info, address) {
  if (!info || !info.mac || !info.uuid || !wol.isLocal(library.splitAddress(address).host)) return;
  const all = store.get('hostMacs') || {};
  if (all[info.uuid] === info.mac) return;
  store.set('hostMacs', { ...all, [info.uuid]: info.mac });
}
const canWake = (uuid) => Boolean(uuid && (store.get('hostMacs') || {})[uuid]);

/** Ask one of your own TVs to open a PC's games, or to join the party you're in (the TV starts it by itself). */
ipcMain.handle('pc:playOnTv', (_e, t) => service.playOnTv({
  device: Number(t.device), hostUuid: String(t.hostUuid || ''), host: String(t.host || ''), app: '', party: Boolean(t.party),
}));
ipcMain.handle('pc:wake', async (_e, uuid) => {
  const mac = (store.get('hostMacs') || {})[String(uuid)];
  if (!mac) throw new Error('Moonshine hasn’t seen that PC on this network yet, so it can’t wake it.');
  await wol.wake(mac);
  return true;
});

/** How to reach a friend's PC from here: the first of its addresses whose host answers. */
async function reachFriendPc(pc) {
  const cached = reachCache.get(pc.hostUuid);
  if (cached && Date.now() - cached.at < REACH_CACHE_MS) return cached;
  const known = lastHosts.find((h) => h.uuid === pc.hostUuid && h.online);
  const direct = tunnels.openAddress(pc.hostUuid);
  let result = { at: Date.now(), address: '', paired: false, ms: 0 };
  if (direct) {
    result = { at: Date.now(), address: direct, paired: Boolean(await moonlight.listApps(direct)), ms: await pingMs(direct) };
  } else if (known) {
    result = { at: Date.now(), address: known.address, paired: known.paired, ms: await pingMs(known.address) };
  } else {
    // All its addresses at once (most are dead ends that only time out), then the first that answered as this PC
    const infos = await Promise.all(pc.addrs.map((a) => library.serverInfo(a, pc.port, 1200)));
    const at = infos.findIndex((info) => info && info.uuid === pc.hostUuid);
    if (at >= 0) {
      const a = pc.addrs[at];
      const host = a.includes(':') ? `[${a}]` : a;
      const address = pc.port === library.DEFAULT_PORT ? a : `${host}:${pc.port}`;
      rememberMac(infos[at], a);
      result = { at: Date.now(), address, paired: Boolean(await moonlight.listApps(address)), ms: infos[at].ms };
    }
  }
  reachCache.set(pc.hostUuid, result);
  return result;
}

async function accountFriends(fresh = false) {
  const state = {
    signedIn: service.signedIn(),
    username: service.username(),
    requests: [],
    friends: [],
    error: '',
  };
  const data = await serviceFriends(fresh);
  state.signedIn = service.signedIn(); // a refused token signs this PC out
  state.error = friendsCache.error;
  if (!data) {
    const only = guestPc();
    if (only) autoPairFriends([only]);
    return { service: state, pcs: only ? [only] : [] };
  }
  state.username = data.me ? data.me.username || '' : state.username;
  state.avatar = (data.me && data.me.avatar) || ''; // version of this account's profile picture
  state.requests = data.friends.filter((f) => f.status !== 'accepted').map((f) => ({ username: f.username, status: f.status }));
  const unread = store.get('unread');
  state.friends = data.friends.filter((f) => f.status === 'accepted').map((f) => ({
    username: f.username, nickname: f.nickname || '', avatar: f.avatar || '', online: f.online, unread: unread[f.username] || 0,
    mobileOnly: Boolean(f.online && !(f.pcs || []).some((p) => p.online) && (f.phones || []).some((p) => !p.idle)), // online on a phone only
    canCall: Boolean(f.canCall), // has a PC or phone open that is new enough for voice calls
    web: Boolean(f.web), // Moonshine open in a browser
    phones: (f.phones || []).filter((p) => p.device && updater.compareVersions(p.version, '0.8.0') >= 0).map((p) => ({ device: p.device, name: p.name, kind: p.kind === 'tv' ? 'tv' : 'phone', idle: Boolean(p.idle), dnd: Boolean(p.dnd) })),
  }));
  const names = store.get('pcNames');
  state.myWeb = data.mineWeb ? 'online' : data.mineWebClosed ? 'offline' : ''; // your other browsers, as one device
  state.myPcs = (data.mine || []).map((p) => ({ device: p.device, name: names[p.hostUuid] || p.name, offline: !p.online }));
  state.myPhones = (data.minePhones || []).filter((p) => p.device && updater.compareVersions(p.version, '0.8.0') >= 0).map((p) => ({ device: p.device, name: p.name, kind: p.kind === 'tv' ? 'tv' : 'phone', offline: Boolean(p.offline), idle: Boolean(p.idle), dnd: Boolean(p.dnd) }));
  // A PC the player has a saved pairing with counts as paired before, even if this list never saw it online
  const savedPaired = new Set((await library.readSavedHosts().catch(() => [])).filter((h) => h.paired).map((h) => String(h.uuid).toUpperCase()));
  const pcs = [];
  // Your own other PCs first (the service lists them as `mine`), then each friend's
  const owners = [{ username: state.username, own: true, pcs: data.mine || [] },
    ...data.friends.filter((x) => x.status === 'accepted')];
  // Every online PC is checked at the same time, so the list takes as long as the slowest one, not all of them added up
  const reaches = new Map(await Promise.all(owners.flatMap((f) => f.pcs).map(async (pc) => [pc, pc.online && pc.hosting ? await reachFriendPc(pc) : { address: '', paired: false }])));
  for (const f of owners) {
    for (const pc of f.pcs) {
      const reach = reaches.get(pc);
      if (reach.paired) markFriendPcPaired(pc.hostUuid);
      const viaTunnel = tunnels.isTunnelAddress(reach.address);
      pcs.push({
        uuid: pc.hostUuid || `${f.username}:${pc.name}`,
        name: names[pc.hostUuid] || pc.name,
        ownName: pc.name,
        user: f.username,
        own: Boolean(f.own),
        account: true,
        address: reach.address,
        paired: reach.paired,
        moonshine: true,
        saved: false,
        online: pc.online && pc.hosting,
        notHosting: Boolean(pc.online && !pc.hosting), // on, with Moonshine open, but not taking streams
        dnd: Boolean(pc.dnd),
        reachable: Boolean(reach.address),
        kind: reach.address ? connectionKind(reach.address, pc.hostUuid) : '',
        ms: reach.address ? msBucket(reach.ms) : 0,
        canWake: !(pc.online && pc.hosting) && canWake(pc.hostUuid),
        // No shared network or Tailscale: a direct connection through both routers can still work
        direct: viaTunnel,
        canConnectDirectly: !reach.address && pc.online && pc.hosting && Boolean(pc.tunnel && pc.device) && hub.isConnected(),
        busy: pc.busy,
        guests: pc.guests,
        game: pc.game || '',
        version: pc.version || '',
        virtualDisplay: Boolean(streamSettings.getFor({ uuid: pc.hostUuid }).virtualDisplay),
        everPaired: Boolean(store.get('friendPcsPaired')[pc.hostUuid]) || savedPaired.has(String(pc.hostUuid).toUpperCase()),
        pairing: (autoPairs.get(pc.hostUuid) || {}).state === 'pairing',
      });
    }
  }
  const guest = guestPc();
  if (guest) pcs.push(guest);
  autoPairFriends(pcs);
  return { service: state, pcs };
}

// ---- Pairing with friends' PCs by itself ----------------------------------------------------
// A friend's Moonshine lets a friend's pairing request through without asking (promptForOffer), so
// once two people are friends, each PC pairs with the other's as soon as it's online. Nothing shows
// unless it fails; then the friend list offers Pair.

const AUTO_PAIR_RETRY_MS = 10 * 60 * 1000; // after a failure (they may have been busy or restarting)
const AUTO_PAIR_DECLINED_MS = 6 * 60 * 60 * 1000; // after a "no" (an older Moonshine asked its user)
const autoPairs = new Map(); // host uuid -> { state: 'pairing' | 'failed' | 'declined', at }
let pairLock = Promise.resolve();

/** One pairing at a time: the player's pair command and the host's PIN handling can't overlap. */
function withPairLock(fn) {
  const run = pairLock.then(fn, fn);
  pairLock = run.catch(() => {});
  return run;
}

function markFriendPcPaired(uuid) {
  if (!uuid || store.get('friendPcsPaired')[uuid]) return;
  store.set('friendPcsPaired', { ...store.get('friendPcsPaired'), [uuid]: true });
}

function autoPairFriends(pcs) {
  for (const pc of pcs) {
    if (!pc.account || !pc.online || pc.paired || !(pc.reachable || pc.canConnectDirectly)) continue;
    const uuid = pc.uuid;
    const last = autoPairs.get(uuid);
    if (last && (last.state === 'pairing'
      || (last.state === 'failed' && Date.now() - last.at < AUTO_PAIR_RETRY_MS)
      || (last.state === 'declined' && Date.now() - last.at < AUTO_PAIR_DECLINED_MS))) continue;
    autoPairs.set(uuid, { state: 'pairing', at: Date.now() });
    pc.pairing = true;
    withPairLock(() => autoPairOne(pc))
      .then((state) => {
        if (state === 'paired') autoPairs.delete(uuid);
        else autoPairs.set(uuid, { state, at: Date.now() });
      })
      .catch(() => autoPairs.set(uuid, { state: 'failed', at: Date.now() }))
      .finally(() => {
        friendsCache = { ...friendsCache, at: 0 };
        notifyRenderer('friends:changed');
      });
  }
}

/** Pair with one friend's PC in the background: 'paired', 'failed' or 'declined'. */
async function autoPairOne(pc) {
  if (streamProcess || streamStarting) return 'failed'; // not in the middle of a stream; try later
  let address = pc.address;
  if (!address) {
    // No shared network: open a direct connection through both routers
    const f = await friendPcByUuid(pc.uuid);
    if (!f || !f.device) return 'failed';
    address = await tunnels.connect({ hostUuid: pc.uuid, device: f.device, port: f.port, name: pc.name, guest: f.guest });
  }
  if (await moonlight.listApps(address)) {
    // Already paired (e.g. from before they were friends)
    reachCache.set(pc.uuid, { at: Date.now(), address, paired: true });
    markFriendPcPaired(pc.uuid);
    return 'paired';
  }
  const res = await pairWithAccountPc({ uuid: pc.uuid, name: pc.name, address }, { quiet: true });
  if (res.ok) {
    reachCache.set(pc.uuid, { at: Date.now(), address, paired: true });
    markFriendPcPaired(pc.uuid);
    return 'paired'; // quietly: the PC simply shows up ready to connect
  }
  return res.reason === 'declined' ? 'declined' : 'failed';
}

/** This PC's own name, as sent to friends: the Windows name. Each viewer can rename it for themselves (pcNames). */
let hostName = (store.get('lastHost') || {}).name || '';

// What friends were last told about hosting here (goes into problem reports)
let lastHostingSent = '';
let hostWait = null;

/** The host can take a while to answer after starting (15 s on some PCs): tell friends the moment it does. */
function reportWhenHostAnswers() {
  if (hostWait) return;
  hostWait = setInterval(async () => {
    const running = (await apollo.serviceState().catch(() => '')) === 'running';
    const cfg = running ? await apollo.getConfig().catch(() => ({})) : {};
    const up = running ? await library.serverInfo('127.0.0.1', Number(cfg.port) || library.DEFAULT_PORT) : null;
    if (running && !up) return;
    clearInterval(hostWait);
    hostWait = null;
    if (up) presenceOnce();
  }, 3000);
}

/** Tell the service how friends can reach this PC's host. */
async function presenceOnce() {
  try {
    if (service.signedIn()) {
      const running = (await apollo.serviceState().catch(() => '')) === 'running';
      const cfg = running ? await apollo.getConfig().catch(() => ({})) : {};
      const self = running ? await library.serverInfo('127.0.0.1', Number(cfg.port) || library.DEFAULT_PORT) : null;
      if (running && !self) reportWhenHostAnswers();
      // Hosting follows Do not disturb, also after a restart (a PC could be left closed with it off). Only once the
      // host's settings answer, since opening it again puts each device's "ask first" back
      if (self && Object.keys(cfg).length) syncHostingToDnd();
      const ts = await tailscale.status();
      const guests = running ? await apollo.guests().catch(() => []) : [];
      if (self && self.uuid && self.uuid !== hostUuidSeen) { hostUuidSeen = self.uuid; updateDiscord(); }
      if (self && self.uuid) hostName = os.hostname();
      const last = store.get('lastHost') || {};
      if (self && self.uuid && (last.uuid !== self.uuid || last.name !== hostName)) store.set('lastHost', { name: hostName, uuid: self.uuid });
      await service.reportPresence({
        name: hostName || os.hostname(),
        hostUuid: self ? self.uuid : (store.get('lastHost') || {}).uuid || '',
        port: Number(cfg.port) || library.DEFAULT_PORT,
        addrs: ts && ts.self.ip ? [ts.self.ip] : [],
        hosting: Boolean(self) && !isHostingOff(),
        busy: Boolean(self && self.busy),
        guests: guests.length,
        tunnel: hub.isConnected(),
        version: app.getVersion(),
        game: currentGame(),
        dnd: isDnd(),
        live: hub.isConnected(),
      });
      lastHostingSent = `${Boolean(self) && !isHostingOff() ? 'hosting' : 'not hosting'}${running && !self ? ' (host not answering yet)' : ''} at ${new Date().toLocaleTimeString()}`;
      // With the live link up, a change to friends arrives as a notice; without it, check now
      await serviceFriends(!hub.isConnected());
    }
    return true;
  } catch {
    return false; // offline for a moment; try again soon
  }
}

const PRESENCE_LIVE_MS = 5 * 60 * 1000; // live link up: changes are reported as they happen anyway
const PRESENCE_MS = 60 * 1000;
const PRESENCE_RETRY_MS = 30 * 1000;

/** ...regularly while signed in, so friends see this PC as online. */
async function reportPresence() {
  const ok = await presenceOnce();
  setTimeout(reportPresence, !ok ? PRESENCE_RETRY_MS : hub.isConnected() ? PRESENCE_LIVE_MS : PRESENCE_MS);
}

// ---- Live friends list: the service says when something about friends changed --------------------

let friendsChangedTimer = null;

/** A "friends-changed" notice: fetch the list once (several notices in a row count as one). */
function onFriendsChanged() {
  clearTimeout(friendsChangedTimer);
  friendsChangedTimer = setTimeout(async () => {
    await serviceFriends(true);
    notifyRenderer('friends:changed');
    if (store.get('friendAlerts')) checkFriendAlerts();
  }, 750);
}

ipcMain.handle('service:signIn', async (_e, way) => {
  const res = await service.signIn(String(way || ''));
  showWindow();
  friendsCache = { at: 0, data: null, error: '' };
  hub.restart();
  presenceOnce();
  settingsSync.sync().catch(() => {});
  return res;
});
ipcMain.handle('service:cancelSignIn', () => service.cancelSignIn());
ipcMain.handle('service:signedIn', () => service.signedIn()); // local only: lets the window open without waiting for the network
/** Drop everything that ran on this account's sign-in. */
async function leaveAccount() {
  tunnels.closeAll();
  webplay.stopAll();
  await hub.stop({ bye: true });
  friendsCache = { at: 0, data: null, error: '' };
  friendAddresses = new Map();
}
ipcMain.handle('service:signOut', async () => {
  await leaveAccount();
  await service.signOut();
  friendsCache = { at: 0, data: null, error: '' };
});
ipcMain.handle('service:signInMethods', () => service.signInMethods());
ipcMain.handle('service:account', () => service.account());
ipcMain.handle('service:linkAccount', (_e, provider) => service.linkAccount(String(provider)));
ipcMain.handle('service:linkState', (_e, session) => service.linkState(String(session)));
ipcMain.handle('service:unlinkAccount', async (_e, provider) => {
  const res = await service.unlinkAccount(String(provider));
  friendsCache.at = 0; // a Discord picture goes with it
  return res;
});
ipcMain.handle('service:setPassword', (_e, v) => service.setPassword({ password: String(v.password), current: String(v.current || '') }));
ipcMain.handle('service:newRecovery', (_e, password) => service.newRecovery(String(password)));
ipcMain.handle('service:deleteAccount', async (_e, v) => {
  await service.deleteAccount({ username: String(v.username), password: String(v.password || '') });
  await accountDeleted();
});

/**
 * Your account is gone (deleted here or on another device). Nobody it let in may come back: this PC unpairs your own
 * devices and your friends', and forgets who was who.
 */
async function accountDeleted() {
  const known = Object.entries(store.get('pairedDevices') || {}).filter(([, d]) => d && d.user).map(([uuid]) => uuid);
  service.forget();
  calls.shutdown();
  await arcade.shutdown().catch(() => {});
  await leaveAccount();
  store.set('removedDevices', []);
  store.set('accountGone', known);
  await unpairGone();
  notifyRenderer('friends:changed');
  notifyRenderer('host:changed');
}
/** Unpair what a deleted account let in. Kept in `accountGone` until the host has answered (it may be off now). */
async function unpairGone() {
  for (const uuid of store.get('accountGone') || []) {
    try { await unpairDevice(uuid); } catch { return; } // the host isn't running: watchGuests tries again
    store.set('accountGone', store.get('accountGone').filter((u) => u !== uuid));
  }
}
ipcMain.handle('service:signOutDevice', async (_e, d) => {
  await service.signOutDevice(d && d.web ? { web: true } : { device: Number(d && d.device) });
  friendsCache.at = 0;
});
ipcMain.handle('service:setUsername', async (_e, name) => {
  const username = await service.setUsername(name);
  friendsCache.at = 0;
  return username;
});
ipcMain.handle('service:request', async (_e, username) => {
  const res = await service.request(username);
  friendsCache.at = 0;
  return res;
});
ipcMain.handle('service:respond', async (_e, username, accept) => {
  const res = await service.respond(username, accept);
  friendsCache.at = 0;
  return res;
});
ipcMain.handle('service:remove', async (_e, username) => {
  await service.remove(username);
  friendsCache.at = 0;
});

ipcMain.handle('friends:setAlerts', (_e, on) => store.set('friendAlerts', Boolean(on)));
ipcMain.handle('friends:setShareGame', (_e, on) => {
  store.set('shareGame', Boolean(on));
  presenceOnce();
  updateDiscord();
});
ipcMain.handle('friends:setDiscordStatus', (_e, on) => {
  store.set('discordStatus', Boolean(on));
  discord.enable(Boolean(on), DISCORD_APP_ID);
  updateDiscord();
});
ipcMain.handle('friends:setNickname', async (_e, username, nickname) => {
  const res = await service.setNickname(username, String(nickname || '').trim());
  friendsCache.at = 0;
  return res.nickname;
});

// ---- Quick messages: short notes to friends who are online -----------------------------------
// The service only passes them on; the conversation is kept on this PC (last 50 per friend).

const MESSAGES_KEPT = 50;
let openChat = ''; // the friend whose conversation is on screen

function addMessage(username, entry) {
  const all = store.get('messages');
  all[username] = [...(all[username] || []), entry].slice(-MESSAGES_KEPT);
  store.set('messages', all);
}

/** A friend's name as this PC's user calls them. */
function friendLabel(username) {
  const f = ((friendsCache.data && friendsCache.data.friends) || []).find((x) => x.username === username);
  return (f && f.nickname) || username;
}

function onMessage(msg) {
  const from = String(msg.from || '');
  const text = String(msg.text || '').slice(0, 200);
  if (!from || !text) return;
  const entry = { mine: false, text, at: Number(msg.at) || Date.now() };
  addMessage(from, entry);
  const looking = openChat === from && mainWindow && mainWindow.isVisible() && mainWindow.isFocused();
  if (!looking) {
    const unread = store.get('unread');
    unread[from] = (unread[from] || 0) + 1;
    store.set('unread', unread);
    showBalloon(friendLabel(from), text, 'friends', from);
  }
  notifyRenderer('friends:message', { username: from, entry, looking });
}

ipcMain.handle('friends:sendMessage', async (_e, username, text) => {
  const clean = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!clean) throw new Error('Type a message first.');
  const res = await service.sendMessage(username, clean);
  const entry = { mine: true, text: clean, at: res.at || Date.now() };
  addMessage(username, entry);
  return entry;
});
ipcMain.handle('friends:messages', (_e, username) => {
  const unread = store.get('unread');
  if (unread[username]) {
    delete unread[username];
    store.set('unread', unread);
  }
  return store.get('messages')[username] || [];
});
// Profile pictures, as data URLs the window can show without loading anything from the internet.
// The key includes the picture's version, so a changed picture is fetched again.
const avatarCache = new Map(); // "username|version" -> { url: data URL ('' = couldn't load), at }
const AVATAR_RETRY_MS = 60 * 1000; // a picture that failed to load (no network yet, service busy) is tried again after this
async function avatarUrl(username, version) {
  const key = `${username}|${version}`;
  const had = avatarCache.get(key);
  if (!had || (!had.url && Date.now() - had.at > AVATAR_RETRY_MS)) {
    const pic = await service.avatar(String(username)).catch(() => null);
    avatarCache.set(key, { url: pic ? `data:${pic.type};base64,${pic.buf.toString('base64')}` : '', at: Date.now() });
    if (avatarCache.size > 200) avatarCache.delete(avatarCache.keys().next().value);
  }
  return avatarCache.get(key).url || null;
}
ipcMain.handle('friends:avatar', (_e, username, version) => avatarUrl(username, version));
ipcMain.handle('friends:chatOpen', (_e, username) => { openChat = String(username || ''); });

/** A friend's online, hosting PC from the friends list: { device, port, name, username }. */
async function friendPcByUuid(uuid) {
  const g = guestInfo();
  if (g && g.host.uuid === uuid) {
    return { device: g.host.device, port: g.host.port, name: g.host.name, username: g.host.user || '', guest: { token: guestToken(), link: ensureGuestLink() } };
  }
  return findPc(await serviceFriends(), service.username(), uuid);
}

/** Open a direct connection to a friend's (or your own other) PC; returns it as a host the Connect tab can use. */
ipcMain.handle('friends:connect', async (_e, uuid) => {
  const pc = await friendPcByUuid(uuid);
  if (!pc || !pc.device) throw new Error('That PC isn’t hosting any more.');
  const name = store.get('pcNames')[uuid] || pc.name;
  const address = await tunnels.connect({ hostUuid: uuid, device: pc.device, port: pc.port, name, guest: pc.guest });
  const apps = await moonlight.listApps(address);
  reachCache.set(uuid, { at: Date.now(), address, paired: Boolean(apps) });
  return {
    uuid, name, address, online: true, paired: Boolean(apps), moonshine: true, saved: false,
    tailnetUser: '', user: pc.username, direct: true, apps: withBoxArt(uuid, apps || []),
  };
});

// ---- "Join my game" invites through the friends service ----------------------------------------
const playInvitesOut = new Map(); // invite id -> { who, name, timer }: invites this PC sent, waiting for an answer
const playInvitesSeen = new Set(); // ids of invites this PC already showed

/** A friend's "join my game" came in over the live link. */
async function onPlayInvite(msg) {
  const id = String(msg.id || '');
  const from = msg.from || {};
  if (!id || !from.username || playInvitesSeen.has(id)) return;
  playInvitesSeen.add(id);
  if (playInvitesSeen.size > 200) playInvitesSeen.delete(playInvitesSeen.values().next().value);
  const app = String(msg.app || 'a game').slice(0, 80);
  const game = String(msg.game || '').slice(0, 80); // what they're playing, when their helper said so; `app` is what we stream
  const host = (store.get('pcNames')[String(msg.hostUuid || '')] || String(msg.host || 'their PC')).slice(0, 60); // the name you gave that PC, when you did
  const answer = (status) => service.answerPlayInvite({ device: from.device, id, status }).catch(() => {});
  if (isDnd()) {
    answer('declined');
    notifyRenderer('app:toast', `${from.username} invited you to play ${app}. Do not disturb answered “not now”.`);
    return;
  }
  const who = friendLabel(from.username);
  const choice = await prompts.ask({
    key: `play:${id}`,
    title: `${who} invites you to play`,
    details: [`${game || app} on ${host}`, `From your friend ${from.username}`],
    accept: 'Join',
    decline: 'Not now',
  });
  if (choice.cancelled) return;
  await answer(choice.ok ? 'joined' : 'declined');
  if (choice.ok) joinFriendGame(from.username, String(msg.hostUuid || ''), host, app).catch((err) => notifyRenderer('app:toast', err.message));
}

/** Join a friend's game from an invite: reach their PC (any way it can be reached), pair if needed, stream. */
async function joinFriendGame(username, hostUuid, hostName, appName) {
  if (streamProcess || streamStarting) throw new Error('End the stream you’re in first.');
  const data = await serviceFriends(true);
  const friend = ((data && data.friends) || []).find((f) => f.status === 'accepted' && f.username === username);
  const pc = friend && friend.pcs.find((p) => p.hostUuid === hostUuid && p.online && p.hosting);
  if (!pc) throw new Error(`${hostName} isn’t hosting any more.`);
  const name = store.get('pcNames')[hostUuid] || pc.name;
  reachCache.delete(hostUuid);
  let address = (await reachFriendPc(pc)).address;
  if (!address) {
    if (!(pc.tunnel && pc.device) || !hub.isConnected()) throw new Error(`Couldn’t reach ${name}.`);
    address = await tunnels.connect({ hostUuid, device: pc.device, port: pc.port, name });
  }
  const target = { uuid: hostUuid, name, address, moonshine: true };
  if (!(await moonlight.listApps(address))) {
    showWindow();
    const res = await pairWithAccountPc(target);
    notifyRenderer('pair:state', null);
    if (!res.ok) throw new Error(res.reason === 'cancelled' ? 'Joining cancelled.' : `Couldn’t pair with ${name}.`);
  }
  notifyRenderer('app:toast', `Joining ${name}. If they ask guests first, this waits for their yes.`);
  startStream(target, appName);
}

/** The friend answered an invite this PC sent. */
function onPlayAnswer(msg) {
  const out = playInvitesOut.get(String(msg.id || ''));
  if (!out) return;
  clearTimeout(out.timer);
  playInvitesOut.delete(String(msg.id));
  // Joining takes a moment after they say yes (reaching this PC, maybe pairing): count the window from then
  if (msg.status === 'joined') invitedUsers.set(out.who, Date.now() + INVITE_VALID_MS);
  notifyRenderer('app:toast', msg.status === 'joined' ? `${out.name} is joining.` : `${out.name} said not now.`);
}

// ---- Sharing one window with invited friends ------------------------------------------------------------
// While a window is shared everyone who connects sees only that window (the host program masks the rest, and keeps
// their mouse and keyboard on it). Invited friends' devices are also limited to the Desktop entry (controller only)
// for the share, and get their old settings back after.
let invShare = null; // { hwnd, title, appUuid, users: Set, started, hadGuest }

const windowShareBusy = () => Boolean(invShare);

/** A device that a window share or a party has limited for the time being; its own settings come back afterwards. */
const lentOut = (uuid) => Boolean(store.get('inviteShareSaved')[uuid] || (store.get('partyDevices') || {})[uuid]);

// What each invited device had before the share is kept on disk, so it gets it back even if Moonshine closes mid-share
async function limitInvitedDevices(clients) {
  for (const c of clients) {
    const who = (store.get('pairedDevices')[c.uuid] || {}).user;
    if (!who || !invShare.users.has(who) || store.get('inviteShareSaved')[c.uuid]) continue;
    const before = { perm: c.perm, only_app: c.only_app || '', require_approval: c.require_approval };
    store.set('inviteShareSaved', { ...store.get('inviteShareSaved'), [c.uuid]: before });
    await apollo.updateClient(c, { perm: (P.list | P.view | P.controller) >>> 0, only_app: invShare.appUuid, require_approval: false }).catch(() => {});
  }
}

/** Disconnect the devices a window share limited and give them their own settings back. */
async function restoreInvitedDevices() {
  if (!Object.keys(store.get('inviteShareSaved')).length) return;
  const clients = await apollo.listClients().catch(() => null);
  if (!clients) return; // the host isn't answering: tried again once it does
  for (const [uuid, before] of Object.entries(store.get('inviteShareSaved'))) {
    const c = clients.find((x) => x.uuid === uuid);
    if (c) {
      await apollo.disconnectClient(uuid).catch(() => {});
      if (!(await apollo.updateClient(c, before).then(() => true, () => false))) continue;
    }
    const left = { ...store.get('inviteShareSaved') };
    delete left[uuid];
    store.set('inviteShareSaved', left);
  }
}

async function endInviteShare(reason) {
  if (!invShare) return;
  invShare = null;
  await restoreInvitedDevices(); // guests are gone before the share is, so they never see the whole PC
  await apollo.setWindowShare(0).catch(() => {});
  if (reason) say(reason);
  notifyRenderer('host:changed');
}

async function inviteShareTick(clients, guests) {
  if (!invShare) return;
  const res = await apollo.windows().catch(() => null);
  if (!res) return;
  if (res.share !== invShare.hwnd || !(res.windows || []).some((w) => w.hwnd === invShare.hwnd)) {
    return endInviteShare('The shared window closed, so sharing stopped.');
  }
  await limitInvitedDevices(clients);
  const mine = guests.filter((g) => {
    const who = (store.get('pairedDevices')[g.uuid] || {}).user;
    return who && invShare.users.has(who);
  });
  const now = Date.now();
  if (mine.length) { invShare.hadGuest = true; return; }
  if (invShare.hadGuest) {
    await endInviteShare('Your friend left, so you’re sharing your whole PC again.'); // right away: nobody is left in the stream
  } else if (now - invShare.started > INVITE_VALID_MS + 60 * 1000) {
    await endInviteShare('Nobody joined, so window sharing stopped.');
  }
}

/** What is shared on its own right now (a window shared by invite, or an Arcade party's window), or null. */
function windowShareInfo() {
  if (invShare) return { title: invShare.title || 'one window', party: false };
  const party = arcade.hostedParty();
  return party && party.hwnd ? { title: party.appName, party: true } : null;
}

/** Back to sharing the whole PC: the window share ends (invited friends get their usual permissions back). */
async function shareWholePc() {
  if (invShare) await endInviteShare('');
  await arcade.stopWindowShare();
  hostGame = ''; // the next look fills in what's really running
  presenceOnce();
  notifyRenderer('host:changed');
}
ipcMain.handle('share:state', () => windowShareInfo());
ipcMain.handle('share:wholePc', () => shareWholePc());

/** Start (or add a friend to) sharing one window with invited friends. */
async function startInviteShare(hwnd, user) {
  if (arcade.hostedParty()) throw new Error('Close your Arcade party first: only one window can be shared at a time.');
  if (invShare && invShare.hwnd !== Number(hwnd)) throw new Error('You are already sharing another window. Stop that first.');
  const apps = await apollo.getApps();
  const desktop = (apps.apps || []).find((a) => /^desktop$/i.test(a.name));
  if (!desktop) throw new Error('This PC has no Desktop app entry to share a window with.');
  const win = ((await apollo.windows()).windows || []).find((w) => w.hwnd === Number(hwnd));
  if (!win) throw new Error('That window closed. Choose another.');
  if (apps.current_app !== desktop.uuid) await apollo.launchApp(desktop.uuid);
  await apollo.setWindowShare(win.hwnd);
  if (!invShare) invShare = { hwnd: win.hwnd, title: win.title, appUuid: desktop.uuid, users: new Set(), started: Date.now(), hadGuest: false };
  invShare.users.add(user);
  invShare.started = Date.now();
  return win.title;
}

/** Invite a friend to join a stream on this PC. */
/** `game`: a title to show on the friend's invite instead of the app name (a helper that knows what's being played). */
async function inviteFriend(pc, game = '', hwnd = 0) {
  if ((await apollo.serviceState()) !== 'running') throw new Error('Hosting isn’t on right now. Turn off Do not disturb, or wait a moment.');
  if (hwnd) {
    if (!pc.user) throw new Error('Sharing one window works with friends who have a Moonshine account.');
    game = await startInviteShare(hwnd, pc.user);
  }
  const cfg = await apollo.getConfig().catch(() => ({}));
  const apps = await apollo.getApps().catch(() => ({ apps: [] }));
  const list = apps.apps || [];
  const running = list.find((a) => a.uuid && a.uuid === apps.current_app);
  const desktop = list.find((a) => /^desktop$/i.test(a.name)) || list[0];
  // A friend whose device is limited to one app can only join that one, so the invite names it
  const users = store.get('pairedDevices');
  const limited = pc.user && (await apollo.listClients().catch(() => [])).find((c) => c.only_app && (users[c.uuid] || {}).user === pc.user);
  const limitedApp = limited && list.find((a) => a.uuid === limited.only_app);
  const app = (limitedApp || running || desktop || { name: 'Desktop' }).name;
  const name = os.hostname();
  const port = Number(cfg.port) || library.DEFAULT_PORT;
  // A friend with a Moonshine account: through the friends service, so it works over direct
  // connections and the relay too. An older Moonshine there, or no live link: the PC's own address.
  if (pc.user && hub.isConnected()) {
    try {
      const self = await library.serverInfo('127.0.0.1', port);
      if (!self) throw new Error('Hosting isn’t on right now. Turn off Do not disturb, or wait a moment.');
      const id = crypto.randomBytes(12).toString('hex');
      await service.sendPlayInvite({ username: pc.user, id, hostUuid: self.uuid, app, game, host: name });
      invitedUsers.set(pc.user, Date.now() + INVITE_VALID_MS);
      playInvitesOut.set(id, { who: pc.user, name: pc.name, timer: setTimeout(() => {
        playInvitesOut.delete(id);
        notifyRenderer('app:toast', `No answer from ${pc.name}.`);
      }, 2 * 60 * 1000) });
      return { app };
    } catch (err) {
      if (!pc.address || pc.direct || /Hosting isn’t on/.test(err.message)) throw err;
      // otherwise: fall back to their address below
    }
  }
  let id;
  try {
    id = await invite.sendInvite(pc.address, { name, app, port });
  } catch (err) {
    throw new Error({
      closed: `Moonshine isn’t open on ${pc.name}, so nobody would see the invite.`,
      old: `${pc.name} needs a newer Moonshine to get invites.`,
      busy: `${pc.name} has too many invites waiting. Try again in a minute.`,
    }[err.reason] || `Couldn’t reach ${pc.name}.`);
  }
  invitedFriends.set(pc.address.replace(/^\[|\](:\d+)?$/g, '').replace(/^([^:\]]+):\d+$/, '$1'), Date.now() + INVITE_VALID_MS);
  invite.waitForInvite(pc.address, id).then((status) => {
    notifyRenderer('app:toast', {
      joined: `${pc.name} is joining.`,
      declined: `${pc.name} said not now.`,
      timeout: `No answer from ${pc.name}.`,
    }[status] || `No answer from ${pc.name}.`);
  });
  return { app };
}
ipcMain.handle('friends:invite', async (_e, pc, hwnd) => {
  try {
    return await inviteFriend(pc, '', Number(hwnd) || 0);
  } catch (err) {
    if (invShare && invShare.users.size === 0) await endInviteShare('');
    throw err;
  }
});
async function shareableWindows() {
  if ((await apollo.serviceState().catch(() => '')) !== 'running') throw new Error('Hosting isn’t on right now. Turn off Do not disturb, or wait a moment.');
  return (await apollo.windows()).windows || [];
}
ipcMain.handle('windows:list', shareableWindows);
// The picker: every window that can be shared, with a small live picture and its icon (asked again every moment)
ipcMain.handle('windows:previews', async () => {
  const [list, shots] = await Promise.all([
    shareableWindows(),
    desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 480, height: 270 }, fetchWindowIcons: true }).catch(() => []),
  ]);
  const byHwnd = new Map(shots.map((s) => [Number(s.id.split(':')[1]), s]));
  return list.map((w) => {
    const s = byHwnd.get(w.hwnd);
    const jpeg = (img) => (img && !img.isEmpty() ? 'data:image/jpeg;base64,' + img.toJPEG(60).toString('base64') : '');
    return { ...w, thumb: s ? jpeg(s.thumbnail) : '', icon: s && s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : '' };
  });
});

const INVITE_MAX_FRIENDS = 4;

/** A message that shows even when Moonshine's window is hidden in the tray. */
function say(text) {
  if (mainWindow && mainWindow.isVisible()) notifyRenderer('app:toast', text);
  else showBalloon('Moonshine', text);
}

/** Accepted friends matching these usernames or nicknames (any case): { picked, missing }. */
async function matchFriends(names) {
  const data = await serviceFriends(true);
  const accepted = ((data && data.friends) || []).filter((f) => f.status === 'accepted');
  const picked = [];
  for (const name of names.slice(0, INVITE_MAX_FRIENDS)) {
    const f = accepted.find((x) => [x.username, x.nickname].some((n) => n && n.toLowerCase() === name.toLowerCase()));
    if (!f) return { picked, missing: name };
    if (!picked.includes(f)) picked.push(f);
  }
  return { picked, missing: '' };
}

const HOST_START_WAIT_MS = 45 * 1000;

/**
 * Make sure this PC is hosting: turn it back on, and start the host service if it's stopped (Windows asks
 * for permission, since starting a service needs admin). Returns '' or what went wrong.
 */
async function ensureHosting() {
  syncHostingToDnd();
  const state = await apollo.serviceState();
  if (state === 'not-installed') return 'Moonshine’s host isn’t installed on this PC.';
  if (state !== 'running') {
    try {
      if (!(await apollo.setServiceQuiet(true))) await apollo.setService(true);
    } catch {
      return 'Hosting didn’t start. Windows asks for permission to start it; allow that and try again.';
    }
  }
  // The service is up a moment before its settings answer
  for (const end = Date.now() + HOST_START_WAIT_MS; Date.now() < end; await new Promise((r) => setTimeout(r, 1000))) {
    if ((await apollo.serviceState()) === 'running' && (await apollo.getConfig().catch(() => null))) {
      await apollo.ensureDesktopApp().catch(() => {}); // friends need it
      limitFriendDevices().catch(() => {}); // people without "Allow launching apps" get only the whole PC
      return '';
    }
  }
  return 'Hosting didn’t start in time. Open Moonshine and try again.';
}

/**
 * Invite friends to join this PC's stream, starting hosting first if it's off. `game` is the title their
 * invite shows. Returns { ok, invited: [names], error }; ok if anyone was invited.
 */
async function inviteFriends(friends, game = '') {
  const notHosting = await ensureHosting();
  if (notHosting) return { ok: false, invited: [], error: notHosting };
  // Moonshine may have just been started for this, before its link to the friends service is up
  if (!(await hub.whenConnected(15000))) return { ok: false, invited: [], error: 'Moonshine can’t reach the friends service right now.' };
  const invited = [];
  let error = '';
  for (const f of friends) {
    const name = friendLabel(f.username);
    try {
      await inviteFriend({ user: f.username, name }, game);
      invited.push(name);
    } catch (err) {
      error = err.message;
      if (/Hosting isn’t on/.test(error)) break; // the same for everyone
    }
  }
  return { ok: invited.length > 0, invited, error };
}

const inviteSummary = (r) => [r.invited.length ? `Invited ${r.invited.join(', ')}.` : '', r.error].filter(Boolean).join(' ');

/**
 * moonshine://stream?friend=a,b : invite those friends to join this PC's stream. Any web page can open
 * a link like this, so it always asks first. No friend named: open the Connect tab to choose.
 */
async function streamLink(names) {
  if (!names.length) {
    showWindow();
    notifyRenderer('app:selectTab', 'friends');
    say('Choose a friend to invite to your stream.');
    return;
  }
  const { picked, missing } = await matchFriends(names);
  if (missing) return say(`${missing} isn’t in your friends list.`);
  const labels = picked.map((f) => friendLabel(f.username));
  const choice = await prompts.ask({
    key: 'stream-link',
    title: 'Start streaming?',
    details: [`Invite ${labels.join(', ')} to join this PC`, 'A link or button asked for this'],
    accept: 'Start',
    decline: 'Cancel',
  });
  if (choice.cancelled || !choice.ok) return;
  say(inviteSummary(await inviteFriends(picked)));
}

// The local API for helpers on this PC (the Steam button). The token in the file is the permission, so
// unlike a link it doesn't ask again: the helper's own popup is where the user chose. See docs/stream-link.md.
const LOCAL_API_FILE = () => path.join(app.getPath('userData'), 'local-api.json');
let stopLocalApi = null;

function startLocalApi() {
  stopLocalApi = localApi.start(LOCAL_API_FILE(), {
    'GET /friends': async () => {
      if (!service.signedIn()) return { signedIn: false, hosting: false, friends: [] };
      const data = await serviceFriends();
      const friends = ((data && data.friends) || []).filter((f) => f.status === 'accepted').map((f) => ({
        username: f.username, nickname: f.nickname || '', name: friendLabel(f.username), online: Boolean(f.online),
      }));
      return { signedIn: true, hosting: (await apollo.serviceState()) === 'running', friends };
    },
    'POST /invite': async (body) => {
      const names = (Array.isArray(body.friends) ? body.friends : []).map((n) => String(n).trim()).filter(Boolean);
      if (!names.length) return { ok: false, invited: [], error: 'Choose at least one friend.' };
      if (!service.signedIn()) return { ok: false, invited: [], error: 'Sign in to Moonshine first.' };
      const { picked, missing } = await matchFriends(names);
      if (missing) return { ok: false, invited: [], error: `${missing} isn’t in your friends list.` };
      const game = String(body.game || '').replace(/\s+/g, ' ').trim().slice(0, 80);
      const result = await inviteFriends(picked, game);
      say(inviteSummary(result)); // also in Moonshine, for anyone not looking at the helper
      return result;
    },
  });
}

// ---- Friend alerts: a notification when a friend comes online or starts hosting --------------

const ALERT_EVERY_MS = 30 * 1000;
const ALERT_SEARCH_EVERY_MS = 5 * 60 * 1000;
const ALERT_QUIET_MS = 15 * 60 * 1000; // per PC and kind
let friendSeen = null; // pc uuid -> { online, guests }
let requestsSeen = null; // usernames with a friend request waiting
const lastAlert = new Map();
let lastAlertSearch = 0;

function alertFriend(key, title, content) {
  if (Date.now() - (lastAlert.get(key) || 0) < ALERT_QUIET_MS) return;
  lastAlert.set(key, Date.now());
  showBalloon(title, content, 'friends');
}

let balloonTab = null; // the tab a click on the current balloon opens (null: just the window)
let balloonChat = ''; // and the conversation, for a message
function showBalloon(title, content, tab = null, chat = '') {
  if (!tray || isDnd()) return;
  balloonTab = tab;
  balloonChat = chat;
  tray.displayBalloon({ title, content, icon, respectQuietTime: true });
}

async function watchFriends() {
  await checkFriendAlerts();
  setTimeout(watchFriends, ALERT_EVERY_MS);
}

let alertCheck = null;
function checkFriendAlerts() {
  if (!alertCheck) alertCheck = checkFriendAlertsNow().finally(() => { alertCheck = null; });
  return alertCheck;
}

async function checkFriendAlertsNow() {
  try {
    if (store.get('friendAlerts')) {
      let res = await friendsStatus(Date.now() - lastAlertSearch > ALERT_SEARCH_EVERY_MS);
      if (res.unseen) res = await friendsStatus(true);
      if (Date.now() - lastAlertSearch > ALERT_SEARCH_EVERY_MS || res.unseen) lastAlertSearch = Date.now();
      const friends = res.pcs.filter((pc) => pc.user && pc.user !== res.me);
      const now = new Map(friends.map((pc) => [pc.uuid, { online: pc.online, busy: Boolean(pc.busy) }]));
      if (friendSeen) {
        for (const pc of friends) {
          const before = friendSeen.get(pc.uuid) || { online: false, busy: false };
          const who = pc.account ? friendLabel(pc.user) : pc.user.replace(/@.*$/, '');
          const game = pc.game && !/^desktop$/i.test(pc.game) ? pc.game : '';
          if (pc.online && !before.online) {
            alertFriend(`online:${pc.uuid}`, `${who} is online`, pc.busy ? `${pc.name} is streaming ${game || 'a game'}.` : `${pc.name} is free.`);
          } else if (pc.online && pc.busy && !before.busy) {
            // A game started streaming on their PC. Who else joins it later isn't worth a notification.
            alertFriend(`streaming:${pc.uuid}`, `${who} started streaming`, `${game || 'A game'} is running on ${pc.name}. Open Moonshine to ask to join.`);
          }
        }
      }
      friendSeen = now;
      const incoming = (res.service && res.service.requests || []).filter((r) => r.status === 'incoming');
      for (const r of incoming) {
        if (requestsSeen && !requestsSeen.has(r.username)) {
          alertFriend(`request:${r.username}`, `${r.username} wants to be friends`, 'Open Moonshine’s Friends tab to accept.');
        }
      }
      requestsSeen = new Set(incoming.map((r) => r.username));
    } else {
      friendSeen = null;
    }
  } catch {
    // Tailscale or the network is having a moment; try again next round
  }
}
ipcMain.handle('connect:rename', (_e, uuid, name) => renamePc(uuid, String(name || '').trim().slice(0, 60)));

ipcMain.handle('connect:remove', async (_e, host) => {
  if (streamProcess || pairProcess) throw new Error('Wait until streaming or pairing has finished.');
  await library.removeSavedHost(host.uuid);
  store.set('recentHosts', store.get('recentHosts').filter((h) => h.address !== host.address && h.name !== host.name));
  refreshTray();
});

ipcMain.handle('connect:cancelPair', () => {
  if (pairProcess) {
    const child = pairProcess;
    pairProcess = null;
    child.kill();
  }
});

// Games Moonlight hasn't shown yet have no picture here: ask the PC for them (once per game), then tell the window
const artTried = new Set(); // "host uuid:app id"
ipcMain.handle('connect:fetchArt', async (_e, host) => {
  const todo = (host.apps || []).filter((a) => !a.boxArt && !artTried.has(`${host.uuid}:${a.id}`));
  if (!todo.length) return;
  for (const a of todo) artTried.add(`${host.uuid}:${a.id}`);
  try {
    const address = await tunnels.ensureFor(host.address);
    const saved = await files.fetchBoxArt({ uuid: host.uuid, name: host.name, address }, todo, path.join(BOX_ART_DIR, host.uuid));
    if (saved) notifyRenderer('apps:art', { uuid: host.uuid, apps: withBoxArt(host.uuid, host.apps) });
  } catch {
    // the letters stay
  }
});
ipcMain.handle('connect:apps', async (_e, host) => withBoxArt(host.uuid, (await moonlight.listApps(await tunnels.ensureFor(host.address))) || []));

ipcMain.handle('connect:stream', (_e, host, appName) => startStream(host, appName));

ipcMain.handle('connect:endStream', () => endStream());

function endStream() {
  endedByUser = true;
  if (!streamProcess) {
    // Waiting to reconnect: stop trying
    if (reconnectFor || reconnectTimer) {
      stopReconnecting();
      notifyRenderer('stream:state', { active: false, error: null });
    }
    return;
  }
  // Ask the player to close first, so it ends the stream properly and writes its statistics;
  // force it only if it hasn't gone after a few seconds.
  const child = streamProcess;
  execFile('taskkill.exe', ['/PID', String(child.pid)], { windowsHide: true }, () => {});
  setTimeout(() => {
    if (streamProcess === child) execFile('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
  }, 4000);
}

ipcMain.handle('connect:quitApp', async (_e, host) => moonlight.quitApp(await tunnels.ensureFor(host.address)));

ipcMain.handle('settings:get', () => {
  const { screen } = require('electron');
  const display = screen.getPrimaryDisplay();
  return {
    settings: streamSettings.get(),
    nativeResolution: `${Math.round(display.size.width * display.scaleFactor)}x${Math.round(display.size.height * display.scaleFactor)}`,
  };
});

ipcMain.handle('settings:set', (_e, settings) => streamSettings.set(settings));

// Per-PC stream settings: what one PC overrides, saved and read by the PC's key (uuid, or address)
ipcMain.handle('settings:getForHost', (_e, key) => {
  const o = streamSettings.overridesFor(String(key));
  return { settings: { ...streamSettings.get(), ...(o ? o.values : {}) }, overridden: o ? Object.keys(o.values) : [] };
});
ipcMain.handle('settings:setForHost', (_e, key, name, settings) => streamSettings.setFor(String(key), String(name || ''), settings || {}));
ipcMain.handle('settings:resetForHost', (_e, key, field) => streamSettings.resetFor(String(key), field ? String(field) : ''));
ipcMain.handle('settings:hostsWithOverrides', () => {
  const all = store.get('hostStreamSettings') || {};
  return Object.entries(all).map(([key, o]) => ({ key, name: o.name || key }));
});

// ---- Speed test: a suggested stream bitrate (download) and host upload limit (upload) ------------
let speedTesting = false;
ipcMain.handle('speed:test', async (_e, kind) => {
  if (speedTesting) throw new Error('A speed test is already running.');
  speedTesting = true;
  try {
    const onProgress = (mbps) => notifyRenderer('speed:progress', { kind, mbps });
    if (kind === 'upload') {
      const mbps = await speedtest.upload({ onProgress });
      return { mbps, recommended: speedtest.recommendUploadLimit(mbps) };
    }
    const mbps = await speedtest.download({ onProgress });
    return { mbps, recommended: speedtest.recommendBitrate(mbps) };
  } catch (err) {
    throw new Error(`The speed test didn’t work: ${err.message}. Check the internet connection and try again.`);
  } finally {
    speedTesting = false;
  }
});

// ---- One-time invite links ------------------------------------------------------------------------
// Host: the first row of the Connect list is this PC; its "Copy invite link" button makes a link
// (lib/friends-service.js createInvite) that works once. Whoever opens it gets a guest login (no
// account, no friends) that may reach this PC only. Clicking Copy was the permission, so the guest
// pairs and streams without a popup (promptForOffer / promptForStream), with the join notice and its
// Kick button still shown. The invite ends when the guest has been gone a couple of minutes, when it
// is kicked or revoked, or after a while if they never stream.
// Guest: opening moonshine://join/<secret> redeems the link; the host PC then shows up in the list.

const INVITE_GRACE_MS = 2 * 60 * 1000; // a guest who stopped streaming can come back (auto-reconnect) this long
const INVITE_NO_STREAM_MS = 10 * 60 * 1000; // a link used but never streamed from
const hostInvites = () => ({ ...(store.get('invites') || {}) });

function saveInvites(all) {
  store.set('invites', all);
  notifyRenderer('invites:changed');
}

/** Still valid on this PC: made here, used by a guest, not ended. */
function inviteLive(id) {
  const rec = hostInvites()[id];
  return Boolean(rec && rec.status === 'claimed');
}

/** May this guest device connect? Checked on every offer, against this PC's own list. */
function inviteAllowed(id, guestDevice) {
  const rec = hostInvites()[id];
  return Boolean(rec && rec.status === 'claimed' && rec.guestDevice === guestDevice);
}

function inviteForDevice(uuid) {
  return Object.values(hostInvites()).find((r) => r.guestUuid === uuid) || null;
}

function attachInviteDevice(id, uuid) {
  const all = hostInvites();
  if (!all[id]) return;
  all[id] = { ...all[id], guestUuid: uuid };
  saveInvites(all);
}

function inviteList() {
  return Object.values(hostInvites()).sort((a, b) => b.at - a.at).map((r) => ({
    id: r.id, status: r.status, expires: r.expires, guest: r.guestName || '',
    streaming: Boolean(r.hadStream && !r.idleSince),
  }));
}

async function createInviteLink() {
  if (!service.signedIn()) throw new Error('Sign in to Moonshine first (the Friends tab): invite links need it.');
  if ((await apollo.serviceState()) !== 'running') throw new Error('Hosting isn’t on right now. Turn off Do not disturb, or wait a moment.');
  const made = await service.createInvite();
  const all = hostInvites();
  all[made.id] = { id: made.id, url: made.url, expires: made.expires, status: 'open', at: Date.now() };
  saveInvites(all);
  return made;
}

function onInviteClaimed(msg) {
  const all = hostInvites();
  const rec = all[msg.invite];
  if (!rec) return;
  all[msg.invite] = { ...rec, status: 'claimed', url: '', guestName: msg.guestName || 'Guest', guestDevice: msg.guestDevice, claimedAt: Date.now() };
  saveInvites(all);
  notifyRenderer('app:toast', `${msg.guestName || 'Someone'} opened your invite link.`);
}

/** End an invite: the guest is unpaired and disconnected, and the link stops working. */
async function endInvite(id, reason, { tell = true } = {}) {
  const all = hostInvites();
  const rec = all[id];
  if (!rec) return;
  delete all[id];
  saveInvites(all);
  if (tell) await service.revokeInvite(id).catch(() => {});
  if (rec.guestUuid) {
    markKicked(rec.guestUuid);
    await apollo.disconnectClient(rec.guestUuid).catch(() => {});
    await apollo.unpair(rec.guestUuid).catch(() => {});
    const users = { ...store.get('pairedDevices') };
    delete users[rec.guestUuid];
    store.set('pairedDevices', users);
    notifyRenderer('host:changed');
  }
  if (reason === 'left' || reason === 'guest-left') notifyRenderer('app:toast', `${rec.guestName || 'Your guest'} left. The invite link is finished.`);
}

/** Every 2 seconds, with who is streaming: end invites whose guest has gone. */
async function inviteTick(streamingNow) {
  const all = hostInvites();
  const t = Date.now();
  let changed = false;
  for (const rec of Object.values(all)) {
    if (rec.status !== 'claimed') {
      if (rec.expires < t) { delete all[rec.id]; changed = true; }
      continue;
    }
    if (rec.guestUuid && streamingNow.has(rec.guestUuid)) {
      if (!rec.hadStream || rec.idleSince) { all[rec.id] = { ...rec, hadStream: true, idleSince: 0 }; changed = true; }
    } else if (rec.hadStream) {
      if (!rec.idleSince) { all[rec.id] = { ...rec, idleSince: t }; changed = true; } else if (t - rec.idleSince > INVITE_GRACE_MS) { await endInvite(rec.id, 'left'); }
    } else if (t - (rec.claimedAt || rec.at) > INVITE_NO_STREAM_MS) {
      await endInvite(rec.id, 'unused');
    }
  }
  if (changed) saveInvites(all);
}

/** After a restart or reconnect: forget links the service has dropped (expired), and learn ones used meanwhile. */
async function syncInvites() {
  if (!service.signedIn() || !Object.keys(hostInvites()).length) return;
  const { invites } = await service.listInvites();
  const live = new Map(invites.map((i) => [i.id, i]));
  for (const rec of Object.values(hostInvites())) {
    const s = live.get(rec.id);
    if (!s) await endInvite(rec.id, 'expired', { tell: false });
    else if (s.status === 'claimed' && rec.status === 'open') onInviteClaimed({ invite: rec.id, guestName: s.guest, guestDevice: s.guestDevice });
  }
}

ipcMain.handle('invites:create', async () => {
  const made = await createInviteLink();
  clipboard.writeText(made.url);
  return { id: made.id };
});
ipcMain.handle('invites:copy', (_e, id) => {
  const rec = hostInvites()[id];
  if (!rec || rec.status !== 'open') throw new Error('That link was already used.');
  clipboard.writeText(rec.url);
});
ipcMain.handle('invites:revoke', (_e, id) => endInvite(Number(id), 'revoked'));

// ---- Arcade parties (lib/arcade.js) ----------------------------------------------------------------
ipcMain.handle('arcade:state', () => arcade.state());
ipcMain.handle('arcade:list', () => arcade.parties());
ipcMain.handle('arcade:open', (_e, opts) => arcade.open(opts || {}));
ipcMain.handle('arcade:close', () => arcade.close());
ipcMain.handle('arcade:changeWindow', (_e, hwnd) => arcade.changeWindow(hwnd));
ipcMain.handle('arcade:answer', (_e, user, allow) => arcade.answer(user, allow));
ipcMain.handle('arcade:kick', (_e, user, block) => arcade.kick(user, block));
ipcMain.handle('arcade:mute', (_e, user, muted) => arcade.mute(user, muted));
ipcMain.handle('arcade:join', (_e, sel) => arcade.join(sel || {}));
ipcMain.handle('arcade:leave', () => arcade.leave());
ipcMain.handle('arcade:play', () => arcade.play());
ipcMain.handle('arcade:report', (_e, user, reason) => arcade.report(user, reason));
ipcMain.handle('arcade:say', (_e, text) => arcade.say(text));

// ---- Guest: joined by an invite link ----------------------------------------------------------

let guestLink = null;

function guestToken() {
  try { return store.getSecret('guestToken'); } catch { return ''; }
}

function guestInfo() {
  const g = store.get('guestInvite');
  return g && g.host && guestToken() ? g : null;
}

/** The guest's own live link to the service (it has no account, only this login). */
function ensureGuestLink() {
  if (!guestInfo()) return null;
  if (!guestLink) {
    guestLink = hub.createLink(async () => {
      try {
        return await service.hubTicket(guestToken());
      } catch (err) {
        if (err.status === 401) leaveInvite('ended'); // the invite ended while this PC was off
        throw err;
      }
    }, () => Boolean(guestInfo()));
    guestLink.events.on('message', (m) => {
      if (m.type === 'invite-ended') leaveInvite(m.reason || 'ended');
    });
    guestLink.start();
  }
  return guestLink;
}

/** The invited-to PC as a row for the Connect list. */
function guestPc() {
  const g = guestInfo();
  if (!g) return null;
  const link = ensureGuestLink();
  const known = reachCache.get(g.host.uuid);
  return {
    uuid: g.host.uuid, name: g.host.name, ownName: g.host.name, user: 'invite', hostUser: g.host.user || '',
    account: true, guest: true, invite: g.invite, address: '', paired: Boolean(known && known.paired), moonshine: true, saved: false,
    online: true, reachable: false, direct: tunnels.isTunnelAddress((known || {}).address || ''),
    canConnectDirectly: Boolean(link && link.isConnected()), busy: false, guests: 0, game: '', version: '',
    everPaired: Boolean(store.get('friendPcsPaired')[g.host.uuid]), pairing: (autoPairs.get(g.host.uuid) || {}).state === 'pairing',
  };
}

async function leaveInvite(reason = 'left') {
  const g = guestInfo();
  if (!g) return;
  const token = guestToken();
  store.set('guestInvite', null);
  store.setSecret('guestToken', '');
  if (guestLink) { guestLink.stop(); guestLink = null; }
  if (reason === 'left') await service.endInvite(g.invite, token).catch(() => {});
  const address = tunnels.openAddress(g.host.uuid);
  if (streamProcess && address && streamAddress === address) {
    endedByUser = true;
    execFile('taskkill.exe', ['/PID', String(streamProcess.pid), '/T', '/F'], { windowsHide: true }, () => {});
  }
  tunnels.closeFor(g.host.uuid);
  reachCache.delete(g.host.uuid);
  autoPairs.delete(g.host.uuid);
  const paired = { ...store.get('friendPcsPaired') };
  delete paired[g.host.uuid];
  store.set('friendPcsPaired', paired);
  await library.removeSavedHost(g.host.uuid).catch(() => {});
  friendsCache = { ...friendsCache, at: 0 };
  notifyRenderer('friends:changed');
  if (reason !== 'left') {
    notifyRenderer('app:toast', reason === 'expired' ? 'That invite link ran out.' : reason === 'revoked' ? `${g.host.name} removed you from their stream.` : `Your invite to ${g.host.name} has ended.`);
  }
}

/** Someone opened an invite link (moonshine://join/<secret>): use it up and show the PC in the list. */
async function acceptInviteLink(secret) {
  showWindow();
  try {
    if (guestInfo()) await leaveInvite('left'); // a new link replaces the old invite
    const res = await service.redeemInvite(secret, os.hostname());
    store.setSecret('guestToken', res.token);
    store.set('guestInvite', { invite: res.invite, host: res.host });
    ensureGuestLink();
    friendsCache = { ...friendsCache, at: 0 };
    notifyRenderer('app:selectTab', 'friends');
    notifyRenderer('friends:changed');
    notifyRenderer('app:toast', `You’re invited to play on ${res.host.name}. Moonshine is connecting to it.`);
  } catch (err) {
    notifyRenderer('app:toast', err.status === 410 ? err.message : `Couldn’t use that invite link: ${err.message}`);
  }
}

const INVITE_URL = /^moonshine:\/\/join\/([A-Za-z0-9_-]{20,64})\/?$/i;

// Links that need no window: a stream link, and moonshine://background, which only makes sure Moonshine is
// running (helpers such as the Steam button open it before using the local API).
const opensQuietly = (argv) => (argv || []).some((a) => /^moonshine:\/\/(stream|background|play)(?:[/?]|$)/i.test(String(a).trim()) || /^discord-\d+:/i.test(String(a).trim()));

/** A link click starts Moonshine (or reaches the one running) with the address as an argument. */
function handleInviteArgs(argv) {
  for (const a of argv || []) {
    const arg = String(a).trim();
    const m = INVITE_URL.exec(arg);
    if (m) { acceptInviteLink(m[1]); return; }
    let url;
    try { url = new URL(arg); } catch { continue; }
    if (url.protocol === 'moonshine:' && url.hostname === 'play') {
      offerJoin(url.searchParams.get('h') || '', url.searchParams.get('u') || '', (url.searchParams.get('a') || '').slice(0, 100)).catch((err) => say(err.message));
      return;
    }
    if (url.protocol === 'moonshine:' && url.hostname === 'party') {
      const code = (url.searchParams.get('c') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);
      if (code) {
        showWindow();
        notifyRenderer('app:selectTab', 'arcade');
        notifyRenderer('arcade:code', code);
        say('Press Join in the Arcade tab to enter the party.');
      }
      return;
    }
    if (url.protocol === 'moonshine:' && url.hostname === 'stream') {
      const names = (url.searchParams.get('friend') || '').split(',').map((s) => s.trim()).filter(Boolean);
      streamLink(names).catch((err) => say(err.message));
      return;
    }
  }
}

function startInvites() {
  if (app.isPackaged) {
    app.setAsDefaultProtocolClient('moonshine');
    // Discord starts this when someone presses Join on a profile and Moonshine isn't running yet
    app.setAsDefaultProtocolClient(`discord-${DISCORD_APP_ID}`);
  }
  discord.enable(store.get('discordStatus'), DISCORD_APP_ID);
  ensureGuestLink();
  setTimeout(() => handleInviteArgs(process.argv), 1500); // after the window has loaded, so its messages show
}

ipcMain.handle('invites:leave', () => leaveInvite('left'));

// ---- App lifecycle -------------------------------------------------------------

app.on('second-instance', (_e, argv) => {
  if (!opensQuietly(argv)) showWindow();
  handleInviteArgs(argv);
});

app.whenReady().then(() => {
  if (!primary) return;
  // Moonshine is dark, so Windows' own dialogs and menus it opens are too.
  nativeTheme.themeSource = 'dark';

  protocol.handle('boxart', (request) => {
    const { hostname, pathname } = new URL(request.url);
    const file = path.join(BOX_ART_DIR, hostname.toUpperCase(), `${pathname.replace(/\D/g, '')}.png`);
    return net.fetch(pathToFileURL(file).toString());
  });

  setTimeout(() => findHosts().catch(() => {}), 2000); // so the Friends tab already has its answer when it is first opened

  tray = new Tray(icon);
  tray.setToolTip('Moonshine');
  tray.on('click', showWindow);
  tray.on('right-click', (_e, bounds) => trayMenu.show(bounds)); // the themed menu (lib/traymenu.js), not a native one
  tray.on('balloon-click', () => {
    showWindow();
    if (balloonTab) notifyRenderer('app:selectTab', balloonTab);
    if (balloonChat) notifyRenderer('friends:openChat', balloonChat);
  });
  refreshTray();

  const hidden = process.argv.includes('--hidden') || opensQuietly(process.argv);
  if (hidden) createWindow();
  else showWindow();
  if (hidden) mainWindow.hide();

  updater.events.on('state', (s) => {
    notifyRenderer('update:state', s);
    if (['available', 'downloading', 'ready', 'current'].includes(s.status)) refreshTray();
    if (s.status === 'available' && store.get('updateNotified') !== s.version) {
      store.set('updateNotified', s.version);
      showBalloon(`Moonshine ${s.version} is available`, 'Open Moonshine and choose Update now. It takes about a minute.');
    }
  });
  updater.init({ version: app.getVersion(), fetch: (url, opts) => net.fetch(url, opts), every: () => UPDATE_EVERY_MS[store.get('updateEvery')] ?? UPDATE_EVERY_MS.day });
  const updated = (process.argv.find((a) => a.startsWith('--updated=')) || '').slice('--updated='.length);
  if (updated) {
    const message = {
      done: `Moonshine is updated to ${app.getVersion()}.`,
      declined: 'The update wasn’t installed. You can try again from the sidebar.',
      failed: 'The update didn’t install. Try again from the sidebar, or download it from GitHub.',
    }[updated];
    if (message) mainWindow.webContents.once('did-finish-load', () => notifyRenderer('app:toast', message));
  }

  arcade.init({ P, say, windowShareBusy, apollo, hub, store, tunnels, moonlight, notifyRenderer, showWindow, reachCache, pairWith: (t, o) => pairWith(t, o), startStream: (t, a) => startStream(t, a) });
  calls.init({
    service, prompts, store, notifyRenderer, arcade, isDnd,
    toast: (text) => notifyRenderer('app:toast', text),
    missed: (from, why) => {
      notifyRenderer('app:toast', `Missed call from ${from}.${why ? ` ${why}` : ''}`);
      if (mainWindow && !mainWindow.isVisible()) showBalloon('Missed call', `${from} called you.`);
    },
  });
  partyBar.init({ arcade, isStreaming: () => Boolean(streamProcess) });
  settingsSync.start();
  webplay.init({
    apollo, store, arcade, P, newDevicePerm, markKnown, rememberUser, inviteAllowed, attachInviteDevice, isHostingOff, notifyRenderer,
    pcName: () => hostName || os.hostname(),
  });
  streamButton.init({
    calls, store,
    isStreaming: () => Boolean(streamProcess),
    mainHidden: () => !mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible() || mainWindow.isMinimized(),
    info: () => ({ host: streamHost, app: streamApp, volume: volumeFor(streamVolumeKey), monitors: streamMonitors, ...streamControl }),
    nextMonitor: () => { monitorPresses += 1; writeStreamControl(); },
    setControl: (name, on) => { if (name in streamControl) { streamControl[name] = Boolean(on); if (name === 'immersive') streamSettings.set({ immersive: Boolean(on) }); writeStreamControl(); } },
    log: (line) => playerLogAdd(`Button: ${line}`),
    setBoost: (v) => { const value = setVolume(streamVolumeKey, v); notifyRenderer('stream:volume', { key: streamVolumeKey, value }); return value; },
    callable: () => ((friendsCache.data && friendsCache.data.friends) || []).filter((f) => f.status === 'accepted' && f.online && f.canCall)
      .map((f) => ({ username: f.username, nickname: f.nickname || '', avatar: f.avatar || '' })),
    avatar: avatarUrl,
    openMoonshine: () => showWindow(),
    endStream: () => endStream(),
  });
  // The host runs only while Moonshine is open, so start it now. If hosting was turned off it still starts (closed to everyone),
  // so the Devices and Applications pages work. Right after an update it can take a moment to be ready, so try a few times.
  wakeHost(8);
  watchGuests();
  startInvites();
  startLocalApi();
  moonlight.setHostEnv(tunnels.playerEnv);
  tunnels.init({
    hostInfo: async () => {
      const running = (await apollo.serviceState().catch(() => '')) === 'running';
      const cfg = running ? await apollo.getConfig().catch(() => ({})) : {};
      return { running, port: Number(cfg.port) || library.DEFAULT_PORT };
    },
    inUse: (address) => Boolean(streamProcess) && streamAddress === address,
    friendPc: async (uuid) => {
      const pc = await friendPcByUuid(uuid);
      return pc && pc.device ? { device: pc.device, port: pc.port, name: store.get('pcNames')[uuid] || pc.name, guest: pc.guest } : null;
    },
    inviteOk: async (id, device) => inviteAllowed(id, device),
    partyOk: (party, user) => arcade.memberOk(party, user),
    log: (line) => console.log(line),
  });
  // Tell friends straight away when this PC can (or can no longer) take direct connections
  hub.events.on('up', () => {
    syncInvites().catch(() => {});
    friendsCache.at = 0;
    service.forgetPresence();
    presenceOnce().then(() => notifyRenderer('friends:changed'));
  });
  hub.events.on('message', (msg) => {
    if (msg.type === 'invite-claimed') onInviteClaimed(msg);
    else if (msg.type === 'invite-ended') endInvite(Number(msg.invite), msg.reason, { tell: false }).catch(() => {});
    else if (msg.type === 'friends-changed') onFriendsChanged();
    else if (msg.type === 'party') arcade.onMessage(msg).catch(() => {});
    else if (msg.type === 'message') onMessage(msg);
    else if (msg.type === 'play-invite') onPlayInvite(msg).catch(() => {});
    else if (msg.type === 'play-answer') onPlayAnswer(msg);
    else if (msg.type === 'file-answer') onFileAnswer(msg);
    else if (msg.type === 'file-offer' && msg.watching) onWatchingOffer(msg).catch(() => {});
    else if (msg.type === 'call-ring') calls.onRing(msg).catch(() => {});
    else if (msg.type === 'call-taken') calls.onStopRinging(msg, false);
    else if (msg.type === 'call-over') calls.onStopRinging(msg, true);
    else if (msg.type === 'web-start') webplay.onStart(msg);
    else if (msg.type === 'account-deleted') {
      accountDeleted().catch(() => {});
      notifyRenderer('app:toast', 'Your Moonshine account was deleted from another device.');
    } else if (msg.type === 'device-removed' && msg.name) store.set('removedDevices', [...new Set([...store.get('removedDevices'), String(msg.name).slice(0, 64)])]);
  });
  service.events.on('signed-out', () => {
    leaveAccount().catch(() => {});
    notifyRenderer('app:toast', 'This PC was signed out of Moonshine from another device.');
    notifyRenderer('friends:changed');
  });
  // Asleep, this PC can't be streamed from: show it offline now, and back online on waking
  powerMonitor.on('suspend', () => { hub.stop({ bye: true }); });
  powerMonitor.on('resume', () => { hub.start(); });
  hub.events.on('down', () => setTimeout(() => { if (!hub.isConnected()) presenceOnce(); }, 5000));
  hub.start();

  pollHostRequests();
  setTimeout(watchFriends, 15000);
  setTimeout(reportPresence, 5000);
  setInterval(refreshTray, 30000);
  setInterval(checkSchedules, 15000);
});

let saidBye = false;
app.on('before-quit', (event) => {
  if (!primary) return; // a second copy handing over its link: the running one (and its host) stays
  quitting = true;
  if (saidBye) {
    apollo.stopServiceOnExit(); // the host only runs while Moonshine is open
    return;
  }
  saidBye = true;
  event.preventDefault();
  if (stopLocalApi) { stopLocalApi(); stopLocalApi = null; }
  tunnels.closeAll();
  webplay.stopAll();
  partyBar.shutdown();
  streamButton.shutdown();
  calls.shutdown();
  // A party or a shared window is ended first (a few seconds at most), while the host is still there to put
  // devices back. Then "bye" on the live link, so friends see this PC go offline straight away.
  Promise.race([Promise.all([arcade.shutdown(), endInviteShare('')]), new Promise((r) => setTimeout(r, 3000))]).catch(() => {})
    .then(() => hub.stop({ bye: true })).finally(() => app.quit());
});
app.on('window-all-closed', () => { /* stay in the tray */ });
