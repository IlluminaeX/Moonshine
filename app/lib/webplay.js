// Browser play, the host PC's side. A friend, an invite guest or a party member opens the player page
// (cloud/src/web.html) and picks this PC; the service tells this app ("web-start") and both sides meet in a
// room on the service (cloud WebRoom) to set up the stream. The stream itself goes from a helper process on
// this PC (moonshine-web.exe, built from webplay/) straight to the browser over WebRTC.
//
// Each browser is a paired device of the host engine, with a certificate this app makes and keeps. It gets
// exactly the same treatment as an installed Moonshine of the same person: a friend's browser gets the new
// device permissions and "ask first", your own browser streams without asking, an invite guest's ends with
// the invite, and a party member's gets only the party's app and a controller. The host engine enforces it.
'use strict';

const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');
const { spawn, execFile } = require('child_process');
const { app, safeStorage } = require('electron');
const service = require('./friends-service');
const library = require('./library');

const ALL_PERMS = (P) => (P.list | P.view | P.launch | P.controller | P.touch | P.pen | P.mouse | P.keyboard | P.clipboardSet | P.clipboardRead) >>> 0;

const MAX_SESSIONS = 4; // each one is a separate video encode on this PC
const MAX_KEPT_VIEWERS = 50;
const HELLO_WAIT_MS = 60 * 1000;
const CONNECT_WAIT_MS = 45 * 1000;
const LAUNCH_WAIT_MS = 90 * 1000; // the host engine waits up to 60 s for "ask first"
const STREAM_WAIT_MS = 30 * 1000;
const VIEWER_GRACE_MS = 10 * 1000; // a browser whose room socket dropped may come back
const PING_MS = 25 * 1000;
const STUN = { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] };

const repo = path.resolve(__dirname, '..', '..');
const HELPERS = [
  process.env.MOONSHINE_WEB_HELPER,
  path.join(path.dirname(app.getPath('exe')), 'web', 'moonshine-web.exe'),
  path.join(repo, 'build', 'web', 'moonshine-web.exe'),
].filter(Boolean);
const helperExe = () => HELPERS.find((p) => fs.existsSync(p)) || '';

let deps = null;
const sessions = new Map(); // room -> Session
let pairingNow = 0;

function init(d) {
  deps = d;
}

const log = (line) => console.log(`Browser play: ${line}`);

// ---- The browser's identity on the host engine --------------------------------------------------------

function makeCert() {
  return new Promise((resolve, reject) => {
    execFile(helperExe(), ['--make-cert'], { windowsHide: true, timeout: 15000 }, (err, stdout) => {
      if (err) return reject(err);
      try {
        const out = JSON.parse(stdout);
        if (!out.cert || !out.key) throw new Error('no certificate');
        resolve(out);
      } catch (e) {
        reject(e);
      }
    });
  });
}

/** This browser's certificate and key, made the first time it plays here. */
async function identity(key) {
  const all = { ...(deps.store.get('webViewers') || {}) };
  const rec = all[key];
  if (rec && rec.cert && rec.key) {
    try {
      const pem = safeStorage.decryptString(Buffer.from(rec.key, 'base64'));
      all[key] = { ...rec, at: Date.now() };
      deps.store.set('webViewers', all);
      return { cert: rec.cert, key: pem };
    } catch { /* made under another Windows account: make a new one */ }
  }
  const made = await makeCert();
  Object.assign(all, deps.store.get('webViewers')); // others may have been added while it was made
  all[key] = { cert: made.cert, key: safeStorage.encryptString(made.key).toString('base64'), at: Date.now() };
  // Keep the most recent ones only (guests' and party members' browsers are never used again)
  const keys = Object.keys(all).sort((a, b) => (all[b].at || 0) - (all[a].at || 0));
  for (const old of keys.slice(MAX_KEPT_VIEWERS)) delete all[old];
  deps.store.set('webViewers', all);
  return made;
}

// ---- The host engine's stream API, as this browser -----------------------------------------------------

