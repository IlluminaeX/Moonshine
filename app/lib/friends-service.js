// Talks to Moonshine's friends service (cloud/, a Cloudflare Worker): signing in, your account and username,
// friend requests, and each signed-in PC's presence (how friends can reach its host, whether it's busy).
// Video never goes through the service; it only helps PCs find each other.
const crypto = require('crypto');
const os = require('os');
const { EventEmitter } = require('events');
const { shell } = require('electron');
const store = require('./store');

const SERVICE_URL = (process.env.MOONSHINE_SERVICE_URL || 'https://moonshine.illuminaex.workers.dev').replace(/\/$/, '');
const LOGIN_WAIT_MS = 10 * 60 * 1000;
const AVATAR_MAX_BYTES = 512 * 1024;

const events = new EventEmitter(); // 'signed-out': this PC's sign-in stopped working
let loginAttempt = null; // { session, cancelled }

function token() {
  try {
    return store.getSecret('serviceToken');
  } catch {
    return '';
  }
}

function signedIn() {
  return Boolean(token());
}

// `asToken`: a guest's login (joined by invite link) instead of this PC's own account
async function call(method, path, body, asToken) {
  const t = asToken || token();
  const res = await fetch(SERVICE_URL + path, {
    method,
    headers: { ...(t ? { Authorization: `Bearer ${t}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(8000),
  });
  let json = null;
  try { json = await res.json(); } catch { /* not JSON */ }
  if (res.status === 401 && t && !asToken && path !== '/auth/poll' && t === token()) {
    // The service forgot this PC (signed out from another device, or the account went away)
    forget();
    events.emit('signed-out');
  }
  if (!res.ok) throw Object.assign(new Error((json && json.error) || `The friends service answered ${res.status}`), { status: res.status });
  return json;
}

/** Where a sign-in starts: straight to Discord or Google, or our own page for a username and password (and new accounts). */
const signInUrl = (session, way) => `${SERVICE_URL}/auth/${way === 'discord' || way === 'google' ? `${way}/start` : 'signin'}?session=${session}`;

/** Open the sign-in in the browser and wait for it to finish. Resolves { username } (null until picked). */
async function signIn(way) {
  // Pressing Sign in again while one is waiting opens the browser again for the SAME sign-in. A new one would
  // leave the page the person already authorised in the old browser tab pointing at a sign-in nobody waits for.
  if (loginAttempt && !loginAttempt.cancelled) {
    await shell.openExternal(signInUrl(loginAttempt.session, way));
    return loginAttempt.done;
  }
  const attempt = { session: crypto.randomBytes(24).toString('base64url'), cancelled: false };
  loginAttempt = attempt;
  attempt.done = waitForLogin(attempt, way);
  return attempt.done;
}

async function waitForLogin(attempt, way) {
  const started = Date.now();
  const deadline = started + LOGIN_WAIT_MS;
  try {
    await shell.openExternal(signInUrl(attempt.session, way));
    while (Date.now() < deadline && !attempt.cancelled) {
      await new Promise((r) => setTimeout(r, Date.now() - started < 20000 ? 1500 : 5000));
      let res;
      try {
        res = await call('GET', `/auth/poll?session=${attempt.session}`);
      } catch (err) {
        if (err.status === 401) throw new Error(err.message === 'cancelled' ? 'Sign-in was cancelled.' : 'Sign-in failed. Try again.');
        if (err.status === 410) continue; // the browser hasn't reached the service yet
        continue; // network blip; keep waiting
      }
      if (res && res.token) {
        store.setSecret('serviceToken', res.token);
        store.set('serviceUsername', res.username || '');
        return { username: res.username || null };
      }
    }
    throw new Error(attempt.cancelled ? 'Sign-in was cancelled.' : 'Sign-in timed out. Try again.');
  } finally {
    if (loginAttempt === attempt) loginAttempt = null;
  }
}

function cancelSignIn() {
  if (loginAttempt) loginAttempt.cancelled = true;
}

async function signOut() {
  await call('POST', '/auth/signout').catch(() => {});
  forget();
}

/** This PC's login is over: nothing of it stays here. */
function forget() {
  store.set('serviceToken', '');
  store.set('serviceUsername', '');
}

// The ways into your account (Settings > Account)
const signInMethods = () => call('GET', '/auth/methods');
const account = () => call('GET', '/me/account');
/** Link Discord or Google: opens the browser; ask linkState with the session it resolves. */
async function linkAccount(provider) {
  const res = await call('POST', '/me/account/link', { provider });
  if (!String(res.url).startsWith(`${SERVICE_URL}/auth/`)) throw new Error('That link doesn’t look right. Try again.');
  await shell.openExternal(res.url);
  return res.session;
}
const linkState = (session) => call('GET', `/me/account/link?session=${encodeURIComponent(session)}`);
const unlinkAccount = (provider) => call('POST', '/me/account/unlink', { provider });
const setPassword = (body) => call('POST', '/me/account/password', body);
const newRecovery = (password) => call('POST', '/me/account/recovery', { password });
const deleteAccount = (body) => call('POST', '/me/account/delete', body);

async function setUsername(name) {
  const res = await call('POST', '/me/username', { name });
  store.set('serviceUsername', res.username);
  return res.username;
}

/** This PC's addresses a friend might reach it on: Tailscale's, and its home-network ones. */
function localAddresses() {
  const addrs = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.internal || a.family !== 'IPv4' || a.address.startsWith('169.254.')) continue;
      addrs.push(a.address);
    }
  }
  return addrs;
}

// With the live link up there are no check-ins: the service counts this PC online while the link lives, so a report
// is only sent when something about it changed (or after the link came back: forgetPresence).
let lastLiveReport = '';
const forgetPresence = () => { lastLiveReport = ''; };
async function reportPresence(state) {
  const body = { ...state, addrs: [...new Set([...(state.addrs || []), ...localAddresses()])], live: Boolean(state.live) };
  const key = JSON.stringify(body);
  if (body.live && key === lastLiveReport) return { ok: true };
  const res = await call('POST', '/presence', body);
  lastLiveReport = body.live ? key : '';
  return res;
}
/** "Are you there?" for friends' devices that show online because their link is up (service: POST /friends/check). */
const checkFriends = (device) => call('POST', '/friends/check', device ? { device } : {});

async function friends() {
  const res = await call('GET', '/friends');
  if (res.me) store.set('serviceUsername', res.me.username || '');
  return res;
}

const request = (username) => call('POST', '/friends/request', { username });
const respond = (username, accept) => call('POST', '/friends/respond', { username, accept });
const remove = (username) => call('POST', '/friends/remove', { username });
const setPcName = (hostUuid, name) => call('POST', '/pcnames', { hostUuid, name });
const setPcVolume = (hostUuid, value) => call('POST', '/pcvolume', { hostUuid, value });
const getSettings = () => call('GET', '/me/settings');
const saveSettings = (changes) => call('POST', '/me/settings', { changes });
const setNickname = (username, nickname) => call('POST', '/friends/nickname', { username, nickname });
const reportProblem = (body) => call('POST', '/report-problem', body);
const profile = (username) => call('GET', `/friends/profile?username=${encodeURIComponent(username)}`);
const playOnTv = (body) => call('POST', '/me/play-on', body);
/** Sign out one of your other devices ({ device }) or every browser ({ web: true }). */
const signOutDevice = (body) => call('POST', '/me/devices/signout', body);
const sendMessage = (username, text) => call('POST', '/messages/send', { username, text });
// "Join my game" invites, carried by the live link so they work however two PCs are connected
const sendPlayInvite = (body) => call('POST', '/friends/play-invite', body);
const answerPlayInvite = (body) => call('POST', '/friends/play-answer', body);
// Offering a file to a phone: only the offer goes through the service, the phone fetches the file from this PC
const sendFileOffer = (body) => call('POST', '/friends/file-offer', body);
/** Our answer to a file offered to us (accepted, declined, done or failed), back to the device that offered it. */
const answerFileOffer = (body) => call('POST', '/friends/file-answer', body);

// Direct connections (lib/tunnels.js): a one-time pass for the live link (lib/hub.js), and the
// offer and answer two PCs swap to connect straight to each other.
const hubTicket = async (asToken) => (await call('POST', '/hub/ticket', undefined, asToken)).ticket;
const tunnelOffer = (offer, asToken) => call('POST', '/tunnel/offer', offer, asToken);
const tunnelAnswer = (answer, asToken) => call('POST', '/tunnel/answer', answer, asToken);
const tunnelRelay = (relay, asToken) => call('POST', '/tunnel/relay', relay, asToken);
/** A login for the relay: { urls, username, credential }. */
const turnCredentials = (asToken) => call('POST', '/turn', {}, asToken);

// One-time invite links (see cloud/src/index.js)
const createInvite = () => call('POST', '/invites', {});
const listInvites = () => call('GET', '/invites');
const revokeInvite = (id) => call('POST', '/invites/revoke', { id });
/** The guest leaves, or the host ends it: the link is dead from now on. */
const endInvite = (id, asToken) => call('POST', '/invites/end', { id }, asToken);
/** A guest opens a link: no login needed. Resolves { token, invite, host: { device, uuid, port, name, user } }. */
const redeemInvite = (token, name) => call('POST', '/invites/redeem', { token, name });

// Voice calls (see calls.js)
const startCall = (usernames) => call('POST', '/call/start', { usernames });
const inviteToCall = (id, username) => call('POST', '/call/invite', { call: id, username });
const declineCall = (id) => call('POST', '/call/decline', { call: id });

// Arcade parties (see arcade.js)
const openParty = (p) => call('POST', '/party', p);
const beatParty = () => call('POST', '/party/beat', {});
const closeParty = () => call('POST', '/party/close', {});
const updateParty = (p) => call('POST', '/party/update', p);
const parties = () => call('GET', '/parties');
const myParty = () => call('GET', '/party');
const joinParty = (sel) => call('POST', '/party/join', sel);
const leaveParty = () => call('POST', '/party/leave', {});
const answerParty = (p) => call('POST', '/party/answer', p);
const kickParty = (p) => call('POST', '/party/kick', p);
const muteParty = (p) => call('POST', '/party/mute', p);
const reportParty = (p) => call('POST', '/party/report', p);

/** A profile picture (this account's or an accepted friend's) as { type, buf }, or null if there isn't one. */
async function avatar(username) {
  const res = await fetch(`${SERVICE_URL}/friends/avatar?username=${encodeURIComponent(username)}`, {
    headers: { Authorization: `Bearer ${token()}` },
    signal: AbortSignal.timeout(8000),
  });
  const type = (res.headers.get('content-type') || '').split(';')[0];
  if (!res.ok || !/^image\/(png|jpeg|webp|gif)$/.test(type)) return null;
  const buf = Buffer.from(await res.arrayBuffer());
  return buf.length <= AVATAR_MAX_BYTES ? { type, buf } : null;
}

module.exports = {
  events, signedIn, signIn, cancelSignIn, signInMethods, signOut, forget, account, linkAccount, linkState, unlinkAccount, setPassword, newRecovery, deleteAccount, signOutDevice, setUsername, reportPresence, forgetPresence, checkFriends, playOnTv, setPcName, setPcVolume, getSettings, saveSettings, friends, request, respond, remove,
  setNickname, reportProblem, profile, sendMessage, sendPlayInvite, answerPlayInvite, sendFileOffer, answerFileOffer, avatar,
  hubTicket, tunnelOffer, tunnelAnswer, tunnelRelay, turnCredentials, SERVICE_URL,
  createInvite, listInvites, revokeInvite, endInvite, redeemInvite,
  startCall, inviteToCall, declineCall,
  openParty, beatParty, closeParty, updateParty, parties, myParty, joinParty, leaveParty, answerParty, kickParty, muteParty, reportParty,
  username: () => store.get('serviceUsername') || '',
};