function nv(viewer, port, route, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      host: '127.0.0.1',
      port,
      path: route,
      method: 'GET',
      cert: viewer.cert,
      key: viewer.key,
      rejectUnauthorized: false, // the host engine's own certificate, on this PC
      agent: false, // a fresh connection each time: the host engine refuses to resume a TLS session (alert 80)
      timeout: timeoutMs,
    }, (res) => {
      const parts = [];
      res.on('data', (c) => parts.push(c));
      res.on('end', () => resolve(Buffer.concat(parts).toString('utf8')));
    });
    req.on('timeout', () => req.destroy(new Error('The host didn’t answer')));
    req.on('error', (err) => reject(new Error(`${route.split('?')[0]}: ${err.message}`)));
    req.end();
  });
}

const unescapeXml = (s) => String(s || '').replace(/&(lt|gt|quot|apos|amp);/g, (_m, e) => ({ lt: '<', gt: '>', quot: '"', apos: '\'', amp: '&' })[e]);
const xmlTag = (xml, tag) => unescapeXml((xml.match(new RegExp(`<${tag}>([^<]*)</${tag}>`)) || [])[1]);
const xmlStatus = (xml) => ({
  code: Number((xml.match(/<root[^>]*\sstatus_code="(\d+)"/) || [])[1]) || 0,
  message: unescapeXml((xml.match(/<root[^>]*\sstatus_message="([^"]*)"/) || [])[1]),
});

/** The host engine's refusal, in words for the person in the browser. */
function launchError(message, pcName) {
  const m = String(message || '');
  if (/hosting a room/i.test(m)) return { title: 'They’re hosting a party', text: `${pcName} is streaming a party right now. Join their party to play along.` };
  if (/only open one app/i.test(m)) return { title: 'That game isn’t running', text: 'The party’s game isn’t running on that PC right now.' };
  if (/already running/i.test(m)) return { title: 'Something else is running', text: `${pcName} is running another game. Try again when it’s closed.` };
  if (/declined/i.test(m)) return { title: 'Not this time', text: 'They didn’t let you in.' };
  if (/did not answer/i.test(m)) return { title: 'No answer', text: 'Nobody answered on that PC. Try again in a moment.' };
  if (/permission denied/i.test(m)) return { title: 'Nothing to join', text: `You can join a game that’s running on ${pcName}, but not start one. Ask them to start one.` };
  if (/video capture|display/i.test(m)) return { title: 'That PC can’t share its screen', text: 'Its screen may be off or asleep. Ask them to wake it.' };
  return { title: 'Couldn’t play', text: `${pcName} couldn’t start the stream${m ? ` (${m})` : ''}.` };
}

// ---- One browser ---------------------------------------------------------------------------------------

class Session {
  constructor(room, from) {
    this.room = room;
    this.from = from;
    const me = String(service.username() || '').toLowerCase();
    this.role = from.guest ? 'guest' : Number(from.party) ? 'party' : me && String(from.username || '').toLowerCase() === me ? 'own' : 'friend';
    this.viewerKey = `${this.role === 'own' ? 'friend' : this.role}:${from.device}`;
    this.uuid = '';
    this.ws = null;
    this.helper = null;
    this.hello = null;
    this.done = false;
    this.streaming = false;
    this.host = null; // how to reach the host engine as this browser
    this.monitors = 0;
    this.waiters = new Map(); // what this session waits for -> resolve
    this.timers = new Set();
    this.graceTimer = null;
  }

  later(fn, ms) {
    const t = setTimeout(() => { this.timers.delete(t); fn(); }, ms);
    this.timers.add(t);
    return t;
  }

  /** Wait for one thing (hello, connected, streaming), or fail with `error` after `ms`. */
  waitFor(what, ms, error) {
    return new Promise((resolve, reject) => {
      const t = this.later(() => { this.waiters.delete(what); reject(error); }, ms);
      this.waiters.set(what, (v) => { clearTimeout(t); this.timers.delete(t); this.waiters.delete(what); resolve(v); });
    });
  }

  resolveWait(what, value) {
    const w = this.waiters.get(what);
    if (w) w(value);
  }

  send(m) {
    try { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(m)); } catch { /* closing */ }
  }

  status(text) {
    this.send({ type: 'status', text });
  }

  // ---- The room ----

  async openRoom() {
    const ticket = await service.hubTicket();
    const url = `${service.SERVICE_URL.replace(/^http/, 'ws')}/web/ws?room=${encodeURIComponent(this.room)}&ticket=${encodeURIComponent(ticket)}`;
    const ws = new WebSocket(url);
    this.ws = ws;
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = () => reject(new Error('room unreachable'));
    });
    ws.onerror = null;
    ws.onmessage = (e) => this.fromRoom(String(e.data));
    ws.onclose = (e) => {
      if (this.ws !== ws || this.done) return;
      this.ws = null;
      if (e.code === 4001 || e.code === 4000) return this.finish('room closed'); // timed out, or replaced
      // Dropped: once streaming the stream carries on, and the room is only needed to hear "bye"
      if (!this.streaming) return this.finish('room lost');
      this.later(() => { if (!this.done && !this.ws) this.openRoom().catch(() => {}); }, 2000);
    };
    if (!this.pingTimer) {
      this.pingTimer = setInterval(() => { try { if (this.ws && this.ws.readyState === 1) this.ws.send('ping'); } catch { /* closing */ } }, PING_MS);
    }
  }

  fromRoom(text) {
    if (text === 'pong' || this.done) return;
    let m;
    try { m = JSON.parse(text); } catch { return; }
    switch (m.type) {
      case 'welcome':
      case 'joined':
        if (m.type === 'joined' || m.other) this.viewerBack();
        break;
      case 'left':
        if (m.role === 'timeout') this.finish('the browser never came');
        else if (m.role === 'viewer') this.viewerGone();
        break;
      case 'hello':
        if (!this.hello) {
          this.hello = {
            width: Math.min(Math.max(Number(m.width) || 1280, 320), 3840),
            height: Math.min(Math.max(Number(m.height) || 720, 240), 2160),
            fps: [30, 60, 90, 120].includes(Number(m.fps)) ? Number(m.fps) : 60,
            bitrate: Math.min(Math.max(Number(m.bitrate) || 10000, 1000), 80000),
            virtualDisplay: m.virtualDisplay === true && (this.role === 'own' || this.role === 'friend'),
          };
          this.resolveWait('hello', this.hello);
        }
        break;
      case 'answer':
        if (typeof m.sdp === 'string') this.toHelper({ type: 'answer', sdp: m.sdp });
        break;
      case 'candidate':
        if (typeof m.candidate === 'string') this.toHelper({ type: 'candidate', candidate: m.candidate, mid: String(m.mid || '0') });
        break;
      case 'monitor':
        if (this.streaming && this.host) nv(this.host.viewer, this.host.port, '/moonshine/monitor', 5000).catch(() => {}); // the host engine checks the permission
        break;
      case 'bye':
        this.finish('the viewer left');
        break;
      default:
        break;
    }
  }

  viewerBack() {
    clearTimeout(this.graceTimer);
    this.graceTimer = null;
  }

  viewerGone() {
    if (this.graceTimer) return;
    this.graceTimer = this.later(() => this.finish('the viewer left'), VIEWER_GRACE_MS);
  }

  // ---- The helper ----

  toHelper(m) {
    try { if (this.helper && this.helper.stdin.writable) this.helper.stdin.write(`${JSON.stringify(m)}\n`); } catch { /* exiting */ }
  }

  startHelper(iceServers) {
    const child = spawn(helperExe(), [], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.helper = child;
    child.stdin.on('error', () => {});
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      let m;
      try { m = JSON.parse(line); } catch { return; }
      this.fromHelper(m);
    });
    readline.createInterface({ input: child.stderr }).on('line', (line) => {
      if (/error|fail|ending/i.test(line)) log(line.slice(0, 300));
    });
    child.on('exit', () => {
      if (this.helper === child) this.helper = null;
      if (!this.done) this.finish('helper stopped', this.streaming ? 'The stream stopped on the PC.' : '');
    });
    child.on('error', () => {
      if (!this.done) this.finish('helper missing');
    });
    this.toHelper({ type: 'init', iceServers });
  }

  fromHelper(m) {
    switch (m.type) {
      case 'offer':
        if (typeof m.sdp === 'string') this.send({ type: 'offer', sdp: m.sdp });
        break;
      case 'candidate':
        if (typeof m.candidate === 'string') this.send({ type: 'candidate', candidate: m.candidate, mid: String(m.mid || '0') });
        break;
      case 'connected':
        this.resolveWait('connected', true);
        break;
      case 'streaming':
        this.streaming = true;
        this.resolveWait('streaming', true);
        this.send({ type: 'started', ...this.allowed() });
        this.tellMonitors();
        break;
      case 'failed':
        log(`stream set-up failed at ${m.stage} (${m.code})`);
        break;
      case 'ended':
        this.finish(String(m.reason || 'ended'), {
          'host ended the stream': 'The game was closed on the PC.',
          'connection to the host was lost': 'The PC stopped sending the game.',
          'the browser connection failed': 'The connection to the PC was lost.',
          'could not connect to the host': 'The PC couldn’t start the stream. Try again in a moment.',
        }[m.reason] || '');
        break;
      default:
        break;
    }
  }

  // ---- Who this is, and what they may do ----

  /** Why this browser may not play here, or '' if it may. */
  async refusal() {
    if (deps.isHostingOff()) return 'This PC isn’t sharing right now.';
    if ((await deps.apollo.serviceState().catch(() => '')) !== 'running') return 'This PC isn’t sharing right now.';
    if (!helperExe()) return 'This PC’s Moonshine can’t stream to a browser. Ask them to update Moonshine.';
    if (this.role === 'guest' && !deps.inviteAllowed(Number(this.from.invite), this.from.device)) return 'That invite link has ended.';
    if (this.role === 'party' && !(await deps.arcade.memberOk(Number(this.from.party), Number(this.from.user)).catch(() => false))) return 'You’re not in that party any more.';
    return '';
  }

  /** Register this browser with the host engine and give it what its person gets. Returns the paired device. */
  async pair(viewer) {
    const { apollo, P } = deps;
    const party = this.role === 'party';
    const guest = this.role === 'guest';
    const name = guest ? `${this.from.name || 'Guest'}’s browser` : (this.from.name || 'Web browser');
    const settings = party ? deps.arcade.memberSettings(P)
      // Your own browser is you: it gets everything, like sitting at the PC. A friend's starts with the PC's defaults
      : { perm: this.role === 'own' ? ALL_PERMS(P) : deps.newDevicePerm(), require_approval: this.role === 'friend' };
    // The device is made with these settings, and marked known before anything else can see it as new and
    // give it the defaults instead (main.js setUpUnknownDevices waits while pairing() is true)
    let uuid;
    let known;
    pairingNow++;
    try {
      uuid = await apollo.addClient({ name, cert: viewer.cert, ...settings });
      known = (deps.store.get('knownDevices') || []).includes(uuid);
      deps.markKnown([uuid]);
    } finally {
      pairingNow--;
    }
    const client = (await apollo.listClients()).find((c) => c.uuid === uuid);
    if (!client) throw new Error('The host engine didn’t accept the browser.');
    if (party) {
      // Every time: the party's app may have changed since this browser was last here
      await apollo.updateClient(client, settings);
      Object.assign(client, settings);
      deps.arcade.rememberDevice(uuid, Number(this.from.party), Number(this.from.user));
    } else if (!known || this.role === 'own') {
      // A new browser, or one removed from the Devices list since, starts with the defaults. Your own browser always gets everything.
      await apollo.updateClient(client, settings);
      Object.assign(client, settings);
    }
    if (guest) deps.attachInviteDevice(Number(this.from.invite), uuid);
    else if (this.from.username) deps.rememberUser(uuid, this.from.username);
    deps.notifyRenderer('host:changed');
    return client;
  }

  /** What this browser's person may use right now, so the page can say so instead of seeming broken. */
  allowed() {
    const perm = Number(this.client && this.client.perm) || 0;
    const { P } = deps;
    return { mouse: Boolean(perm & P.mouse), keys: Boolean(perm & P.keyboard), pad: Boolean(perm & P.controller) };
  }

  /** How many monitors the browser can switch between (looked up now and then: a permission or a monitor can change). */
  async tellMonitors() {
    if (this.done || !this.host) return;
    const xml = await nv(this.host.viewer, this.host.port, `/serverinfo?uniqueid=0123456789ABCDEF&uuid=${crypto.randomUUID()}`, 5000).catch(() => '');
    const count = Number(xmlTag(xml, 'Monitors')) || 0;
    if (xml && count !== this.monitors) { this.monitors = count; this.send({ type: 'monitors', count }); }
    if (!this.done) this.later(() => this.tellMonitors(), 15000);
  }

  /** Start or join what's running, as this browser. Returns what the helper needs to connect. */
  async launch(viewer, client) {
    const { apollo, P } = deps;
    const cfg = await apollo.getConfig().catch(() => ({}));
    const port = (Number(cfg.port) || library.DEFAULT_PORT) - 5; // the stream API's HTTPS port
    this.host = { viewer, port };
    const pcName = deps.pcName();
    const uniq = '0123456789ABCDEF';
    const info = await nv(viewer, port, `/serverinfo?uniqueid=${uniq}&uuid=${crypto.randomUUID()}`, 10000);
    const { apps = [], current_app: running = '' } = await apollo.getApps();
    let appUuid = running;
    if (!appUuid) {
      const wanted = client.only_app
        ? apps.find((a) => a.uuid === client.only_app)
        : apps.find((a) => /^desktop$/i.test(String(a.name || '').trim())) || apps[0];
      if (!wanted || !(client.perm & P.launch)) {
        throw Object.assign(new Error('nothing running'), { viewer: { title: 'Nothing is running', text: `Nothing is running on ${pcName} right now. Ask them to start a game, then try again.` } });
      }
      appUuid = wanted.uuid;
    }
    const riKey = crypto.randomBytes(16).toString('hex');
    const riKeyId = crypto.randomInt(1, 0x7fffffff);
    const h = this.hello;
    const q = new URLSearchParams({
      uniqueid: uniq, uuid: crypto.randomUUID(), appuuid: appUuid, mode: `${h.width}x${h.height}x${h.fps}`,
      additionalStates: '1', sops: '0', rikey: riKey, rikeyid: String(riKeyId), localAudioPlayMode: '0',
      virtualDisplay: h.virtualDisplay ? '1' : '0',
      surroundAudioInfo: '196610', remoteControllersBitmap: '0', gcmap: '0', corever: '1',
    });
    if (client.require_approval) this.status(`Waiting for ${service.username() || 'the PC’s owner'} to let you in…`);
    else this.status('Starting the game…');
    this.launching = true;
    const xml = await nv(viewer, port, `/launch?${q}`, LAUNCH_WAIT_MS).finally(() => { this.launching = false; });
    const st = xmlStatus(xml);
    const sessionUrl = xmlTag(xml, 'sessionUrl0');
    if (st.code !== 200 || !sessionUrl) {
      if (!this.done) log(`the host refused the stream (${st.code} ${st.message})`);
      throw Object.assign(new Error('refused'), { viewer: launchError(st.message, pcName) });
    }
    return {
      type: 'start',
      address: '127.0.0.1',
      appVersion: xmlTag(info, 'appversion'),
      gfeVersion: xmlTag(info, 'GfeVersion'),
      sessionUrl,
      codecSupport: Number(xmlTag(info, 'ServerCodecModeSupport')) || 0,
      width: h.width,
      height: h.height,
      fps: h.fps,
      bitrate: h.bitrate,
      riKey,
      riKeyId,
    };
  }

  // ---- The whole thing ----

  async run() {
    await this.openRoom();
    const no = await this.refusal();
    if (no) {
      this.send({ type: 'error', title: 'Can’t play here', text: no });
      return this.finish(`refused: ${no}`);
    }
    if (sessions.size > MAX_SESSIONS) {
      this.send({ type: 'error', title: 'Too many players', text: 'Too many people are playing this PC in a browser right now. Try again later.' });
      return this.finish('too many sessions');
    }
    const hello = this.hello || await this.waitFor('hello', HELLO_WAIT_MS, new Error('no hello'));
    if (this.done || !hello) return undefined;
    this.status('Getting ready…');
    const viewer = await identity(this.viewerKey);
    const client = await this.pair(viewer);
    this.uuid = client.uuid;
    this.client = client;
    if (this.done) return undefined;

    const ice = [STUN];
    try {
      const t = await service.turnCredentials();
      if (t && t.urls) ice.push({ urls: [].concat(t.urls), username: t.username, credential: t.credential });
    } catch { /* direct connections only */ }
    if (this.done) return undefined;
    this.status('Connecting…');
    this.startHelper(ice);
    await this.waitFor('connected', CONNECT_WAIT_MS, Object.assign(new Error('no connection'), {
      viewer: { title: 'Couldn’t connect to that PC', text: 'Your network or theirs is blocking it. Try another network, or try again in a moment.' },
    }));
    if (this.done) return undefined;
    const start = await this.launch(viewer, client);
    if (this.done) return undefined;
    this.status('Starting the game…');
    this.toHelper(start);
    await this.waitFor('streaming', STREAM_WAIT_MS, Object.assign(new Error('no stream'), {
      viewer: { title: 'The game didn’t start', text: 'The PC didn’t send the game. Try again in a moment.' },
    }));
    log(`${this.from.username || 'a guest'} is playing in a browser`);
    return undefined;
  }

  /** End this session: tell the browser why (if it should hear it), stop the helper and leave the room. */
  finish(reason, text = '') {
    if (this.done) return;
    this.done = true;
    log(`session ended (${reason})`);
    if (text) this.send({ type: 'ended', text });
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    clearInterval(this.pingTimer);
    if (this.launching) {
      // Still waiting to be let in: take the request back, so the owner's prompt goes and a late "Allow"
      // doesn't start a game for nobody
      const uuid = this.uuid;
      deps.apollo.pendingRequests()
        .then(({ streams = [] }) => Promise.all(streams.filter((r) => r.uuid === uuid).map((r) => deps.apollo.decideStream(r.id, false))))
        .catch(() => {});
    }
    const child = this.helper;
    if (child) {
      this.toHelper({ type: 'stop' });
      setTimeout(() => { try { child.kill(); } catch { /* gone */ } }, 3000).unref();
    }
    const ws = this.ws;
    this.ws = null;
    // A moment for the last message to go out
    if (ws) setTimeout(() => { try { ws.close(1000, 'done'); } catch { /* closed */ } }, 300).unref();
    if (sessions.get(this.room) === this) sessions.delete(this.room);
  }
}

// ---- Entry points ----------------------------------------------------------------------------------

/** The service says someone wants to play this PC in a browser (hub message "web-start"). */
function onStart(msg) {
  const room = String(msg.room || '');
  const from = msg.from || {};
  if (!/^[A-Za-z0-9_-]{20,32}$/.test(room) || !Number.isInteger(from.device) || sessions.has(room)) return;
  const s = new Session(room, from);
  // The same browser starting again (a reload): its old session goes
  for (const old of sessions.values()) {
    if (old.viewerKey === s.viewerKey) old.finish('replaced by a new session');
  }
  sessions.set(room, s);
  s.run().catch((err) => {
    if (s.done) return;
    const v = err && err.viewer;
    s.send({ type: 'error', title: v ? v.title : 'Couldn’t play', text: v ? v.text : 'Something went wrong on that PC. Try again in a moment.' });
    s.finish(`failed: ${err && err.message}`);
  });
}

/** The person behind a browser that is asking to stream (by its paired device), as a direct connection's source looks. */
function viewerFor(uuid) {
  for (const s of sessions.values()) {
    if (!s.done && s.uuid && s.uuid === uuid) {
      return {
        username: s.role === 'guest' ? '' : s.from.username || '',
        name: s.from.name || '',
        invite: s.role === 'guest' ? Number(s.from.invite) || 0 : 0,
        party: s.role === 'party' ? Number(s.from.party) || 0 : 0,
        partyUser: s.role === 'party' ? Number(s.from.user) || 0 : 0,
        web: true,
      };
    }
  }
  return null;
}

/** End every browser stream (signing out, quitting). */
function stopAll() {
  for (const s of [...sessions.values()]) s.finish('stopping', 'Moonshine was closed on that PC.');
}

/** True while a browser is being added to the host engine (main.js leaves new devices alone meanwhile). */
const pairing = () => pairingNow > 0;

module.exports = { init, onStart, viewerFor, stopAll, pairing };
