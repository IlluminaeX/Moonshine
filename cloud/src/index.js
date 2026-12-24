// Moonshine friends service: a Cloudflare Worker with a D1 database.
//
// It knows usernames, who is friends with whom, and, for each signed-in PC, how its friends can reach
// its host and whether it's busy. Video never passes through here: PCs only use it to find each other.
//
// Sign-in is with Discord (scope "identify"), Google (scope "openid email") or a username and password; one account
// can have all three, and always keeps at least one. Each signed-in PC then holds its own random token.
//
// Endpoints (JSON; all but /auth/* need "Authorization: Bearer <token>"):
//   GET  /auth/methods                   { discord, google, password }: the ways to sign in that are set up
//   GET  /auth/signin?session=S          browser: the sign-in page with every way in (and creating an account)
//   GET  /auth/{discord,google}/start?session=S   browser: sends you to Discord or Google
//   GET  /auth/{discord,google}/callback          browser: they send you back here
//   POST /auth/password/signin {session, username, password}
//   POST /auth/password/signup {session, username, password}           { recovery }: the code for a forgotten password
//   POST /auth/password/reset  {session, username, recovery, password}  { recovery }: a new one
//   GET  /auth/poll?session=S            app: { token, username } once signed in
//   POST /auth/signout                   app: forget this PC's token
//   POST /auth/tv/start {session}        TV: a short code to sign in with; GET /tv[/<code>] is where it's typed
//   POST /me/devices/signout {device | web:true}   sign out one of your other devices, or every other browser
//   GET  /me                             { username }
//   GET  /me/account                     the ways into your account { username, discord, google, password, available }
//   POST /me/account/link {provider}     { session, url }: a page to open; GET /me/account/link?session=S says how it went
//   POST /me/account/unlink {provider}   'discord', 'google' or 'password'; never the last one
//   POST /me/account/password {password, current}   add or change your password { recovery }
//   POST /me/account/recovery {password}            a new recovery code
//   POST /me/account/delete {username, password}    delete everything about you
//   POST /me/username {name}             pick or change your username
//   GET  /me/settings, POST /me/settings {changes}   settings that follow your account
//   POST /pcnames, /pcvolume             your own name and volume boost for a PC
//   POST /report-problem                 a problem report from inside the app
//   POST /presence {name, hostUuid, port, addrs, hosting, busy, guests, tunnel, version, game}
//   GET  /friends                        { me, friends: [{ username, nickname, status, online, pcs }] }
//   POST /friends/request {username}
//   POST /friends/respond {username, accept}
//   POST /friends/remove {username}
//   POST /friends/nickname {username, nickname}   your name for a friend ('' clears it); only you see it
//   POST /friends/check                  ask linked devices whether they are still there
//   GET  /friends/profile, /friends/avatar?username=U
//   POST /friends/play-invite, /friends/play-answer   "join my game" and the reply
//   POST /friends/file-offer, /friends/file-answer    "send you a file" (only the offer passes through)
//   POST /me/play-on                     tell your own TV to start a stream
//   POST /messages/send {username, text}          a quick message to a friend; held for them if they are offline
//   POST /hub/ticket                     { ticket }: a one-time pass for the live link below
//   GET  /hub?ticket=T                   WebSocket: the service pushes direct-connection requests and
//                                        "friends-changed" notices here; the PC sends "bye" before it quits
//   POST /tunnel/offer {device, session, pub, cands}         ask a friend's PC for a direct connection
//   POST /tunnel/answer {device, session, pub, cands, error}  that PC's reply
//   POST /tunnel/relay {device, session, relay}   no direct path: this PC's relayed address, for that PC to send to
//   POST /turn                           { urls, username, credential }: a short-lived login for the relay
//   POST /invites                        host: make a one-time invite link { id, url, expires }
//   GET  /invites                        host: open and in-use links
//   POST /invites/revoke {id}            host: cancel a link, or end the guest's session
//   POST /invites/end {id}               guest: leave (the host can use it too)
//   POST /invites/redeem {token, name}   guest, no login: use up a link, get a guest login
//   POST /party {title, game, maxPlayers, visibility, askFirst}   host: open a party { id, code }
//   POST /party/update, /party/beat (every minute), /party/close   host
//   GET  /parties                        { parties, friends }: public parties, and private ones of your friends
//   GET  /party                          the party you host or are in, with members (the host also sees who is asking)
//   POST /party/join {id | code}         { status: in | pending }
//   POST /party/leave, /party/answer {user, allow}, /party/kick {user, block}, /party/report {party, user, reason}
//   POST /party/mute {user, muted}       the host silences someone in the chat
//   POST /me/block {user}                never see (or be seen by) that person's parties
//   GET  /party/chat?ticket=T            WebSocket chat of your party (ticket from /hub/ticket). Say {hello:true} first
//                                        (the room only reliably delivers its own close after the client has spoken)
//   POST /call/start {usernames}         ring friends for a voice call { call, rung, unavailable }
//   POST /call/invite {call, username}   someone in a call rings one of their own friends into it
//   POST /call/decline {call}            don't take a ringing call (your other devices stop ringing too)
//   GET  /call/ws?ticket=T&call=C        WebSocket of one call: who's in it, and the voice set-up between them.
//                                        Party voice is call "p<party id>", open to the party's host and members
//   GET  /join/<secret>                  the page a link opens in a browser (/play and /p: Discord and party links)
//   GET  /web                            the browser player (#invite=<secret>, #party=<code>; #t=<token> after sign-in)
//   POST /web/start {device, name}       browser: ask a PC for a stream { room }; the PC is told "web-start"
//   GET  /web/ws?ticket=T&room=R         WebSocket: that stream's set-up between the browser and the PC
//
// Direct connections: the two PCs swap their public addresses and keys through here (over the live
// link), then connect to each other straight through their routers. Only friends (or the same person)
// can ask, and the stream itself never passes through the service.
//
// Live friends list: whenever something friends see changes (a PC comes online or goes offline, starts
// or stops hosting or streaming, a guest joins or leaves, a friend request is sent or answered, a
// username changes), the service pushes {type: "friends-changed"} to those friends' connected PCs, and
// they fetch /friends again. So a PC with its link up doesn't check in at all, and one that quits or
// loses its link shows offline within seconds instead of after the reporting window.

import { DurableObject } from 'cloudflare:workers';
import { SignInGuard, cleanPassword, cleanRecoveryCode, newRecoveryCode, passwordProblem } from './passwords.js';
import WEB_PAGE from './web.html';
import SIGNIN_PAGE from './signin.html';
import HOME_PAGE from './home.html';
import PRIVACY_PAGE from './privacy.html';
import TERMS_PAGE from './terms.html';
import LEGAL_CSS from './legal.css';
import OG_HOME from './og-home.png';
import OG_WEB from './og-web.png';
// The browser page looks exactly like the PC app: it borrows the app's own style sheet, dropdowns, tooltips and logo
import APP_CSS from '../../app/renderer/style.css';
import APP_SELECT from '../../app/renderer/select.js';
import APP_TOOLTIP from '../../app/renderer/tooltip.js';
import APP_SOUNDS from '../../app/renderer/sounds.js';
import APP_SHARED from '../../app/renderer/shared.js';
import APP_CALLBAR from '../../app/renderer/callbar.js';
import APP_CALL_ENGINE from '../../app/renderer/call.js';
import APP_CALLS from '../../app/lib/calls.js';
import APP_SPEEDTEST from '../../app/lib/speedtest.js';
import APP_LOGO from '../../app/assets/moonshine.svg';

export { SignInGuard };

// A device reports at once when something changes. Without a live link it also reports every minute, and
// going this long without a report counts as offline even if no "bye" came.
const ONLINE_MS = 6 * 60 * 1000;
// An open browser page calls at least once a minute: it counts as online this long after its last call
const WEB_ONLINE_MS = 3 * 60 * 1000;
const WEB_SEEN_WRITE_MS = 60 * 1000;
const PRESENCE_WRITE_MS = 3 * 60 * 1000; // an unchanged presence report is written at most this often
// A device whose live link is up has no check-ins: its last_seen is set far ahead (so it counts as online) and the
// link closing, or a failed "are you there?", sets it back (markOffline). Only apps that send live:true get this.
const LINKED_SEEN = 4102444800000; // 2100-01-01
const LINKED_FLOOR = 4000000000000;
const HEARD_MS = 35 * 1000; // a device pings every 20 to 30 seconds: heard from this recently, it is there and isn't asked
const SILENT_MS = 80 * 1000; // no ping for this long: it lost power, fell asleep or was frozen, and its link is dead
const SWEEP_MS = 3 * 60 * 1000; // how often a user's links are looked over for dead ones
const ASK_WAIT_MS = 5000;
const ASK_MAX = 24;
const REMOVED_KEPT = 30; // signed-out devices a PC that was off is still told about
const OFFLINE_GRACE_MS = 20 * 1000; // a link that drops without "bye" may just be reconnecting
const MESSAGE_MAX = 200;
const MESSAGES_PER_MINUTE = 20;
const NICKNAME_MAX = 32;
const MESSAGES_SINCE = '0.3.0'; // the first Moonshine that shows quick messages

/** "0.10.0" vs "0.9.2"; '' (a Moonshine too old to say) is older than everything. */
function compareVersions(a, b) {
  const p = (v) => String(v || '0').split('-')[0].split('.').map((n) => parseInt(n, 10) || 0);
  const x = p(a); const y = p(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
}

/** Text from a PC, made safe to store and show: no control characters, trimmed, capped. */
const cleanText = (t, max) => String(t || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const LOGIN_TTL_MS = 10 * 60 * 1000;
const DEVICE_SHOWN_MS = 30 * 24 * 60 * 60 * 1000; // PCs not seen for a month drop off friends' lists
const MAX_PENDING_OUT = 20;
const TICKET_TTL_MS = 60 * 1000;
const USERNAME = /^[A-Za-z0-9_.-]{3,20}$/;
const RESERVED = new Set(['admin', 'moonshine', 'support', 'system', 'everyone', 'here']);

/** The look of the little pages (sign-in results, invite and join links). */
const PAGE_STYLE = 'font:16px system-ui,sans-serif;background:#0e0a14;color:#f7f1f3;display:grid;place-items:center;min-height:90vh;margin:0';

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});
const fail = (status, error) => json({ error }, status);
const page = (title, text, status = 200) => new Response(
  `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title>
<body style="${PAGE_STYLE}">
<div style="text-align:center;max-width:420px;padding:24px"><h1 style="color:#ec5a76;font-size:24px">${title}</h1><p style="color:#b6a6bd">${text}</p></div>`,
  { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } },
);

function randomToken(bytes = 32) {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function sha256(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

const validSession = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{22,64}$/.test(s);

/** Tailscale addresses (100.64.0.0/10 and fd7a:115c:a1e0::/48) are the same wherever you are. */
const isTailnet = (a) => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(a) || /^fd7a:115c:a1e0:/i.test(a);

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    return {};
  }
}

/** The signed-in PC making this request, with its user; null if the token is unknown. */
async function authenticate(env, request) {
  const auth = request.headers.get('Authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!token) return null;
  const me = await env.DB.prepare(
    `SELECT d.id AS device_id, d.user_id, d.kind, d.last_seen, u.username, u.avatar, u.guest, u.banned FROM devices d JOIN users u ON u.id = d.user_id WHERE d.token_hash = ?`,
  ).bind(await sha256(token)).first();
  // A browser sends no presence of its own: any call from it shows it is open
  if (me && me.kind === 'web' && Date.now() - me.last_seen > WEB_SEEN_WRITE_MS) {
    await env.DB.prepare('UPDATE devices SET last_seen = ? WHERE id = ?').bind(Date.now(), me.device_id).run();
  }
  return me;
}

/**
 * A sign-in started by the browser player (/web) has a session id starting with "web-". Its token is handed
 * straight back to the browser that signed in (in the address after #, which never reaches a server), never
 * through /auth/poll, so nobody else can collect a login by getting someone to open a sign-in link.
 */
const isWebSession = (s) => s.startsWith('web-');
/** A sign-in that started on the short address (web-p-) goes back there; every other one comes back here. */
const SHORT_SITE = 'https://moonshine-stream.pages.dev';

/** A browser sign-in is finished: back to the player, with the token for its page only. */
async function finishWebLogin(env, url, session, token) {
  await env.DB.prepare('DELETE FROM logins WHERE session = ?').bind(session).run();
  return new Response(null, { status: 302, headers: { Location: `${session.startsWith('web-p-') ? SHORT_SITE : url.origin}/web#t=${token}`, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
}

/** What users.discord_id holds for someone with no Discord linked (it can't be empty, and must be unique). */
const noDiscord = () => `none:${randomToken(16)}`;
const hasDiscord = (u) => /^(discord|dev):/.test(u.discord_id); // "dev:" is the local test sign-in
/** The same rule for the database: which ways in a user row has. */
const SQL_HAS = { discord: "(discord_id LIKE 'discord:%' OR discord_id LIKE 'dev:%')", google: 'google_id IS NOT NULL', password: 'pass_hash IS NOT NULL' };
// Discord's picture hash is letters a-f, digits and an optional animated prefix ("a_"); anything else is no picture
const cleanAvatar = (a) => (AVATAR_HASH.test(a || '') ? a : '');

/** The account someone's Discord or Google opens, made if it is new. who: { provider, id, label, avatar } */
async function userFor(env, who) {
  const now = Date.now();
  if (who.provider === 'google') {
    await env.DB.prepare('INSERT INTO users (discord_id, google_id, google_label, created) VALUES (?, ?, ?, ?) ON CONFLICT(google_id) DO NOTHING')
      .bind(noDiscord(), who.id, who.label, now).run();
    return env.DB.prepare('UPDATE users SET google_label = ? WHERE google_id = ? RETURNING id').bind(who.label, who.id).first();
  }
  await env.DB.prepare('INSERT INTO users (discord_id, created) VALUES (?, ?) ON CONFLICT(discord_id) DO NOTHING').bind(who.id, now).run();
  return env.DB.prepare('UPDATE users SET discord_label = ?, avatar = ? WHERE discord_id = ? RETURNING id').bind(who.label, cleanAvatar(who.avatar), who.id).first();
}

/** Finish a sign-in: give this device a token for that account, and hand it to the waiting app. Returns the token. */
async function giveLogin(env, session, userId) {
  const now = Date.now();
  const token = randomToken();
  await env.DB.batch([
    // A browser is a "web" device: never listed as a PC or phone, never rung
    env.DB.prepare('INSERT INTO devices (user_id, token_hash, created, last_seen, kind) VALUES (?, ?, ?, ?, ?)')
      .bind(userId, await sha256(token), now, now, isWebSession(session) ? 'web' : ''),
    env.DB.prepare('UPDATE logins SET token = ? WHERE session = ?').bind(isWebSession(session) ? null : token, session),
  ]);
  return token;
}

/**
 * Signing in on a TV: the TV asks for a short code, shows it (and as a QR code), and then polls like any
 * app. Whoever opens /tv/<code> on a phone or computer is sent to the same sign-in page.
 */
const TV_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O or 1/I to mix up on a TV
const cleanTvCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

async function tvStart(env, body) {
  if (!validSession(body.session)) return fail(400, 'bad request');
  const now = Date.now();
  await env.DB.prepare('DELETE FROM logins WHERE created < ?').bind(now - LOGIN_TTL_MS).run();
  for (let tries = 0; tries < 5; tries++) {
    const raw = crypto.getRandomValues(new Uint8Array(8));
    const code = [...raw].map((b) => TV_CODE_ALPHABET[b % TV_CODE_ALPHABET.length]).join('');
    const made = await env.DB.prepare('INSERT OR IGNORE INTO logins (session, created, code) SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM logins WHERE code = ?)')
      .bind(body.session, now, code, code).run();
    if (made.meta.changes) return json({ code, expires: now + LOGIN_TTL_MS });
  }
  return fail(503, 'try again');
}

/** /tv: a box to type the code into; /tv/<code> carries on to the sign-in page. */
async function tvPage(env, url, code) {
  const typed = cleanTvCode(code || url.searchParams.get('code'));
  if (!typed) {
    return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Moonshine on TV</title>
<body style="${PAGE_STYLE}">
<form method="get" action="/tv" style="text-align:center;max-width:420px;padding:24px"><h1 style="color:#ec5a76;font-size:24px">Sign in on your TV</h1>
<p style="color:#b6a6bd">Type the code your TV is showing.</p>
<input name="code" autofocus autocomplete="off" autocapitalize="characters" maxlength="12" style="font-size:28px;letter-spacing:4px;text-align:center;width:100%;box-sizing:border-box;padding:12px;border-radius:14px;border:1px solid #3d2c40;background:#2b2134;color:#f7f1f3">
<button style="margin-top:16px;font-size:18px;padding:12px 28px;border:0;border-radius:24px;background:#c42847;color:#fff">Continue</button></form>`,
      { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
  }
  if (!/^[A-Z2-9]{8}$/.test(typed)) return page('That code didn’t work', 'Check the code on your TV and try again.', 400);
  if (!url.pathname.startsWith('/tv/')) return Response.redirect(`${url.origin}/tv/${typed}`, 302);
  const login = await env.DB.prepare('SELECT session, created FROM logins WHERE code = ?').bind(typed).first();
  if (!login || Date.now() - login.created > LOGIN_TTL_MS) return page('That code didn’t work', 'It may have run out. Ask your TV for a new one.', 410);
  await env.DB.prepare('UPDATE logins SET code = NULL WHERE session = ?').bind(login.session).run(); // a code works once
  return Response.redirect(`${url.origin}/auth/signin?session=${login.session}`, 302);
}

/** The ways to sign in that this service is set up for. */
const signInMethods = (env) => ({ discord: Boolean(env.DISCORD_CLIENT_ID && env.DISCORD_SECRET), google: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_SECRET), password: true });
const PROVIDER_NAMES = { discord: 'Discord', google: 'Google' };

async function openSession(env, session) {
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM logins WHERE created < ?').bind(now - LOGIN_TTL_MS),
    env.DB.prepare('INSERT OR IGNORE INTO logins (session, created) VALUES (?, ?)').bind(session, now),
  ]);
}

/** A sign-in (or link) still in progress, or null. */
async function openLogin(env, session) {
  if (!validSession(session)) return null;
  const login = await env.DB.prepare('SELECT session, created, token, error, link_user, linked FROM logins WHERE session = ?').bind(session).first();
  return login && Date.now() - login.created <= LOGIN_TTL_MS ? login : null;
}

/** A page of our own that nobody else may show inside theirs, with an address that is never passed on. */
const accountPage = (html) => new Response(html, { headers: {
  'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
} });

/** The sign-in page: every way in, or (for a link) "link this to your account?" before going to Discord or Google. */
async function signInPage(env, url) {
  const session = url.searchParams.get('session');
  if (!validSession(session)) return page('Sign-in link is broken', 'Start signing in again from Moonshine.', 400);
  const known = await openLogin(env, session);
  let link = null;
  if (known && known.link_user) {
    const provider = url.searchParams.get('link');
    const user = await env.DB.prepare('SELECT username FROM users WHERE id = ?').bind(known.link_user).first();
    if (!user || known.linked || !PROVIDER_NAMES[provider]) return page('That link has run out', 'Start again from Moonshine.', 410);
    link = { provider, name: PROVIDER_NAMES[provider], username: user.username || '' };
  } else {
    await openSession(env, session);
  }
  const data = JSON.stringify({ session, methods: signInMethods(env), link, web: isWebSession(session) }).replace(/</g, '\\u003c');
  return accountPage(SIGNIN_PAGE.replace('/*__DATA__*/null', () => data));
}

async function startLogin(env, url) {
  const session = url.searchParams.get('session');
  if (!validSession(session)) return page('Sign-in link is broken', 'Start signing in again from Moonshine.', 400);
  if (!env.DISCORD_CLIENT_ID) return page('Discord sign-in isn’t set up yet', 'The Moonshine service is missing its Discord app.', 503);
  await openSession(env, session);
  const discord = new URL('https://discord.com/oauth2/authorize');
  discord.search = new URLSearchParams({
    client_id: env.DISCORD_CLIENT_ID,
    response_type: 'code',
    scope: 'identify',
    redirect_uri: `${url.origin}/auth/discord/callback`,
    state: session,
    prompt: 'consent', // always Discord's own Authorize screen, so you see (and can switch) which account it is
  }).toString();
  return Response.redirect(discord.toString(), 302);
}

async function startGoogle(env, url) {
  const session = url.searchParams.get('session');
  if (!validSession(session)) return page('Sign-in link is broken', 'Start signing in again from Moonshine.', 400);
  if (!signInMethods(env).google) return page('Google sign-in isn’t set up yet', 'Sign in another way for now.', 503);
  await openSession(env, session);
  const google = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  google.search = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    response_type: 'code',
    scope: 'openid email',
    redirect_uri: `${url.origin}/auth/google/callback`,
    state: session,
    prompt: 'select_account', // people often have several Google accounts
  }).toString();
  return Response.redirect(google.toString(), 302);
}

/** Discord: who the code belongs to { id, label, avatar }, or null. */
async function discordWho(env, url, code) {
  const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.DISCORD_CLIENT_ID,
      client_secret: env.DISCORD_SECRET,
      grant_type: 'authorization_code',
      code,
      redirect_uri: `${url.origin}/auth/discord/callback`,
    }),
  });
  const grant = tokenRes.ok ? await tokenRes.json() : null;
  const meRes = grant && await fetch('https://discord.com/api/users/@me', { headers: { Authorization: `Bearer ${grant.access_token}` } });
  const user = meRes && meRes.ok ? await meRes.json() : null;
  if (!user || !/^\d{5,25}$/.test(String(user.id || ''))) return null;
  return { id: `discord:${user.id}`, label: cleanText(user.username, 40), avatar: user.avatar || '' };
}

/** "dani@example.com" as "da…@example.com": enough to know which account it is. */
const maskEmail = (e) => {
  const m = /^([^@\s]+)@([^@\s]+)$/.exec(cleanText(e, 120));
  return m ? `${m[1].slice(0, 2)}…@${m[2]}` : '';
};

/**
 * Google: who the code belongs to { id, label }, or null. The id token comes straight from Google over HTTPS, so (as
 * Google's guide says) its signature needs no check; who it is from, who it is for and its age still do.
 */
async function googleWho(env, url, code) {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_SECRET,
      grant_type: 'authorization_code',
      code,
      redirect_uri: `${url.origin}/auth/google/callback`,
    }),
  });
  const grant = res.ok ? await res.json() : null;
  return googleIdentity(env, grant && grant.id_token);
}

function googleIdentity(env, idToken) {
  let c;
  try {
    const part = String(idToken).split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    c = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(part), (x) => x.charCodeAt(0))));
  } catch {
    return null;
  }
  if (!['https://accounts.google.com', 'accounts.google.com'].includes(c.iss) || c.aud !== env.GOOGLE_CLIENT_ID) return null;
  if (!(Number(c.exp) * 1000 > Date.now()) || !/^\d{5,255}$/.test(String(c.sub || ''))) return null;
  return { id: String(c.sub), label: maskEmail(c.email) };
}

/** Discord or Google sent someone back here: sign them in, or link it to the account that asked. */
async function providerCallback(env, ctx, url, provider) {
  const session = url.searchParams.get('state');
  const code = url.searchParams.get('code');
  const name = PROVIDER_NAMES[provider];
  if (!validSession(session)) return page('Sign-in link is broken', 'Start signing in again from Moonshine.', 400);
  const login = await openLogin(env, session);
  if (!login) return page('That sign-in expired', 'Start signing in again from Moonshine.', 410);
  if (!code) {
    await env.DB.prepare('UPDATE logins SET error = ? WHERE session = ?').bind('cancelled', session).run();
    return page(login.link_user ? 'Nothing was linked' : 'Sign-in cancelled', 'You can close this tab.');
  }
  const who = await (provider === 'google' ? googleWho : discordWho)(env, url, code).catch(() => null);
  if (!who) {
    await env.DB.prepare('UPDATE logins SET error = ? WHERE session = ?').bind(login.link_user ? `${name} didn’t answer as expected. Try again.` : provider, session).run();
    return page(`${name} sign-in failed`, 'Close this tab and try again from Moonshine.', 502);
  }
  return finishProvider(env, ctx, url, login, { provider, ...who });
}

async function finishProvider(env, ctx, url, login, who) {
  if (login.link_user) return finishLink(env, ctx, login, who);
  const user = await userFor(env, who);
  const token = await giveLogin(env, login.session, user.id);
  if (isWebSession(login.session)) return finishWebLogin(env, url, login.session, token);
  return page('You’re signed in', 'Go back to Moonshine. You can close this tab.');
}

/** Link a Discord or Google account to the Moonshine account that started this. */
async function finishLink(env, ctx, login, who) {
  const name = PROVIDER_NAMES[who.provider];
  const refuse = async (error) => {
    await env.DB.prepare('UPDATE logins SET error = ? WHERE session = ?').bind(error, login.session).run();
    return page('Nothing was linked', esc(error), 409);
  };
  if (login.linked || login.error) return page('That link has run out', 'Start again from Moonshine.', 410);
  const me = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(login.link_user).first();
  if (!me || me.banned || me.guest) return refuse('That Moonshine account isn’t there any more.');
  const col = who.provider === 'google' ? 'google_id' : 'discord_id';
  const other = await env.DB.prepare(`SELECT id, username, banned FROM users WHERE ${col} = ?`).bind(who.id).first();
  if (other && other.id !== me.id) {
    if (other.username || other.banned) {
      return refuse(`That ${name} account already opens another Moonshine account${other.username ? ` (${other.username})` : ''}. To move it here, sign in to that one and unlink or delete it first.`);
    }
    // Made by signing in with it once and never used (no username, so no friends): it only stood in the way
    await deleteAccount(env, ctx, other.id);
  }
  if (!other || other.id !== me.id) {
    let done;
    try {
      done = who.provider === 'google'
        ? await env.DB.prepare('UPDATE users SET google_id = ?, google_label = ? WHERE id = ? AND google_id IS NULL').bind(who.id, who.label, me.id).run()
        : await env.DB.prepare(`UPDATE users SET discord_id = ?, discord_label = ?, avatar = ? WHERE id = ? AND NOT ${SQL_HAS.discord}`).bind(who.id, who.label, cleanAvatar(who.avatar), me.id).run();
    } catch { /* someone else's account took it this very moment */ }
    if (!done || !done.meta.changes) return refuse(`This account already has a ${name} account linked. Unlink it first.`);
  }
  await env.DB.prepare('UPDATE logins SET linked = 1 WHERE session = ?').bind(login.session).run();
  ctx.waitUntil(notifyFriends(env, me.id)); // a Discord picture may have come with it
  return page(`${name} is linked`, 'Go back to Moonshine. You can close this tab.');
}

/** Local testing only (wrangler dev with DEV_LOGIN=1 in .dev.vars): sign in (or link) without Discord or Google. */
async function devLogin(env, ctx, url) {
  if (env.DEV_LOGIN !== '1') return fail(404, 'not found');
  const session = url.searchParams.get('session');
  const id = url.searchParams.get('id') || '';
  if (!validSession(session) || !/^[a-z0-9]{1,20}$/.test(id)) return fail(400, 'bad request');
  await openSession(env, session);
  const google = url.searchParams.get('as') === 'google';
  return finishProvider(env, ctx, url, await openLogin(env, session), google
    ? { provider: 'google', id: `dev${id}`, label: maskEmail(`${id}@example.com`) } : { provider: 'discord', id: `dev:${id}`, label: id, avatar: '' });
}

// ---- Username and password ------------------------------------------------------------------------------

const guardOf = (env, key) => env.GUARD.get(env.GUARD.idFromName(key));
const QUARTER_MS = 15 * 60 * 1000;
const TOO_MANY = 'Too many tries. Wait 15 minutes, or sign in another way.';

/** Where a request comes from, for counting tries (one home's IPv6 addresses count as one). */
function addressOf(request) {
  const ip = request.headers.get('CF-Connecting-IP') || 'local';
  return ip.includes(':') ? ip.split(':').slice(0, 4).join(':') : ip;
}

/**
 * Whether this address may try this account's password now. Counted per address and account, so someone guessing from
 * elsewhere doesn't lock the owner out; the account's own total is only there to stop a large attack.
 */
async function mayTry(env, request, name) {
  const from = addressOf(request);
  if (!(await guardOf(env, `ip:${from}`).allow([{ key: 'tries', max: 40, ms: QUARTER_MS }]))) return false;
  return guardOf(env, `user:${name}`).allow([{ key: from, max: 10, ms: QUARTER_MS }, { key: 'all', max: 300, ms: 60 * 60 * 1000 }]);
}

/** A sign-in in progress that a password may finish (never one that links Discord or Google). */
async function passwordSession(env, body) {
  const login = await openLogin(env, body.session);
  return login && !login.link_user && !login.token ? login : null;
}
const SESSION_GONE = 'This sign-in page has run out. Go back to Moonshine and start again.';

/** Signed in with a password: { next } is where a browser goes with its login; an app is waiting for it already. */
async function passwordLogin(env, url, login, userId, extra = {}) {
  const token = await giveLogin(env, login.session, userId);
  const next = isWebSession(login.session) ? (await finishWebLogin(env, url, login.session, token)).headers.get('Location') : '';
  return json({ ok: true, next, ...extra });
}

async function passwordSignIn(env, url, request, body) {
  const login = await passwordSession(env, body);
  if (!login) return fail(410, SESSION_GONE);
  const name = String(body.username || '').trim().toLowerCase();
  if (!USERNAME.test(name) || !body.password) return fail(400, 'Type your username and password.');
  if (!(await mayTry(env, request, name))) return fail(429, TOO_MANY);
  const user = await env.DB.prepare('SELECT id, pass_hash FROM users WHERE username_lower = ? AND guest = 0').bind(name).first();
  const guard = guardOf(env, `user:${name}`);
  if (!(await guard.verify(cleanPassword(body.password).slice(0, 256), user && user.pass_hash))) {
    return fail(403, 'That username and password don’t match. If you made your account with Discord or Google, use that button.');
  }
  await guard.forget(addressOf(request));
  return passwordLogin(env, url, login, user.id);
}

const usernameProblem = (name) => (!USERNAME.test(name) ? 'Usernames are 3–20 letters, numbers, dots, dashes or underscores.'
  : RESERVED.has(name.toLowerCase()) ? 'That username is taken.' : '');

async function passwordSignUp(env, url, request, body) {
  const login = await passwordSession(env, body);
  if (!login) return fail(410, SESSION_GONE);
  const name = String(body.username || '').trim();
  const problem = usernameProblem(name) || passwordProblem(body.password, name);
  if (problem) return fail(400, problem);
  if (await userByName(env, name)) return fail(409, 'That username is taken.');
  if (!(await guardOf(env, `ip:${addressOf(request)}`).allow([{ key: 'signups', max: 10, ms: 60 * 60 * 1000 }]))) return fail(429, 'Too many new accounts from here. Try again in an hour.');
  const hash = await guardOf(env, `user:${name.toLowerCase()}`).hash(cleanPassword(body.password));
  const recovery = newRecoveryCode();
  let user;
  try {
    user = await env.DB.prepare('INSERT INTO users (discord_id, username, username_lower, pass_hash, recovery_hash, created) VALUES (?, ?, ?, ?, ?, ?) RETURNING id')
      .bind(noDiscord(), name, name.toLowerCase(), hash, await sha256(cleanRecoveryCode(recovery)), Date.now()).first();
  } catch {
    return fail(409, 'That username is taken.');
  }
  return passwordLogin(env, url, login, user.id, { recovery });
}

/** Forgot the password: the recovery code sets a new one (and is replaced by a new code). */
async function passwordReset(env, url, request, body) {
  const login = await passwordSession(env, body);
  if (!login) return fail(410, SESSION_GONE);
  const name = String(body.username || '').trim().toLowerCase();
  const code = cleanRecoveryCode(body.recovery);
  if (!USERNAME.test(name) || !code) return fail(400, 'Type your username and your recovery code.');
  const problem = passwordProblem(body.password, name);
  if (problem) return fail(400, problem);
  // Counted apart from password tries: someone who used those up on a forgotten password can still use their code
  if (!(await guardOf(env, `ip:${addressOf(request)}`).allow([{ key: 'resets', max: 20, ms: QUARTER_MS }]))) return fail(429, 'Too many tries. Wait 15 minutes.');
  const used = await sha256(code);
  const user = await env.DB.prepare('SELECT id FROM users WHERE username_lower = ? AND guest = 0 AND pass_hash IS NOT NULL AND recovery_hash = ?').bind(name, used).first();
  if (!user) return fail(403, 'That username and recovery code don’t match.');
  const guard = guardOf(env, `user:${name}`);
  const recovery = newRecoveryCode();
  const done = await env.DB.prepare('UPDATE users SET pass_hash = ?, recovery_hash = ? WHERE id = ? AND recovery_hash = ?')
    .bind(await guard.hash(cleanPassword(body.password)), await sha256(cleanRecoveryCode(recovery)), user.id, used).run();
  if (!done.meta.changes) return fail(403, 'That recovery code was just used.');
  await guard.forget(addressOf(request));
  return passwordLogin(env, url, login, user.id, { recovery });
}

// ---- Your account: the ways into it, and deleting it -----------------------------------------------------

async function accountInfo(env, me) {
  const u = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(me.user_id).first();
  return json({
    username: u.username || '',
    discord: hasDiscord(u) ? { label: u.discord_label } : null,
    google: u.google_id ? { label: u.google_label } : null,
    password: Boolean(u.pass_hash),
    available: signInMethods(env),
  });
}

/** Start linking Discord or Google: the page to open in a browser, and the session to ask about afterwards. */
async function startLink(env, me, url, body) {
  const provider = String(body.provider || '');
  if (!Object.hasOwn(PROVIDER_NAMES, provider)) return fail(400, 'bad request');
  if (!signInMethods(env)[provider] && env.DEV_LOGIN !== '1') return fail(503, `${PROVIDER_NAMES[provider]} isn’t set up on Moonshine’s service yet.`);
  const u = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(me.user_id).first();
  if (provider === 'google' ? u.google_id : hasDiscord(u)) return fail(409, `${PROVIDER_NAMES[provider]} is already linked.`);
  const session = randomToken(24);
  await env.DB.prepare('INSERT INTO logins (session, created, link_user) VALUES (?, ?, ?)').bind(session, Date.now(), me.user_id).run();
  return json({ session, url: `${url.origin}/auth/signin?session=${session}&link=${provider}` });
}

async function linkState(env, me, url) {
  const login = await openLogin(env, url.searchParams.get('session'));
  if (!login || login.link_user !== me.user_id) return json({ error: 'That took too long. Try again.' });
  if (login.linked) return json({ linked: true });
  return json(login.error ? { error: login.error === 'cancelled' ? 'Nothing was linked.' : login.error } : { pending: true });
}

const LAST_WAY_IN = 'That’s the only way into your account. Add another one first.';

/** Unlink Discord or Google, or remove the password. The database itself refuses to remove the last way in. */
async function unlink(env, ctx, me, body) {
  const provider = String(body.provider || '');
  if (!Object.hasOwn(SQL_HAS, provider)) return fail(400, 'bad request');
  const others = Object.keys(SQL_HAS).filter((k) => k !== provider).map((k) => SQL_HAS[k]).join(' OR ');
  const set = { discord: "discord_id = ?2, discord_label = '', avatar = ''", google: "google_id = NULL, google_label = ''", password: 'pass_hash = NULL, recovery_hash = NULL' }[provider];
  const done = await env.DB.prepare(`UPDATE users SET ${set} WHERE id = ?1 AND ${SQL_HAS[provider]} AND (${others})`)
    .bind(...(provider === 'discord' ? [me.user_id, noDiscord()] : [me.user_id])).run();
  if (!done.meta.changes) {
    const there = await env.DB.prepare(`SELECT 1 AS ok FROM users WHERE id = ? AND ${SQL_HAS[provider]}`).bind(me.user_id).first();
    return there ? fail(409, LAST_WAY_IN) : accountInfo(env, me); // already gone
  }
  if (provider === 'discord') ctx.waitUntil(notifyFriends(env, me.user_id)); // its picture went with it
  return accountInfo(env, me);
}

/** Check this account's password where one is needed: null if it is right (or there is none), else the refusal. */
async function checkOwnPassword(env, request, me, password) {
  const u = await env.DB.prepare('SELECT username_lower, pass_hash FROM users WHERE id = ?').bind(me.user_id).first();
  if (!u.pass_hash) return null;
  if (!password) return fail(400, 'Type your current password.');
  if (!(await mayTry(env, request, u.username_lower))) return fail(429, 'Too many tries. Wait 15 minutes.');
  const guard = guardOf(env, `user:${u.username_lower}`);
  if (!(await guard.verify(cleanPassword(password).slice(0, 256), u.pass_hash))) return fail(403, 'That isn’t your current password.');
  await guard.forget(addressOf(request));
  return null;
}

/** Add a password (once there is a username to use it with), or change it. */
async function setPassword(env, request, me, body) {
  if (!me.username) return fail(400, 'Pick a username first.');
  const problem = passwordProblem(body.password, me.username);
  if (problem) return fail(400, problem);
  const wrong = await checkOwnPassword(env, request, me, body.current);
  if (wrong) return wrong;
  const recovery = newRecoveryCode();
  await env.DB.prepare('UPDATE users SET pass_hash = ?, recovery_hash = ? WHERE id = ?')
    .bind(await guardOf(env, `user:${me.username.toLowerCase()}`).hash(cleanPassword(body.password)), await sha256(cleanRecoveryCode(recovery)), me.user_id).run();
  return json({ ok: true, recovery });
}

async function newRecovery(env, request, me, body) {
  const wrong = await checkOwnPassword(env, request, me, body.password);
  if (wrong) return wrong;
  const recovery = newRecoveryCode();
  const done = await env.DB.prepare('UPDATE users SET recovery_hash = ? WHERE id = ? AND pass_hash IS NOT NULL').bind(await sha256(cleanRecoveryCode(recovery)), me.user_id).run();
  return done.meta.changes ? json({ ok: true, recovery }) : fail(400, 'Your account has no password.');
}

/** Delete your account for good: the username typed out (or DELETE without one), and the password if there is one. */
async function deleteMyAccount(env, ctx, request, me, body) {
  const typed = String(body.username || '').trim();
  if (typed.toLowerCase() !== (me.username || 'DELETE').toLowerCase()) return fail(400, me.username ? 'That isn’t your username. Type it exactly to delete your account.' : 'Type DELETE to delete your account.');
  const wrong = await checkOwnPassword(env, request, me, body.password);
  if (wrong) return wrong;
  await deleteAccount(env, ctx, me.user_id, me.device_id);
  return json({ ok: true });
}

/** Everything the service knows about someone, gone. `by`: the device that asked (it knows already). */
async function deleteAccount(env, ctx, id, by = 0) {
  const user = await env.DB.prepare('SELECT username FROM users WHERE id = ?').bind(id).first();
  if (!user) return;
  const { results: rows } = await env.DB.prepare('SELECT CASE WHEN a = ?1 THEN b ELSE a END AS other FROM friends WHERE a = ?1 OR b = ?1').bind(id).all();
  // First what other people are in the middle of with them: parties and invite links end as they would by hand
  const { results: hosted } = await env.DB.prepare('SELECT * FROM parties WHERE host_user = ?').bind(id).all();
  for (const p of hosted) await closeParty(env, p, 'closed');
  const { results: joined } = await env.DB.prepare('SELECT party FROM party_members WHERE user = ?').bind(id).all();
  for (const m of joined) await removeMember(env, m.party, id, 'left');
  const { results: invites } = await env.DB.prepare("SELECT * FROM invites WHERE host_user = ? AND status != 'ended'").bind(id).all();
  for (const inv of invites) await finishInvite(env, inv, 'revoked');
  // Then every row, all or nothing
  const del = (sql, ...args) => env.DB.prepare(`DELETE FROM ${sql}`).bind(...(args.length ? args : [id]));
  await env.DB.batch([
    del('hub_tickets WHERE user_id = ?'),
    del('turn_log WHERE device_id IN (SELECT id FROM devices WHERE user_id = ?)'),
    del('devices WHERE user_id = ?'),
    del('friends WHERE a = ?1 OR b = ?1'),
    del('nicknames WHERE owner = ?1 OR friend = ?1'),
    del('message_log WHERE sender = ?'),
    del('pending_messages WHERE recipient = ?1 OR sender = ?2', id, user.username || ''),
    del('invites WHERE host_user = ?'),
    del('pc_names WHERE user_id = ?'),
    del('pc_volumes WHERE user_id = ?'),
    del('user_games WHERE user_id = ?'),
    del('party_members WHERE user = ?'),
    del('parties WHERE host_user = ?'),
    del('blocks WHERE owner = ?1 OR blocked = ?1'),
    del('reports WHERE reporter = ?1 OR target = ?1'),
    del('problem_reports WHERE user_id = ?'),
    del('logins WHERE link_user = ?'),
    del('users WHERE id = ?'),
  ]);
  // Last, its live links: the other devices hear why, and nothing stays behind (synced settings)
  await hubOf(env, id).fetch(`https://hub/wipe?by=${by}`, { method: 'POST' }).catch((err) => console.error('wipe', err && err.message));
  ctx.waitUntil(notifyUsers(env, rows.map((r) => r.other)));
}

async function pollLogin(env, url) {
  const session = url.searchParams.get('session');
  if (!validSession(session) || isWebSession(session)) return fail(400, 'bad session');
  const login = await openLogin(env, session);
  if (!login || login.link_user) return fail(410, 'expired');
  if (login.error) {
    await env.DB.prepare('DELETE FROM logins WHERE session = ?').bind(session).run();
    return fail(401, login.error);
  }
  if (!login.token) return json({ pending: true });
  await env.DB.prepare('DELETE FROM logins WHERE session = ?').bind(session).run();
  const who = await env.DB.prepare(
    'SELECT u.username FROM devices d JOIN users u ON u.id = d.user_id WHERE d.token_hash = ?',
  ).bind(await sha256(login.token)).first();
  return json({ token: login.token, username: who ? who.username : null });
}

async function setUsername(env, ctx, me, body) {
  const name = String(body.name || '').trim();
  const problem = usernameProblem(name);
  if (problem) return fail(USERNAME.test(name) ? 409 : 400, problem);
  try {
    await env.DB.prepare('UPDATE users SET username = ?, username_lower = ? WHERE id = ?')
      .bind(name, name.toLowerCase(), me.user_id).run();
  } catch {
    return fail(409, 'That username is taken.');
  }
  ctx.waitUntil(notifyFriends(env, me.user_id));
  return json({ username: name });
}

function cleanAddrs(addrs) {
  if (!Array.isArray(addrs)) return [];
  return [...new Set(addrs.filter((a) => typeof a === 'string' && a.length <= 64 && /^[0-9a-fA-F.:]+$/.test(a)))].slice(0, 8);
}

/** What friends see of a device; a report that changes it (or brings it back online) is news. */
const deviceView = (d, now) => JSON.stringify([d.name, d.host_uuid, d.port, d.addrs, d.public_ip, Boolean(d.hosting),
  Boolean(d.busy), d.guests, Boolean(d.tunnel), d.version, d.game, d.kind, Boolean(d.dnd), now - d.last_seen < ONLINE_MS]);

async function presence(env, ctx, me, body, request) {
  const publicIp = request.headers.get('CF-Connecting-IP') || '';
  const now = Date.now();
  const kind = body.kind === 'tv' ? 'tv' : body.kind === 'phone' ? 'phone' : '';
  const live = body.live === true; // the app's live link is up: no check-ins until it drops
  const phone = kind !== ''; // Moonshine for Android (a phone or a TV): it only watches, so it never hosts
  const cols = 'name, host_uuid, port, addrs, public_ip, hosting, busy, guests, tunnel, version, game, kind, dnd, last_seen';
  const before = await env.DB.prepare(`SELECT ${cols} FROM devices WHERE id = ?`).bind(me.device_id).first();
  const next = {
    name: String(body.name || '').slice(0, 64),
    host_uuid: phone ? '' : String(body.hostUuid || '').slice(0, 64),
    port: Math.min(Math.max(Number(body.port) || 47989, 1), 65535),
    addrs: JSON.stringify(cleanAddrs(body.addrs)),
    public_ip: publicIp,
    hosting: !phone && body.hosting ? 1 : 0,
    busy: (phone ? body.idle : body.busy) ? 1 : 0, // a phone or TV: Moonshine is running, but not on screen
    guests: phone ? 0 : Math.min(Math.max(Number(body.guests) || 0, 0), 64),
    tunnel: body.tunnel ? 1 : 0,
    version: /^\d{1,4}(\.\d{1,4}){2,7}(-[\w.]{1,20})?$/.test(String(body.version || '')) ? String(body.version) : '',
    game: phone ? '' : cleanText(body.game, 80),
    kind,
    dnd: body.dnd ? 1 : 0,
  };
  // Nothing changed and the last write is recent: a report like that is only "still here". Writing it every
  // minute is what uses up the database's write budget, so it is written every few minutes instead (a device
  // counts as online for ONLINE_MS, much longer than PRESENCE_WRITE_MS plus the time between reports).
  const linked = before && before.last_seen >= LINKED_FLOOR;
  if (before && (live ? linked : !linked && now - before.last_seen < PRESENCE_WRITE_MS) && Object.keys(next).every((k) => before[k] === next[k])) {
    return json({ ok: true, publicIp });
  }
  const after = await env.DB.prepare(
    `UPDATE devices SET name = ?, host_uuid = ?, port = ?, addrs = ?, public_ip = ?, hosting = ?, busy = ?, guests = ?, tunnel = ?, version = ?, game = ?, kind = ?, dnd = ?, last_seen = ?
     WHERE id = ? RETURNING ${cols}`,
  ).bind(
    next.name, next.host_uuid, next.port, next.addrs, next.public_ip, next.hosting, next.busy, next.guests, next.tunnel,
    next.version, next.game, next.kind, next.dnd, live && await hasLink(env, me) ? LINKED_SEEN : now, me.device_id,
  ).first();
  // Its first report since signing in: if it was signed out before, PCs that haven't heard yet mustn't unpair it now
  if (before && !before.name && next.name) ctx.waitUntil(hubOf(env, me.user_id).fetch('https://hub/returned', { method: 'POST', body: JSON.stringify({ name: next.name }) }));
  if (!before || !after || deviceView(before, now) !== deviceView(after, now)) ctx.waitUntil(notifyFriends(env, me.user_id));
  if (next.game && (!before || before.game !== next.game)) ctx.waitUntil(rememberGame(env, me.user_id, next.game, now));
  return json({ ok: true, publicIp });
}

const hubOf = (env, userId) => env.HUB.get(env.HUB.idFromName(String(userId)));

/**
 * Take devices of one account off it: their logins stop working, they leave everyone's lists, a party one of them
 * hosts closes, and the account's PCs are told to unpair them. Used for signing out, here or from another device.
 */
async function removeDevices(env, ctx, userId, devices) {
  const { results: all } = await env.DB.prepare("SELECT id, name FROM devices WHERE user_id = ? AND kind != 'web'").bind(userId).all();
  const kept = new Set(all.filter((d) => !devices.some((x) => x.id === d.id)).map((d) => d.name)); // PCs know devices by name: a namesake stays paired
  for (const d of devices) {
    const party = await env.DB.prepare('SELECT * FROM parties WHERE host_device = ?').bind(d.id).first();
    if (party) await closeParty(env, party, 'closed');
  }
  await env.DB.batch(devices.flatMap((d) => [
    env.DB.prepare('DELETE FROM hub_tickets WHERE device_id = ?').bind(d.id),
    env.DB.prepare('DELETE FROM devices WHERE id = ? AND user_id = ?').bind(d.id, userId),
  ]));
  ctx.waitUntil((async () => {
    await hubOf(env, userId).fetch('https://hub/removed', { method: 'POST', body: JSON.stringify(devices.map((d) => ({ id: d.id, name: d.kind === 'web' || kept.has(d.name) ? '' : d.name }))) });
    await notifyFriends(env, userId);
  })().catch((err) => console.error('removed', err && err.message)));
}

/** A device with its older sign-ins: lists hide those behind it (listFriends), so they would show up again once it is gone. */
const withOlder = (all, it) => all.filter((d) => d === it || (it.kind !== 'web' && d.kind === it.kind && d.last_seen <= it.last_seen && Date.now() - d.last_seen >= ONLINE_MS
  && ((it.host_uuid && d.host_uuid === it.host_uuid) || (it.name && d.name === it.name))));
const devicesOf = async (env, userId) => (await env.DB.prepare('SELECT id, name, kind, host_uuid, last_seen FROM devices WHERE user_id = ?').bind(userId).all()).results;

async function signOut(env, ctx, me) {
  const all = await devicesOf(env, me.user_id);
  await removeDevices(env, ctx, me.user_id, withOlder(all, all.find((d) => d.id === me.device_id)));
  return json({ ok: true });
}

/** Sign out one of your own other devices (lost, stolen, given away), or with `web` every other browser. */
async function signOutDevice(env, ctx, me, body) {
  const mine = (await devicesOf(env, me.user_id)).filter((d) => d.id !== me.device_id);
  const it = mine.find((d) => d.id === Number(body.device));
  const gone = body.web === true ? mine.filter((d) => d.kind === 'web') : it ? withOlder(mine, it) : [];
  if (!gone.length) return fail(404, 'That device isn’t signed in any more.');
  await removeDevices(env, ctx, me.user_id, gone);
  return json({ ok: true });
}

/** Whether this device's live link is really up (one that dropped a moment ago must not count as online until 2100). */
async function hasLink(env, me) {
  const res = await hubOf(env, me.user_id).fetch(`https://hub/linked?device=${me.device_id}`);
  return (await res.json()).linked;
}

const GAMES_KEPT = 40;

/** Counts a game the person started playing, for their profile (a PC only reports a game when they share it). */
async function rememberGame(env, userId, game, now) {
  if (/^desktop$/i.test(game)) return; // the desktop is not a game
  await env.DB.batch([
    env.DB.prepare('INSERT INTO user_games (user_id, game, plays, last) VALUES (?1, ?2, 1, ?3) ON CONFLICT(user_id, game) DO UPDATE SET plays = plays + 1, last = ?3').bind(userId, game, now),
    env.DB.prepare('DELETE FROM user_games WHERE user_id = ?1 AND game NOT IN (SELECT game FROM user_games WHERE user_id = ?1 ORDER BY last DESC LIMIT ?2)').bind(userId, GAMES_KEPT),
  ]);
}

/** A friend's profile: what they play most and played lately. Only friends can see it. */
async function friendProfile(env, me, url) {
  const name = String(url.searchParams.get('username') || '');
  const them = name.toLowerCase() === String(me.username || '').toLowerCase() ? { id: me.user_id, username: me.username } : await acceptedFriend(env, me, name);
  if (!them) return fail(404, 'They aren’t on your friends list.');
  const [fav, recent] = await env.DB.batch([
    env.DB.prepare("SELECT game, plays FROM user_games WHERE user_id = ? AND game <> 'Desktop' COLLATE NOCASE ORDER BY plays DESC, last DESC LIMIT 5").bind(them.id),
    env.DB.prepare("SELECT game, last FROM user_games WHERE user_id = ? AND game <> 'Desktop' COLLATE NOCASE ORDER BY last DESC LIMIT 5").bind(them.id),
  ]);
  return json({ username: them.username, favourites: fav.results, recent: recent.results });
}

/** A problem report from inside the app: what happened, the version and the app's recent log. Read by hand. */
async function reportProblem(env, ctx, me, body) {
  const recent = await env.DB.prepare('SELECT COUNT(*) AS n FROM problem_reports WHERE user_id = ? AND created > ?').bind(me.user_id, Date.now() - 3600000).first();
  if (recent.n >= 5) return fail(429, 'You have sent a few reports already. Try again in a while.');
  const platform = ['pc', 'phone', 'tv', 'web'].includes(body.platform) ? body.platform : 'pc';
  const version = /^\d{1,4}(\.\d{1,4}){2,7}$/.test(String(body.version || '')) ? String(body.version) : '';
  await env.DB.prepare('INSERT INTO problem_reports (user_id, platform, version, note, log, created) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(me.user_id, platform, version, cleanText(body.note, 1000), String(body.log || '').slice(-20000), Date.now()).run(); // the database keeps the end; Discord gets it all
  if (env.REPORT_WEBHOOK) ctx.waitUntil(sendReportToDiscord(env, me, platform, version, body));
  return json({ ok: true });
}

/** Posts a report to your private Discord channel (secret REPORT_WEBHOOK): an embed with the note, who and what, and the log as a file. */
async function sendReportToDiscord(env, me, platform, version, body) {
  try {
    const note = cleanText(body.note, 1000) || '(no note)';
    const log = String(body.log || '').slice(-8 * 1024 * 1024);
    const device = { pc: '🖥️ PC', phone: '📱 Phone', tv: '📺 TV', web: '🌐 Browser' }[platform] || platform;
    const fields = [
      { name: 'From', value: me.username || 'unknown', inline: true },
      { name: 'Device', value: device, inline: true },
      { name: 'Version', value: version || 'unknown', inline: true },
    ];
    const form = new FormData();
    form.append('payload_json', JSON.stringify({
      username: 'Moonshine reports',
      allowed_mentions: { parse: [] },
      embeds: [{
        title: '⚠️ Problem report',
        description: '>>> ' + note,
        color: 0xe5384f,
        fields,
        footer: { text: 'Full log attached below' },
        timestamp: new Date().toISOString(),
      }],
    }));
    form.append('files[0]', new Blob([log || '(no log)'], { type: 'text/plain' }), 'log.txt');
    await fetch(env.REPORT_WEBHOOK, { method: 'POST', body: form });
  } catch { /* the report is saved in the database either way */ }
}

/** Your own name for a PC, kept for all your devices ('' puts the PC's own name back). */
async function setPcName(env, me, body) {
  if (me.guest) return fail(403, 'Not available to guests.');
  const uuid = String(body.hostUuid || '');
  if (!/^[0-9A-Za-z-]{8,64}$/.test(uuid)) return fail(400, 'bad request');
  const name = cleanText(body.name, 60);
  if (!name) await env.DB.prepare('DELETE FROM pc_names WHERE user_id = ? AND host_uuid = ?').bind(me.user_id, uuid).run();
  else await env.DB.prepare('INSERT INTO pc_names (user_id, host_uuid, name) VALUES (?, ?, ?) ON CONFLICT(user_id, host_uuid) DO UPDATE SET name = excluded.name').bind(me.user_id, uuid, name).run();
  return json({ ok: true });
}

/**
 * Settings that follow your account (PC app, browser): what each one may hold. A device sends only what changed;
 * the newest change to each setting wins. Kept in the account's live-link object, not the database.
 */
const SETTING_CHECKS = {
  fps: (v) => typeof v === 'string' && /^([0-9]{2,3})?$/.test(v),
  bitrateMbps: (v) => typeof v === 'number' && v >= 0 && v <= 150,
  mouse: (v) => v === 'desktop' || v === 'game',
  joinSound: (v) => typeof v === 'string' && /^[a-z0-9-]{1,24}$/.test(v),
  overlayMode: (v) => v === 'off' || v === 'compact' || v === 'full',
  overlayCorner: (v) => typeof v === 'string' && /^[a-z-]{3,20}$/.test(v),
  overlayOpacity: (v) => Number.isInteger(v) && v >= 10 && v <= 100,
};
for (const k of ['joinNotice', 'joinSoundOn', 'callNoise', 'callMuteKey', 'streamButtonOn', 'friendAlerts', 'shareGame', 'discordStatus', 'muteOnFocusLoss', 'immersive', 'directMouse', 'autoReconnect']) {
  SETTING_CHECKS[k] = (v) => typeof v === 'boolean';
}

/** GET: every synced setting as { name: { v, t } }. POST { changes: { name: value } }: save those, return all. */
async function accountSettings(env, me, body, post) {
  if (me.guest) return fail(403, 'Not available to guests.');
  const changes = {};
  if (post) {
    for (const [k, v] of Object.entries(body.changes && typeof body.changes === 'object' ? body.changes : {})) {
      if (Object.hasOwn(SETTING_CHECKS, k) && SETTING_CHECKS[k](v)) changes[k] = v;
    }
  }
  const hub = hubOf(env, me.user_id);
  const res = await hub.fetch('https://hub/settings', { method: 'POST', body: JSON.stringify(changes) });
  return json({ settings: await res.json() });
}

/** Your volume boost for a PC (1 to 10; 1 = off), kept so your other devices play it the same. */
async function setPcVolume(env, me, body) {
  if (me.guest) return fail(403, 'Not available to guests.');
  const uuid = String(body.hostUuid || '');
  const boost = Math.round(Math.min(10, Math.max(1, Number(body.value) || 1)) * 100) / 100;
  if (!/^[0-9A-Za-z-]{8,64}$/.test(uuid)) return fail(400, 'bad request');
  if (boost === 1) await env.DB.prepare('DELETE FROM pc_volumes WHERE user_id = ? AND host_uuid = ?').bind(me.user_id, uuid).run();
  else await env.DB.prepare('INSERT INTO pc_volumes (user_id, host_uuid, boost) VALUES (?, ?, ?) ON CONFLICT(user_id, host_uuid) DO UPDATE SET boost = excluded.boost').bind(me.user_id, uuid, boost).run();
  return json({ ok: true });
}

async function userByName(env, name) {
  return env.DB.prepare('SELECT id, username FROM users WHERE username_lower = ?').bind(String(name || '').trim().toLowerCase()).first();
}

async function requestFriend(env, ctx, me, body) {
  if (!me.username) return fail(400, 'Pick a username first.');
  const them = await userByName(env, body.username);
  if (!them) return fail(404, 'No one has that username.');
  if (them.id === me.user_id) return fail(400, 'That’s you.');
  const mine = await env.DB.prepare('SELECT status FROM friends WHERE a = ? AND b = ?').bind(me.user_id, them.id).first();
  if (mine) return json({ status: mine.status === 'accepted' ? 'accepted' : 'outgoing' });
  const theirs = await env.DB.prepare('SELECT status FROM friends WHERE a = ? AND b = ?').bind(them.id, me.user_id).first();
  if (theirs) {
    // They already asked: asking back accepts
    await env.DB.prepare('UPDATE friends SET status = ? WHERE a = ? AND b = ?').bind('accepted', them.id, me.user_id).run();
    ctx.waitUntil(notifyUsers(env, [them.id]));
    return json({ status: 'accepted' });
  }
  const open = await env.DB.prepare('SELECT COUNT(*) AS n FROM friends WHERE a = ? AND status = ?').bind(me.user_id, 'pending').first();
  if (open.n >= MAX_PENDING_OUT) return fail(429, 'You have too many friend requests waiting. Cancel some first.');
  await env.DB.prepare('INSERT INTO friends (a, b, status, created) VALUES (?, ?, ?, ?)').bind(me.user_id, them.id, 'pending', Date.now()).run();
  ctx.waitUntil(notifyUsers(env, [them.id]));
  return json({ status: 'outgoing' });
}

async function respondFriend(env, ctx, me, body) {
  const them = await userByName(env, body.username);
  if (!them) return fail(404, 'No one has that username.');
  const stmt = body.accept
    ? env.DB.prepare('UPDATE friends SET status = ? WHERE a = ? AND b = ? AND status = ?').bind('accepted', them.id, me.user_id, 'pending')
    : env.DB.prepare('DELETE FROM friends WHERE a = ? AND b = ? AND status = ?').bind(them.id, me.user_id, 'pending');
  const res = await stmt.run();
  if (!res.meta.changes) return fail(404, 'That request is gone.');
  ctx.waitUntil(notifyUsers(env, [them.id]));
  return json({ status: body.accept ? 'accepted' : 'declined' });
}

async function removeFriend(env, ctx, me, body) {
  const them = await userByName(env, body.username);
  if (!them) return fail(404, 'No one has that username.');
  await env.DB.prepare('DELETE FROM friends WHERE (a = ? AND b = ?) OR (a = ? AND b = ?)')
    .bind(me.user_id, them.id, them.id, me.user_id).run();
  await env.DB.prepare('DELETE FROM nicknames WHERE (owner = ? AND friend = ?) OR (owner = ? AND friend = ?)')
    .bind(me.user_id, them.id, them.id, me.user_id).run();
  ctx.waitUntil(notifyUsers(env, [them.id, me.user_id]));
  return json({ ok: true });
}

async function areFriends(env, a, b) {
  return Boolean(await env.DB.prepare(
    "SELECT 1 AS ok FROM friends WHERE status = 'accepted' AND ((a = ?1 AND b = ?2) OR (a = ?2 AND b = ?1))",
  ).bind(a, b).first());
}

async function acceptedFriend(env, me, username) {
  const them = await userByName(env, username);
  if (!them || them.id === me.user_id) return null;
  return (await areFriends(env, me.user_id, them.id)) ? them : null;
}

async function setNickname(env, ctx, me, body) {
  const them = await acceptedFriend(env, me, body.username);
  if (!them) return fail(404, 'They aren’t on your friends list.');
  const nick = cleanText(body.nickname, NICKNAME_MAX);
  if (nick) {
    await env.DB.prepare('INSERT INTO nicknames (owner, friend, nick) VALUES (?, ?, ?) ON CONFLICT (owner, friend) DO UPDATE SET nick = excluded.nick')
      .bind(me.user_id, them.id, nick).run();
  } else {
    await env.DB.prepare('DELETE FROM nicknames WHERE owner = ? AND friend = ?').bind(me.user_id, them.id).run();
  }
  ctx.waitUntil(notifyUsers(env, [me.user_id])); // your other PCs show it too
  return json({ nickname: nick });
}

const PENDING_MAX = 50; // held messages per person
const PENDING_KEEP_MS = 14 * 24 * 60 * 60 * 1000;

/** Messages, invites, file offers and "play on TV" share one limit per person. */
async function sentTooMuch(env, userId, now) {
  const sent = await env.DB.prepare('SELECT COUNT(*) AS n FROM message_log WHERE sender = ? AND at > ?').bind(userId, now - 60000).first();
  return sent.n >= MESSAGES_PER_MINUTE;
}

async function countSend(env, userId, now) {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM message_log WHERE at < ?').bind(now - 60000),
    env.DB.prepare('INSERT INTO message_log (sender, at) VALUES (?, ?)').bind(userId, now),
  ]);
}

/** A quick message, pushed to the friend's online PCs. If they're offline it waits (a few days) until Moonshine connects. */
async function sendMessage(env, me, body) {
  if (!me.username) return fail(400, 'Pick a username first.');
  const them = await acceptedFriend(env, me, body.username);
  if (!them) return fail(404, 'They aren’t on your friends list.');
  const text = cleanText(body.text, MESSAGE_MAX);
  if (!text) return fail(400, 'Type a message first.');
  const now = Date.now();
  if (await sentTooMuch(env, me.user_id, now)) return fail(429, 'That’s a lot of messages. Wait a minute.');
  const { results: pcs } = await env.DB.prepare('SELECT version FROM devices WHERE user_id = ? AND tunnel = 1 AND last_seen > ?')
    .bind(them.id, now - ONLINE_MS).all();
  if (pcs.length && !pcs.some((p) => compareVersions(p.version, MESSAGES_SINCE) >= 0)) {
    return fail(409, `${them.username}’s Moonshine is too old for messages. Ask them to update it.`);
  }
  await countSend(env, me.user_id, now);
  const hub = hubOf(env, them.id);
  const res = await hub.fetch('https://hub/broadcast', {
    method: 'POST', body: JSON.stringify({ type: 'message', from: me.username, text, at: now }),
  });
  const { sent: delivered } = await res.json();
  if (delivered) return json({ ok: true, at: now });
  await env.DB.batch([
    env.DB.prepare('INSERT INTO pending_messages (recipient, sender, text, at) VALUES (?, ?, ?, ?)').bind(them.id, me.username, text, now),
    env.DB.prepare('DELETE FROM pending_messages WHERE recipient = ?1 AND id NOT IN (SELECT id FROM pending_messages WHERE recipient = ?1 ORDER BY id DESC LIMIT ?2)').bind(them.id, PENDING_MAX),
  ]);
  return json({ ok: true, at: now, queued: true });
}

const FILE_OFFERS_SINCE = '0.8.0'; // the first Moonshine for Android that can receive a file
const PLAY_ON_SINCE = '0.9.0'; // the first Moonshine TV that can start a stream, or join a party, when told to from your phone
const DIRECT_FILES_SINCE = '0.9.0'; // the first one that can receive from, or send to, another phone or a TV
const CALLS_SINCE = '0.9.2'; // the first Moonshine (PC and phone) with voice calls, and that takes files while watching a stream

/** Their devices online now that are new enough for `since`; TVs only when `tvs`. */
async function onlineDevices(env, userIds, since, tvs = false) {
  const ids = [...new Set(userIds)].filter((id) => Number.isInteger(id));
  if (!ids.length) return [];
  const { results } = await env.DB.prepare(
    `SELECT id, user_id, kind, version FROM devices WHERE user_id IN (${ids.map(() => '?').join(',')}) AND last_seen > ?`,
  ).bind(...ids, Date.now() - ONLINE_MS).all();
  return results.filter((d) => compareVersions(d.version, since) >= 0 && (tvs || d.kind !== 'tv'));
}

/** SQL: the user in this placeholder hosts party p or has been let into it. */
const inParty = (user) => `(p.host_user = ${user} OR EXISTS (SELECT 1 FROM party_members m WHERE m.party = p.id AND m.user = ${user} AND m.status = 'in'))`;

/** Someone in a party with `me` (either way round: the host and a member, or two members). */
async function partyMate(env, me, userId) {
  return Boolean(await env.DB.prepare(`SELECT 1 AS ok FROM parties p WHERE ${inParty('?1')} AND ${inParty('?2')} LIMIT 1`).bind(me.user_id, userId).first());
}

/**
 * A file for whoever is watching your stream (dropped on their picture in the Host tab). You don't know
 * which of their devices that is, so the offer goes to each of their devices that is new enough, saying
 * which PC it comes from; only one that is watching that PC right now asks its user, the others ignore it.
 */
async function watcherFileOffer(env, me, body) {
  const them = await userByName(env, String(body.username || ''));
  if (!them || them.id === me.user_id) return fail(404, 'They aren’t one of your friends.');
  if (!(await acceptedFriend(env, me, them.username)) && !(await partyMate(env, me, them.id))) return fail(404, 'They aren’t one of your friends.');
  const id = String(body.id || '');
  const hostUuid = String(body.watching || '');
  const key = String(body.key || '');
  const size = Number(body.size);
  const port = Number(body.port);
  const name = cleanText(body.name, 120);
  if (!/^[A-Za-z0-9]{8,40}$/.test(id) || !/^[0-9A-Za-z-]{8,64}$/.test(hostUuid) || !/^[A-Za-z0-9_-]{16,64}$/.test(key)
    || !Number.isFinite(size) || size <= 0 || !Number.isInteger(port) || port < 1 || port > 65535 || !name) return fail(400, 'bad request');
  const targets = (await onlineDevices(env, [them.id], CALLS_SINCE, true)).filter((d) => d.kind !== 'web'); // a browser can't fetch one
  if (!targets.length) return fail(409, `${them.username}’s Moonshine is too old to be sent files while watching. Ask them to update it.`);
  const now = Date.now();
  if (await sentTooMuch(env, me.user_id, now)) return fail(429, 'That’s a lot of files. Wait a minute.');
  await countSend(env, me.user_id, now);
  const message = { type: 'file-offer', id, hostUuid, port, key, name, size, watching: hostUuid, from: { username: me.username || '', device: me.device_id } };
  const delivered = (await Promise.all(targets.map((t) => pushTo(env, t, message).catch(() => false)))).some(Boolean);
  if (!delivered) return fail(409, `${them.username} isn’t connected right now.`);
  return json({ ok: true });
}

/**
 * "Send you a file": offered to one of a friend's (or your own) phones through the live link. Only the
 * offer goes through here (a name, a size and a one-time key); the file itself is later fetched by the
 * phone straight from the sender's PC. Phones and TVs (Moonshine for Android reports which it is) can be
 * offered one. A phone can send too: its offer then carries the addresses it can be reached at on the
 * network (instead of a PC's host id) and the receiver fetches the file straight from the phone.
 */
async function fileOffer(env, me, body) {
  if (me.guest) return fail(403, 'Guests can’t send files.');
  if (body.watching !== undefined) return watcherFileOffer(env, me, body);
  const target = await reachableDevice(env, me, body.device);
  if (!target) return fail(404, 'That isn’t one of your friends’ phones.');
  const dev = await env.DB.prepare('SELECT kind, version, last_seen FROM devices WHERE id = ?').bind(target.id).first();
  if (!dev || (dev.kind !== 'phone' && dev.kind !== 'tv')) return fail(409, 'Files can only be sent to phones and TVs.');
  const what = dev.kind === 'tv' ? 'TV' : 'phone';
  if (Date.now() - dev.last_seen >= ONLINE_MS) return fail(409, `That ${what} isn’t online right now.`);
  const direct = body.addrs !== undefined; // sent from a phone, not from a PC
  if (compareVersions(dev.version, direct ? DIRECT_FILES_SINCE : FILE_OFFERS_SINCE) < 0) {
    return fail(409, `Moonshine on that ${what} is too old to receive files${direct ? ' from a phone' : ''}. Ask them to update it.`);
  }
  const id = String(body.id || '');
  const hostUuid = direct ? '' : String(body.hostUuid || '');
  const key = String(body.key || '');
  const size = Number(body.size);
  const port = Number(body.port);
  const name = cleanText(body.name, 120);
  let addrs = [];
  if (direct) {
    const mine = await env.DB.prepare('SELECT kind FROM devices WHERE id = ?').bind(me.device_id).first();
    if (!mine || (mine.kind !== 'phone' && mine.kind !== 'tv')) return fail(403, 'Only a phone can send a file this way.');
    addrs = Array.isArray(body.addrs) ? body.addrs.map(String) : [];
    if (!addrs.length || addrs.length > 8 || !addrs.every((a) => IPV4.test(a) || (IPV6.test(a) && a.includes(':')))) return fail(400, 'bad request');
  }
  if (!/^[A-Za-z0-9]{8,40}$/.test(id) || (!direct && !/^[0-9A-Za-z-]{8,64}$/.test(hostUuid)) || !/^[A-Za-z0-9_-]{16,64}$/.test(key)
    || !Number.isFinite(size) || size <= 0 || !Number.isInteger(port) || port < 1 || port > 65535 || !name) return fail(400, 'bad request');
  const now = Date.now();
  if (await sentTooMuch(env, me.user_id, now)) return fail(429, 'That’s a lot of files. Wait a minute.');
  await countSend(env, me.user_id, now);
  const delivered = await pushTo(env, target, {
    type: 'file-offer', id, hostUuid, port, key, name, size, ...(direct ? { addrs } : {}),
    from: { username: me.username || '', device: me.device_id },
  });
  if (!delivered) return fail(409, `That ${what} isn’t connected right now.`);
  return json({ ok: true });
}

/** The phone's (or TV's) answer to a file offer, back to the device that sent it: accepted, declined or busy. */
async function fileAnswer(env, me, body) {
  const id = String(body.id || '');
  const status = ['accepted', 'declined', 'done', 'failed', 'cancelled'].includes(body.status) ? body.status : 'declined';
  if (!/^[A-Za-z0-9]{8,40}$/.test(id)) return fail(400, 'bad request');
  const target = await reachableDevice(env, me, body.device);
  if (!target) return fail(404, 'That device isn’t one of your friends’ devices.');
  const sent = await pushTo(env, target, { type: 'file-answer', id, status, from: { username: me.username || '' } });
  return sent ? json({ ok: true }) : fail(409, 'That device isn’t connected right now.');
}

/**
 * "Play on TV": your phone tells one of your own TVs to start streaming a PC (yours, or a friend's you can
 * already stream from), or to join the party this account is in. Only your own account's TVs, and nothing is stored.
 */
async function playOn(env, me, body) {
  if (me.guest) return fail(403, 'Guests can’t do that.');
  const id = Number(body.device);
  if (!Number.isInteger(id) || id <= 0 || id === me.device_id) return fail(404, 'That isn’t one of your TVs.');
  const dev = await env.DB.prepare('SELECT id, user_id, kind, version, last_seen FROM devices WHERE id = ?').bind(id).first();
  if (!dev || dev.user_id !== me.user_id || dev.kind !== 'tv') return fail(404, 'That isn’t one of your TVs.');
  if (Date.now() - dev.last_seen >= ONLINE_MS) return fail(409, 'That TV isn’t online right now.');
  if (compareVersions(dev.version, PLAY_ON_SINCE) < 0) return fail(409, 'Moonshine on that TV is too old. Update it first.');
  const party = Boolean(body.party);
  const hostUuid = party ? '' : String(body.hostUuid || '');
  if (!party && !/^[0-9A-Za-z-]{8,64}$/.test(hostUuid)) return fail(400, 'bad request');
  if (party) {
    const inParty = await env.DB.prepare(`SELECT 1 AS ok FROM party_members WHERE user = ? AND status = 'in'`).bind(me.user_id).first();
    if (!inParty) return fail(409, 'Join a party first.');
  }
  const now = Date.now();
  if (await sentTooMuch(env, me.user_id, now)) return fail(429, 'Slow down a little.');
  await countSend(env, me.user_id, now);
  const delivered = await pushTo(env, dev, {
    type: 'play-on', hostUuid, party, app: cleanText(body.app, 80), host: cleanText(body.host, 60),
    from: { username: me.username || '', device: me.device_id },
  });
  if (!delivered) return fail(409, 'That TV isn’t connected right now.');
  return json({ ok: true });
}

const AVATAR_HASH = /^(a_)?[a-f0-9]{32}$/;
const PLAY_INVITES_SINCE = '0.3.7'; // the first Moonshine that shows "join my game" invites sent through here

/**
 * "Join my game": a friend's online PCs get a popup whatever way the two PCs can reach each other (this
 * goes through the live link, so it works over direct connections and the relay too). Nothing is kept.
 */
async function playInvite(env, me, body) {
  if (!me.username) return fail(400, 'Pick a username first.');
  const them = await acceptedFriend(env, me, body.username);
  if (!them) return fail(404, 'They aren’t on your friends list.');
  const id = String(body.id || '');
  const hostUuid = String(body.hostUuid || '');
  if (!/^[A-Za-z0-9]{8,40}$/.test(id) || !/^[0-9A-Za-z-]{8,64}$/.test(hostUuid)) return fail(400, 'bad request');
  const now = Date.now();
  if (await sentTooMuch(env, me.user_id, now)) return fail(429, 'That’s a lot of invites. Wait a minute.');
  const { results: pcs } = await env.DB.prepare("SELECT version FROM devices WHERE user_id = ? AND (tunnel = 1 OR kind = 'web') AND last_seen > ?")
    .bind(them.id, now - ONLINE_MS).all();
  if (!pcs.length) return fail(409, `${them.username} isn’t online right now.`);
  if (!pcs.some((p) => compareVersions(p.version, PLAY_INVITES_SINCE) >= 0)) {
    return fail(409, `${them.username}’s Moonshine is too old for invites. Ask them to update it.`);
  }
  await countSend(env, me.user_id, now);
  const hub = hubOf(env, them.id);
  const res = await hub.fetch('https://hub/broadcast', {
    method: 'POST',
    body: JSON.stringify({
      type: 'play-invite', id, hostUuid, app: cleanText(body.app, 80), game: cleanText(body.game, 80), host: cleanText(body.host, 60),
      from: { username: me.username, device: me.device_id },
    }),
  });
  const { sent: delivered } = await res.json();
  if (!delivered) return fail(409, `${them.username} isn’t online right now.`);
  return json({ ok: true });
}

/** The friend's answer to a "join my game" invite, back to the PC that sent it. */
async function playAnswer(env, me, body) {
  const id = String(body.id || '');
  const status = body.status === 'joined' ? 'joined' : 'declined';
  if (!/^[A-Za-z0-9]{8,40}$/.test(id)) return fail(400, 'bad request');
  const target = await reachableDevice(env, me, body.device);
  if (!target) return fail(404, 'That PC isn’t one of your friends’ PCs.');
  const sent = await pushTo(env, target, { type: 'play-answer', id, status, from: { username: me.username || '' } });
  return sent ? json({ ok: true }) : fail(409, 'That PC isn’t connected right now.');
}

/** Whose picture may be shown to `me`: their own, a friend's, or someone in a party they can see (its host, or a person in the same party). */
async function pictureOwner(env, me, name) {
  if (name.toLowerCase() === String(me.username || '').toLowerCase()) return { id: me.user_id };
  const friend = await acceptedFriend(env, me, name);
  if (friend) return friend;
  const them = await userByName(env, name);
  if (!them || them.id === me.user_id) return null;
  const seen = await env.DB.prepare(
    `SELECT 1 AS ok FROM parties p WHERE (p.host_user = ?1 AND p.visibility = 'public') OR (${inParty('?1')} AND ${inParty('?2')})
       OR (p.host_user = ?2 AND EXISTS (SELECT 1 FROM party_members m WHERE m.party = p.id AND m.user = ?1)) LIMIT 1`,
  ).bind(them.id, me.user_id).first();
  return seen ? them : null;
}

/**
 * A profile picture: the signed-in person's own, a friend's, or someone in your party. The service fetches it from
 * Discord's picture server, so nobody sees the Discord account number in its address.
 */
async function avatarPicture(env, me, url) {
  const who = await pictureOwner(env, me, url.searchParams.get('username') || '');
  if (!who) return fail(404, 'No picture.');
  const row = await env.DB.prepare('SELECT discord_id, avatar FROM users WHERE id = ?').bind(who.id).first();
  const discordId = row && /^discord:(\d{5,25})$/.exec(row.discord_id);
  if (!discordId || !AVATAR_HASH.test(row.avatar || '')) return fail(404, 'No picture.');
  const cdn = (env.AVATAR_CDN || 'https://cdn.discordapp.com').replace(/\/$/, '');
  const res = await fetch(`${cdn}/avatars/${discordId[1]}/${row.avatar}.png?size=128`, { cf: { cacheTtl: 86400, cacheEverything: true } });
  const type = res.headers.get('Content-Type') || '';
  if (!res.ok || !type.startsWith('image/')) return fail(404, 'No picture.');
  return new Response(res.body, { headers: { 'Content-Type': type, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' } });
}

async function listFriends(env, me, request) {
  const myIp = request.headers.get('CF-Connecting-IP') || '';
  const { results: rows } = await env.DB.prepare(
    `SELECT f.a, f.b, f.status, u.id AS other, u.username, u.avatar, n.nick FROM friends f
     JOIN users u ON u.id = CASE WHEN f.a = ?1 THEN f.b ELSE f.a END
     LEFT JOIN nicknames n ON n.owner = ?1 AND n.friend = u.id
     WHERE f.a = ?1 OR f.b = ?1`,
  ).bind(me.user_id).all();

  const accepted = rows.filter((r) => r.status === 'accepted').map((r) => r.other);
  const devices = new Map();
  const phones = new Map(); // user id -> their online phones
  const webCalls = new Set(); // the ones among `web` whose page can take a call
  const web = new Set(); // users with Moonshine open in a browser: listed once however many browsers or addresses they use
  let myBrowsers = false; // signed in on another browser, open or not: your own stays listed while it is closed
  // Friends' devices, and (not for a guest) the signed-in person's own other PCs, reachable with no friend step
  const owners = me.guest ? accepted : [...accepted, me.user_id];
  if (owners.length) {
    const { results } = await env.DB.prepare(
      `SELECT id, user_id, name, host_uuid, port, addrs, public_ip, hosting, busy, guests, tunnel, version, game, kind, dnd, last_seen FROM devices
       WHERE user_id IN (${owners.map(() => '?').join(',')}) AND last_seen > ?`,
    ).bind(...owners, Date.now() - DEVICE_SHOWN_MS).all();
    // Signing in again on the same PC leaves its old sign-in behind: list each PC once, by its newest sign-in
    const pcKey = (d) => `${d.user_id}/${d.host_uuid || d.name}`;
    const newest = new Map();
    for (const d of results) if (!d.kind) newest.set(pcKey(d), Math.max(newest.get(pcKey(d)) || 0, d.last_seen));
    // Installing again gives a PC, phone or TV a new id, leaving the old entry (same name, now offline) behind: drop it once its newer twin exists
    const nameKey = (d) => `${d.user_id}/${d.kind || 'pc'}/${d.name}`;
    const newestByName = new Map();
    for (const d of results) newestByName.set(nameKey(d), Math.max(newestByName.get(nameKey(d)) || 0, d.last_seen));
    for (const d of results) {
      if (d.kind === 'web') {
        if (d.id === me.device_id) continue;
        if (d.user_id === me.user_id) myBrowsers = true;
        if (Date.now() - d.last_seen < WEB_ONLINE_MS) {
          web.add(d.user_id);
          if (compareVersions(d.version, CALLS_SINCE) >= 0) webCalls.add(d.user_id);
        }
        continue;
      }
      if (!d.kind && d.last_seen < newest.get(pcKey(d))) continue;
      if (d.last_seen < newestByName.get(nameKey(d)) && Date.now() - d.last_seen >= ONLINE_MS) continue;
      if (d.kind === 'phone' || d.kind === 'tv') {
        // Phones only watch: listed apart from PCs (so no Moonshine shows them as a PC to connect to), with
        // the addresses their owner's friends may see them pair from (Tailscale, or the same network)
        const offline = Date.now() - d.last_seen >= ONLINE_MS;
        if (offline && d.user_id !== me.user_id) continue; // only your own TV or phone stays listed while it is closed
        const sameNetwork = d.public_ip && d.public_ip === myIp;
        const list = phones.get(d.user_id) || [];
        list.push({ device: d.id, name: d.name, kind: d.kind, addrs: JSON.parse(d.addrs).filter((a) => isTailnet(a) || sameNetwork), version: d.version, dnd: Boolean(d.dnd), offline, idle: !offline && Boolean(d.busy) });
        phones.set(d.user_id, list);
        continue;
      }
      // Where a friend can reach this PC: its Tailscale addresses work from anywhere; its home-network
      // addresses only from the same network; its public address if its owner forwarded the port.
      const sameNetwork = d.public_ip && d.public_ip === myIp;
      const addrs = JSON.parse(d.addrs).filter((a) => isTailnet(a) || sameNetwork);
      if (d.public_ip) addrs.push(d.public_ip);
      const list = devices.get(d.user_id) || [];
      const online = Date.now() - d.last_seen < ONLINE_MS;
      // The host keeps the desktop "running" after the last viewer leaves: with nobody connected, that PC is free
      const leftOpen = /^desktop$/i.test(d.game) && !d.guests;
      list.push({
        device: d.id,
        name: d.name,
        hostUuid: d.host_uuid,
        port: d.port,
        addrs,
        online,
        tunnel: online && Boolean(d.tunnel),
        hosting: Boolean(d.hosting),
        busy: Boolean(d.busy) && !leftOpen,
        guests: d.guests,
        version: d.version,
        game: online && !leftOpen ? d.game : '',
        dnd: online && Boolean(d.dnd),
      });
      devices.set(d.user_id, list);
    }
  }

  const names = {};
  const volumes = {};
  if (!me.guest) {
    const [nm, vol] = await env.DB.batch([
      env.DB.prepare('SELECT host_uuid, name FROM pc_names WHERE user_id = ?').bind(me.user_id),
      env.DB.prepare('SELECT host_uuid, boost FROM pc_volumes WHERE user_id = ?').bind(me.user_id),
    ]);
    for (const n of nm.results) names[n.host_uuid] = n.name;
    for (const v of vol.results) volumes[v.host_uuid] = v.boost;
  }

  return json({
    names,
    volumes,
    me: { username: me.username, avatar: me.avatar || '' },
    mine: me.guest ? [] : (devices.get(me.user_id) || []).filter((p) => p.name && p.device !== me.device_id),
    minePhones: me.guest ? [] : (phones.get(me.user_id) || []).filter((p) => p.device !== me.device_id),
    mineWeb: !me.guest && web.has(me.user_id),
    mineWebClosed: !me.guest && myBrowsers && !web.has(me.user_id),
    friends: rows.map((r) => {
      const status = r.status === 'accepted' ? 'accepted' : r.a === me.user_id ? 'outgoing' : 'incoming';
      const pcs = status === 'accepted' ? (devices.get(r.other) || []).filter((p) => p.name) : [];
      const phoneList = status === 'accepted' ? phones.get(r.other) || [] : [];
      const onlinePcs = pcs.filter((p) => p.online);
      const inUse = phoneList.filter((p) => !p.idle); // a TV on standby can take a file, but nobody is there
      const open = [...onlinePcs, ...inUse];
      return {
        username: r.username, nickname: r.nick || '', avatar: status === 'accepted' ? r.avatar || '' : '', status,
        online: open.length > 0 || (status === 'accepted' && web.has(r.other)), pcs, phones: phoneList,
        web: status === 'accepted' && web.has(r.other),
        // A PC, phone or browser (not a TV) online with a Moonshine that has calls
        canCall: (status === 'accepted' && webCalls.has(r.other)) || [...onlinePcs, ...inUse.filter((p) => p.kind !== 'tv')].some((p) => compareVersions(p.version, CALLS_SINCE) >= 0),
        // Do not disturb: shown when everything of theirs that is online has it on
        dnd: open.length > 0 && open.every((p) => p.dnd),
      };
    }).filter((f) => f.username),
  });
}

// ---- Live link and direct connections ------------------------------------------------------

const validPub = (p) => typeof p === 'string' && /^[A-Za-z0-9_-]{43}$/.test(p); // an X25519 key: 32 bytes
const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const IPV6 = /^[0-9a-fA-F:]{2,39}$/;

/** Where a PC can be reached for a direct connection: [{ a: address, p: port }], checked and capped. */
function cleanCands(cands) {
  if (!Array.isArray(cands) || !cands.length || cands.length > 16) return null;
  const out = [];
  for (const c of cands) {
    if (!c || typeof c !== 'object') return null;
    const a = String(c.a || '');
    const p = Number(c.p);
    if (!(IPV4.test(a) || (IPV6.test(a) && a.includes(':'))) || !Number.isInteger(p) || p < 1 || p > 65535) return null;
    out.push({ a, p });
  }
  return out;
}

/** The other PC, if this user may ask it for a direct connection: their own PC or an accepted friend's. */
async function reachableDevice(env, me, deviceId) {
  const id = Number(deviceId);
  if (!Number.isInteger(id) || id <= 0 || id === me.device_id) return null;
  const target = await env.DB.prepare('SELECT id, user_id FROM devices WHERE id = ?').bind(id).first();
  if (!target) return null;
  if (me.guest) {
    // A guest can only reach the one PC whose invite they used
    const inv = await guestInvite(env, me.user_id);
    return inv && inv.host_device === id ? target : null;
  }
  const hostOfGuest = await env.DB.prepare(
    "SELECT 1 AS ok FROM invites WHERE guest_device = ? AND host_user = ? AND status = 'claimed'",
  ).bind(id, me.user_id).first();
  if (hostOfGuest) return target;
  if (target.user_id === me.user_id) return target;
  // Party: a member in good standing reaches the party's host PC, and the host reaches its members
  const party = await env.DB.prepare(
    `SELECT p.id FROM parties p JOIN party_members m ON m.party = p.id AND m.status = 'in'
     WHERE (p.host_device = ?1 AND m.user = ?2) OR (p.host_user = ?2 AND m.user = ?3) LIMIT 1`,
  ).bind(id, me.user_id, target.user_id).first();
  if (party) return { ...target, party: party.id };
  return (await areFriends(env, me.user_id, target.user_id)) ? target : null;
}

/**
 * Tell these users' connected PCs that their friends list changed. Only users with a PC online are
 * told (a Durable Object call each); the rest see the change when they next open Moonshine.
 */
async function notifyUsers(env, userIds) {
  const ids = [...new Set(userIds)].filter((id) => Number.isInteger(id));
  if (!ids.length) return;
  const { results } = await env.DB.prepare(
    `SELECT DISTINCT user_id FROM devices WHERE tunnel = 1 AND last_seen > ? AND user_id IN (${ids.map(() => '?').join(',')})`,
  ).bind(Date.now() - ONLINE_MS, ...ids).all();
  await Promise.all(results.map(async (r) => {
    try {
      const hub = hubOf(env, r.user_id);
      await hub.fetch('https://hub/broadcast', { method: 'POST', body: JSON.stringify({ type: 'friends-changed' }) });
    } catch (err) {
      console.error('notify', r.user_id, err && err.message);
    }
  }));
}

/** Tell everyone on this user's friends list (accepted or asked), and their own other devices, that something about them changed. */
async function notifyFriends(env, userId) {
  const { results } = await env.DB.prepare(
    'SELECT CASE WHEN a = ?1 THEN b ELSE a END AS other FROM friends WHERE a = ?1 OR b = ?1',
  ).bind(userId).all();
  await notifyUsers(env, [...results.map((r) => r.other), userId]);
}

/**
 * "Are you there?" for friends' (and your own) devices that show online only because their live link is up: asked
 * over the link, and any that don't answer show offline. Run by the refresh buttons and after a stream drops by
 * itself. A device whose ping was just heard isn't asked (see Hub /ask), so repeated refreshes cost nothing more.
 */
async function checkFriends(env, me, body) {
  if (me.guest) return json({ asked: 0, offline: 0 });
  const { results: rows } = await env.DB.prepare(
    "SELECT CASE WHEN a = ?1 THEN b ELSE a END AS other FROM friends WHERE status = 'accepted' AND (a = ?1 OR b = ?1)",
  ).bind(me.user_id).all();
  const owners = [...rows.map((r) => r.other), me.user_id];
  const only = Number(body.device) || 0;
  const { results: devices } = await env.DB.prepare(
    `SELECT id, user_id FROM devices WHERE user_id IN (${owners.map(() => '?').join(',')}) AND last_seen >= ? AND id != ?${only ? ' AND id = ?' : ''} LIMIT ${ASK_MAX}`,
  ).bind(...owners, LINKED_FLOOR, me.device_id, ...(only ? [only] : [])).all();
  let offline = 0;
  await Promise.all(devices.map(async (d) => {
    try {
      const res = await hubOf(env, d.user_id).fetch('https://hub/ask', { method: 'POST', body: JSON.stringify({ device: d.id }) });
      if ((await res.json()).alive) return;
      offline++;
      await markOffline(env, d.id, d.user_id, Date.now());
    } catch { /* unreachable for now: left as it is */ }
  }));
  return json({ asked: devices.length, offline });
}

/** Show a PC offline now (unless it reported after `since`), and tell its friends. */
async function markOffline(env, deviceId, userId, since) {
  const res = await env.DB.prepare('UPDATE devices SET last_seen = ?, tunnel = 0 WHERE id = ? AND (last_seen <= ? OR last_seen >= ?)')
    .bind(Date.now() - ONLINE_MS, deviceId, since, LINKED_FLOOR).run();
  if (res.meta.changes) await notifyFriends(env, userId);
}

/** Push a message to one PC over its live link. False if that PC isn't connected right now. */
async function pushTo(env, target, message) {
  const hub = hubOf(env, target.user_id);
  const res = await hub.fetch('https://hub/send', { method: 'POST', body: JSON.stringify({ device: target.id, message }) });
  return res.ok && (await res.json()).sent === true;
}

async function hubTicket(env, me) {
  const ticket = randomToken();
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM hub_tickets WHERE created < ?').bind(now - TICKET_TTL_MS),
    env.DB.prepare('INSERT INTO hub_tickets (ticket, device_id, user_id, created) VALUES (?, ?, ?, ?)').bind(ticket, me.device_id, me.user_id, now),
  ]);
  return json({ ticket });
}

async function hubConnect(env, ctx, request, url) {
  if ((request.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') return fail(426, 'WebSocket only');
  const ticket = url.searchParams.get('ticket') || '';
  if (!validSession(ticket)) return fail(401, 'Sign in again.');
  // A ticket works once, for a minute
  const row = await env.DB.prepare('DELETE FROM hub_tickets WHERE ticket = ? RETURNING device_id, user_id, created').bind(ticket).first();
  if (!row || Date.now() - row.created > TICKET_TTL_MS) return fail(401, 'Sign in again.');
  const hub = hubOf(env, row.user_id);
  const res = await hub.fetch(`https://hub/connect?device=${row.device_id}&user=${row.user_id}`, { headers: request.headers });
  // A browser reports no presence or version of its own: its live link says it is here, and can take calls and invites
  const web = await env.DB.prepare("UPDATE devices SET version = ?, last_seen = ? WHERE id = ? AND kind = 'web'").bind(CALLS_SINCE, Date.now(), row.device_id).run();
  if (web.meta.changes) ctx.waitUntil(notifyFriends(env, row.user_id));
  return res;
}

async function tunnelOffer(env, me, body) {
  const cands = cleanCands(body.cands);
  if (!validSession(body.session) || !validPub(body.pub) || !cands) return fail(400, 'bad request');
  const target = await reachableDevice(env, me, body.device);
  if (!target) return fail(404, 'That PC isn’t one of your friends’ PCs.');
  const mine = await env.DB.prepare('SELECT name FROM devices WHERE id = ?').bind(me.device_id).first();
  const inv = me.guest ? await guestInvite(env, me.user_id) : null;
  const sent = await pushTo(env, target, {
    type: 'tunnel-offer',
    from: me.guest
      ? { username: 'Guest', device: me.device_id, name: (mine && mine.name) || '', guest: true, invite: inv ? inv.id : 0 }
      : { username: me.username || '', device: me.device_id, name: (mine && mine.name) || '', ...(target.party ? { party: target.party, user: me.user_id } : {}) },
    session: body.session, pub: body.pub, cands,
  });
  if (!sent) return fail(409, 'Their Moonshine isn’t connected right now.');
  return json({ ok: true });
}

async function tunnelAnswer(env, me, body) {
  if (!validSession(body.session)) return fail(400, 'bad request');
  const error = body.error ? String(body.error).slice(0, 40) : '';
  const cands = error ? [] : cleanCands(body.cands);
  if (!error && (!cands || !validPub(body.pub))) return fail(400, 'bad request');
  const target = await reachableDevice(env, me, body.device);
  if (!target) return fail(404, 'That PC isn’t one of your friends’ PCs.');
  const sent = await pushTo(env, target, {
    type: 'tunnel-answer',
    from: { username: me.username || '', device: me.device_id },
    session: body.session, pub: error ? '' : body.pub, cands, error,
  });
  if (!sent) return fail(409, 'That PC isn’t connected right now.');
  return json({ ok: true });
}

const RELAY_LOGINS_PER_HOUR = 30;
const RELAY_TTL_S = 3600;

/** The other PC's address to send to when a relay carries the connection: public IPv4 only. */
function cleanRelay(r) {
  if (!r || typeof r.a !== 'string' || !/^\d{1,3}(\.\d{1,3}){3}$/.test(r.a)) return null;
  const parts = r.a.split('.').map(Number);
  if (parts.some((n) => n > 255)) return null;
  const [a, b] = parts;
  if (a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)) return null;
  if (!Number.isInteger(r.p) || r.p < 1 || r.p > 65535) return null;
  return { a: r.a, p: r.p };
}

async function tunnelRelay(env, me, body) {
  const relay = cleanRelay(body.relay);
  if (!validSession(body.session) || !relay) return fail(400, 'bad request');
  const target = await reachableDevice(env, me, body.device);
  if (!target) return fail(404, 'That PC isn’t one of your friends’ PCs.');
  const sent = await pushTo(env, target, {
    type: 'tunnel-relay',
    from: { username: me.username || '', device: me.device_id },
    session: body.session, relay,
  });
  if (!sent) return fail(409, 'That PC isn’t connected right now.');
  return json({ ok: true });
}

/**
 * A login for Cloudflare's relay (TURN), made when two PCs can't reach each other directly. It lasts an
 * hour; the key that makes it never leaves this service. Limited per PC so it can't be used as a free
 * credential tap.
 */
async function turnCredentials(env, me) {
  if (!env.TURN_KEY_ID || !env.TURN_API_TOKEN) return fail(501, 'relay-not-configured');
  const now = Date.now();
  await env.DB.prepare('DELETE FROM turn_log WHERE at < ?').bind(now - 60 * 60 * 1000).run();
  const used = await env.DB.prepare('SELECT COUNT(*) AS n FROM turn_log WHERE device_id = ?').bind(me.device_id).first();
  if (used && used.n >= RELAY_LOGINS_PER_HOUR) return fail(429, 'Too many relay requests. Try again later.');
  await env.DB.prepare('INSERT INTO turn_log (device_id, at) VALUES (?, ?)').bind(me.device_id, now).run();
  const res = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.TURN_API_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ttl: RELAY_TTL_S }),
  });
  if (!res.ok) {
    console.error('turn credentials', res.status);
    return fail(502, 'The relay isn’t available right now.');
  }
  const data = await res.json();
  const servers = Array.isArray(data.iceServers) ? data.iceServers : [data.iceServers].filter(Boolean);
  const turn = servers.find((x) => x && x.username && x.credential);
  const urls = turn ? [].concat(turn.urls || []).filter((u) => /^turns?:/i.test(u)) : [];
  if (!turn || !urls.length) return fail(502, 'The relay isn’t available right now.');
  return json({ urls, username: turn.username, credential: turn.credential, ttl: RELAY_TTL_S });
}

/**
 * One per user: holds the live links of that user's signed-in PCs (WebSockets tagged with the PC's
 * device id) and pushes messages to them. It hibernates between messages, so idle links cost nothing.
 * When a link closes it marks that PC offline: at once after a "bye", or after a short grace period
 * if the link just dropped (a reconnect or a fresh report in the meantime cancels that).
 */
export class Hub extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    // Keep-alive pings are answered without waking this object
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    this.asking = new Map(); // device -> resolves its pending "are you there?" (kept in memory: the object stays awake while it waits)
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/settings') { // this account's synced settings: { name: { v, t } }
      const saved = (await this.ctx.storage.get('settings')) || {};
      const changes = await request.json();
      const now = Date.now();
      for (const [k, v] of Object.entries(changes)) saved[k] = { v, t: now };
      if (Object.keys(changes).length) await this.ctx.storage.put('settings', saved);
      return Response.json(saved);
    }
    if (url.pathname === '/connect') {
      const device = url.searchParams.get('device') || '';
      const user = url.searchParams.get('user') || '';
      if (!/^\d+$/.test(device) || !/^\d+$/.test(user)) return new Response('bad device', { status: 400 });
      // One link per PC: a reconnect replaces the old one
      for (const old of this.ctx.getWebSockets(device)) {
        try { old.close(4000, 'replaced'); } catch { /* already closing */ }
      }
      const pair = new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1], [device]);
      pair[1].serializeAttachment({ device: Number(device), user: Number(user), at: Date.now() });
      await this.ctx.storage.delete([`offline:${device}`, `bye:${device}`]); // back before its grace period ran out
      await this.wakeBy(Date.now() + SWEEP_MS);
      // Messages that came in while nobody was connected (taken from the list as they're sent, so two PCs never both get them)
      const { results: held } = await this.env.DB.prepare('DELETE FROM pending_messages WHERE recipient = ? RETURNING sender, text, at').bind(Number(user)).all();
      for (const m of held.sort((a, b) => a.at - b.at)) pair[1].send(JSON.stringify({ type: 'message', from: m.sender, text: m.text, at: m.at }));
      // Devices signed out while this one was off
      const removed = await this.removed();
      const news = removed.filter((r) => !r.told.includes(Number(device)));
      for (const r of news) { pair[1].send(JSON.stringify({ type: 'device-removed', name: r.name })); r.told.push(Number(device)); }
      if (news.length) await this.saveRemoved(removed);
      return new Response(null, { status: 101, webSocket: pair[0] });
    }
    if (url.pathname === '/send' && request.method === 'POST') {
      const { device, message } = await request.json();
      let sent = false;
      for (const ws of this.ctx.getWebSockets(String(device))) {
        try {
          ws.send(JSON.stringify(message));
          sent = true;
        } catch { /* closing */ }
      }
      return Response.json({ sent });
    }
    if (url.pathname === '/removed') { // devices signed out: cut their links, and have this account's PCs unpair them
      const devices = await request.json();
      for (const d of devices) for (const ws of this.ctx.getWebSockets(String(d.id))) { try { ws.close(4003, 'signed out'); } catch { /* closed */ } }
      const names = [...new Set(devices.map((d) => d.name).filter(Boolean))];
      if (!names.length) return Response.json({ ok: true });
      const told = [];
      for (const ws of this.openLinks()) {
        const who = ws.deserializeAttachment();
        if (!who || devices.some((d) => d.id === who.device)) continue;
        try { for (const name of names) ws.send(JSON.stringify({ type: 'device-removed', name })); told.push(who.device); } catch { /* closing */ }
      }
      const at = Date.now();
      await this.saveRemoved([...(await this.removed()).filter((r) => !names.includes(r.name)), ...names.map((name) => ({ name, at, told }))]);
      return Response.json({ ok: true });
    }
    if (url.pathname === '/wipe') { // the account was deleted: tell its other devices, cut every link, forget everything
      for (const ws of this.ctx.getWebSockets()) {
        const who = ws.deserializeAttachment();
        try { if (who && String(who.device) !== url.searchParams.get('by')) ws.send(JSON.stringify({ type: 'account-deleted' })); } catch { /* closing */ }
        ws.serializeAttachment(null); // its close needs no "went offline"
        try { ws.close(4003, 'signed out'); } catch { /* closed */ }
      }
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
      return Response.json({ ok: true });
    }
    if (url.pathname === '/returned') { // signed in again before every PC had heard
      const { name } = await request.json();
      const list = await this.removed();
      if (list.some((r) => r.name === name)) await this.saveRemoved(list.filter((r) => r.name !== name));
      return Response.json({ ok: true });
    }
    if (url.pathname === '/linked') return Response.json({ linked: this.openLinks(url.searchParams.get('device')).length > 0 });
    if (url.pathname === '/ask' && request.method === 'POST') { // "are you there?": answered over the link within a few seconds
      const { device } = await request.json();
      const sockets = this.openLinks(device);
      if (!sockets.length) return Response.json({ alive: false });
      if (sockets.some((ws) => Date.now() - this.heardAt(ws) < HEARD_MS)) return Response.json({ alive: true });
      const answered = new Promise((resolve) => { this.asking.set(String(device), resolve); setTimeout(() => resolve(false), ASK_WAIT_MS); });
      for (const ws of sockets) { try { ws.send('{"type":"are-you-there"}'); } catch { /* closing */ } }
      const alive = await answered;
      this.asking.delete(String(device));
      // No answer: cut the link, so a device that was only slow reconnects and reports itself online again
      if (!alive) for (const ws of sockets) { try { ws.close(4002, 'no answer'); } catch { /* closed */ } }
      return Response.json({ alive });
    }
    if (url.pathname === '/broadcast' && request.method === 'POST') {
      const text = await request.text();
      let sent = 0;
      for (const ws of this.ctx.getWebSockets()) {
        try { ws.send(text); sent++; } catch { /* closing */ }
      }
      return Response.json({ ok: true, sent });
    }
    return new Response('not found', { status: 404 });
  }

  // Keep-alive pings are answered automatically; the only other message is "bye" when Moonshine quits
  async webSocketMessage(ws, message) {
    if (message === 'here') { // the answer to "are you there?"
      const who = ws.deserializeAttachment();
      if (!who) return;
      ws.serializeAttachment({ ...who, at: Date.now() });
      const answer = this.asking.get(String(who.device));
      if (answer) answer(true);
      return;
    }
    if (message !== 'bye') return;
    const who = ws.deserializeAttachment();
    try { ws.close(1000, 'bye'); } catch { /* closing */ }
    if (who && !this.otherLink(ws, who.device)) {
      await this.ctx.storage.put(`bye:${who.device}`, true); // its close needs no grace period
      await this.ctx.storage.delete(`offline:${who.device}`);
      await markOffline(this.env, who.device, who.user, Date.now());
    }
  }

  async webSocketClose(ws, code) {
    try { ws.close(1000, 'bye'); } catch { /* already closed */ }
    await this.linkGone(ws, code);
  }

  async webSocketError(ws) {
    try { ws.close(1011, 'error'); } catch { /* already closed */ }
    await this.linkGone(ws, 1011);
  }

  /** Names of devices signed out lately, each with the devices that know: [{ name, at, told }]. */
  async removed() {
    return ((await this.ctx.storage.get('removed')) || []).filter((r) => Date.now() - r.at < DEVICE_SHOWN_MS);
  }

  async saveRemoved(list) {
    if (list.length) await this.ctx.storage.put('removed', list.slice(-REMOVED_KEPT)); else await this.ctx.storage.delete('removed');
  }

  /** The open links of one device, or of all of them. */
  openLinks(device) {
    return (device ? this.ctx.getWebSockets(String(device)) : this.ctx.getWebSockets()).filter((w) => w.readyState === WebSocket.READY_STATE_OPEN);
  }

  /** Another open link from the same PC (it reconnected). */
  otherLink(ws, device) {
    return this.openLinks(device).some((w) => w !== ws);
  }

  /** When this link last showed a sign of life: its last ping (answered without waking this object), or connecting. */
  heardAt(ws) {
    const ping = this.ctx.getWebSocketAutoResponseTimestamp(ws);
    return Math.max(ping ? ping.getTime() : 0, (ws.deserializeAttachment() || {}).at || 0);
  }

  /** Make sure the alarm goes off by then. */
  async wakeBy(time) {
    const alarm = await this.ctx.storage.getAlarm();
    if (!alarm || alarm > time) await this.ctx.storage.setAlarm(time);
  }

  /**
   * A device that loses power, falls asleep or is frozen by Android never closes its link, and nothing here would
   * notice: show the ones that stopped pinging offline.
   */
  async sweep() {
    for (const ws of this.openLinks()) {
      if (Date.now() - this.heardAt(ws) < SILENT_MS) continue;
      const who = ws.deserializeAttachment();
      try { ws.close(4002, 'silent'); } catch { /* closed */ }
      if (!who || this.otherLink(ws, who.device)) continue;
      await this.ctx.storage.put(`bye:${who.device}`, true); // its close, if one ever comes, needs no grace period
      await this.ctx.storage.delete(`offline:${who.device}`);
      await markOffline(this.env, who.device, who.user, Date.now());
    }
  }

  async linkGone(ws, code) {
    const who = ws.deserializeAttachment();
    if (!who) return;
    if (await this.ctx.storage.get(`bye:${who.device}`)) { // already marked offline
      await this.ctx.storage.delete(`bye:${who.device}`);
      return;
    }
    if (code === 4000 || this.otherLink(ws, who.device)) return; // replaced by a newer link
    const key = `offline:${who.device}`;
    if (await this.ctx.storage.get(key)) return;
    const due = Date.now() + OFFLINE_GRACE_MS;
    await this.ctx.storage.put(key, { user: who.user, since: Date.now(), due });
    await this.wakeBy(due);
  }

  async alarm() {
    await this.sweep();
    const pending = await this.ctx.storage.list({ prefix: 'offline:' });
    let next = 0;
    for (const [key, p] of pending) {
      const device = Number(key.slice('offline:'.length));
      if (p.due > Date.now()) {
        next = next ? Math.min(next, p.due) : p.due;
        continue;
      }
      await this.ctx.storage.delete(key);
      if (!this.otherLink(null, device)) await markOffline(this.env, device, p.user, p.since);
    }
    if (this.openLinks().length) next = Math.min(next || Infinity, Date.now() + SWEEP_MS);
    if (next) await this.ctx.storage.setAlarm(next);
  }
}

// ---- One-time invite links ------------------------------------------------------------------------
//
// A host makes a link (POST /invites); whoever opens it (GET /join/<secret> shows a page that opens
// Moonshine) redeems it once (POST /invites/redeem) and gets a guest login: a user with no friends that
// may only ask for a connection to that one host PC. When the guest's session ends, the host (or the
// guest) ends the invite and the guest login is deleted. Only a hash of the secret is stored.

const INVITE_OPEN_MS = 60 * 60 * 1000; // an unused link works for an hour
const INVITE_CLAIMED_MAX_MS = 12 * 60 * 60 * 1000; // a used one is cut off after this even if nobody ended it
const INVITES_PER_HOST = 5;
const RELEASES_URL = 'https://github.com/IlluminaeX/Moonshine/releases/latest';
const BUTTON = 'display:inline-block;margin:6px;padding:12px 22px;border-radius:12px;font-weight:600;text-decoration:none;';
/** Download buttons for a page shown to someone who may not have Moonshine yet (GitHub's "latest" links keep working release to release). */
const getMoonshine = () => `<p style="color:#b6a6bd;font-size:14px">Don’t have Moonshine yet? It’s free.</p>
<p><a href="${RELEASES_URL}/download/Moonshine-Setup.exe" style="${BUTTON}background:#271e30;color:#f7f1f3">Download for Windows</a>
<a href="${RELEASES_URL}/download/Moonshine-Android.apk" style="${BUTTON}background:#271e30;color:#f7f1f3">Download for Android</a></p>
<ol style="color:#b6a6bd;font-size:13px;text-align:left;display:inline-block;margin:0 0 6px"><li>Download and install it.</li><li>Sign in with Discord.</li><li>Come back to this page and press Open in Moonshine.</li></ol>`;
const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const validInviteSecret = (t) => typeof t === 'string' && /^[A-Za-z0-9_-]{20,64}$/.test(t);

/** The claimed invite a guest login belongs to, or null. */
const guestInvite = (env, userId) => env.DB.prepare(
  "SELECT id, host_user, host_device, status FROM invites WHERE guest_user = ? AND status = 'claimed'",
).bind(userId).first();

/** End an invite: the guest login goes, and both PCs are told. */
async function finishInvite(env, invite, reason) {
  await env.DB.prepare("UPDATE invites SET status = 'ended' WHERE id = ?").bind(invite.id).run();
  const message = { type: 'invite-ended', invite: invite.id, reason };
  if (invite.guest_device) await pushTo(env, { id: invite.guest_device, user_id: invite.guest_user }, message).catch(() => {});
  await pushTo(env, { id: invite.host_device, user_id: invite.host_user }, message).catch(() => {});
  if (invite.guest_user) await env.DB.prepare('DELETE FROM users WHERE id = ? AND guest = 1').bind(invite.guest_user).run();
}

/** Drop what has run out: unused links, and links in use for too long. */
async function cleanupInvites(env) {
  const now = Date.now();
  await env.DB.prepare("DELETE FROM invites WHERE status = 'open' AND expires < ?").bind(now).run();
  await env.DB.prepare("DELETE FROM invites WHERE status = 'ended' AND created < ?").bind(now - 24 * 60 * 60 * 1000).run();
  const { results } = await env.DB.prepare(
    "SELECT * FROM invites WHERE status = 'claimed' AND claimed < ?",
  ).bind(now - INVITE_CLAIMED_MAX_MS).all();
  for (const inv of results) await finishInvite(env, inv, 'expired');
}

async function createInvite(env, me, request) {
  if (me.guest) return fail(403, 'Guests can’t make invite links.');
  await cleanupInvites(env);
  const dev = await env.DB.prepare('SELECT host_uuid FROM devices WHERE id = ?').bind(me.device_id).first();
  if (!dev || !dev.host_uuid) return fail(409, 'This PC isn’t hosting yet. Start hosting, then make a link.');
  const open = await env.DB.prepare("SELECT COUNT(*) AS n FROM invites WHERE host_user = ? AND status IN ('open', 'claimed')").bind(me.user_id).first();
  if (open && open.n >= INVITES_PER_HOST) return fail(429, `You already have ${INVITES_PER_HOST} invite links open. Revoke one first.`);
  const secret = randomToken(24);
  const now = Date.now();
  const row = await env.DB.prepare(
    "INSERT INTO invites (token_hash, host_user, host_device, created, expires, status) VALUES (?, ?, ?, ?, ?, 'open') RETURNING id",
  ).bind(await sha256(secret), me.user_id, me.device_id, now, now + INVITE_OPEN_MS).first();
  return json({ id: row.id, url: `${new URL(request.url).origin}/join/${secret}`, expires: now + INVITE_OPEN_MS });
}

async function listInvites(env, me) {
  if (me.guest) return fail(403, 'Not available to guests.');
  await cleanupInvites(env);
  const { results } = await env.DB.prepare(
    `SELECT i.id, i.status, i.created, i.expires, i.claimed, i.guest_device, d.name AS guest_name
       FROM invites i LEFT JOIN devices d ON d.id = i.guest_device
      WHERE i.host_user = ? AND i.status IN ('open', 'claimed') ORDER BY i.created DESC`,
  ).bind(me.user_id).all();
  return json({ invites: results.map((r) => ({
    id: r.id, status: r.status, created: r.created, expires: r.expires, claimed: r.claimed || 0, guest: r.guest_name || '', guestDevice: r.guest_device || 0,
  })) });
}

/** Host: revoke an invite (unused or in use). Guest: leave. Either way it's over. */
async function endInvite(env, me, body) {
  const id = Number(body.id);
  if (!Number.isInteger(id)) return fail(400, 'bad request');
  const inv = await env.DB.prepare(
    me.guest
      ? "SELECT * FROM invites WHERE id = ? AND guest_user = ? AND status != 'ended'"
      : "SELECT * FROM invites WHERE id = ? AND host_user = ? AND status != 'ended'",
  ).bind(id, me.user_id).first();
  if (!inv) return json({ ok: true }); // already over
  await finishInvite(env, inv, me.guest ? 'guest-left' : 'revoked');
  return json({ ok: true });
}

/** Someone opened a link: use it up and give them a guest login. No sign-in needed. */
async function redeemInvite(env, body) {
  if (!validInviteSecret(body.token)) return fail(400, 'bad request');
  await cleanupInvites(env);
  const now = Date.now();
  const inv = await env.DB.prepare(
    "UPDATE invites SET status = 'claimed', claimed = ? WHERE token_hash = ? AND status = 'open' AND expires > ? RETURNING id, host_user, host_device",
  ).bind(now, await sha256(body.token), now).first();
  if (!inv) return fail(410, 'This invite link was already used or has expired. Ask for a new one.');
  const host = await env.DB.prepare(
    'SELECT d.id, d.host_uuid, d.port, d.name, u.username FROM devices d JOIN users u ON u.id = d.user_id WHERE d.id = ?',
  ).bind(inv.host_device).first();
  if (!host || !host.host_uuid) {
    await env.DB.prepare("UPDATE invites SET status = 'ended' WHERE id = ?").bind(inv.id).run();
    return fail(410, 'That PC isn’t available any more. Ask for a new link.');
  }
  const token = randomToken();
  const user = await env.DB.prepare("INSERT INTO users (discord_id, created, guest) VALUES (?, ?, 1) RETURNING id")
    .bind(`guest:${randomToken(16)}`, now).first();
  const guestName = cleanText(body.name, 40) || 'Guest';
  const device = await env.DB.prepare(
    'INSERT INTO devices (user_id, token_hash, name, created, last_seen) VALUES (?, ?, ?, ?, ?) RETURNING id',
  ).bind(user.id, await sha256(token), guestName, now, now).first();
  await env.DB.prepare('UPDATE invites SET guest_user = ?, guest_device = ? WHERE id = ?').bind(user.id, device.id, inv.id).run();
  await pushTo(env, { id: inv.host_device, user_id: inv.host_user }, {
    type: 'invite-claimed', invite: inv.id, guestDevice: device.id, guestName,
  }).catch(() => {});
  return json({
    token, invite: inv.id,
    host: { device: host.id, uuid: host.host_uuid, port: host.port, name: host.name, user: host.username || '' },
  });
}

/** A page for someone who followed a link. Never cached or passed on as a referrer: the address can hold a secret. */
const linkPage = (title, inner) => new Response(
  `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title>
<body style="${PAGE_STYLE}"><div style="text-align:center;max-width:440px;padding:24px">${inner}</div>`,
  { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } },
);

/** Opens the app by itself; the #fallback buttons appear only if nothing took the link over. */
const openApp = (link) => `<script>var left=false;function gone(){left=true}addEventListener('blur',gone);addEventListener('pagehide',gone);document.addEventListener('visibilitychange',function(){if(document.hidden)gone()});location.href=${JSON.stringify(link).replace(/</g, '\u003c')};setTimeout(function(){if(!left)document.getElementById('fallback').style.display='block'},2500)</script>`;

/** The page a link opens in the browser: who invited you, and a button that opens Moonshine. It does not use the link up. */
async function joinPage(env, secret) {
  const wrap = (inner) => linkPage('Moonshine invite', inner);
  if (!validInviteSecret(secret)) return wrap('<h1 style="color:#ec5a76;font-size:24px">Invite not found</h1><p style="color:#b6a6bd">This link isn’t right. Ask for a new one.</p>');
  const row = await env.DB.prepare(
    `SELECT i.status, i.expires, u.username FROM invites i JOIN users u ON u.id = i.host_user WHERE i.token_hash = ?`,
  ).bind(await sha256(secret)).first();
  if (!row || row.status !== 'open' || row.expires < Date.now()) {
    return wrap('<h1 style="color:#ec5a76;font-size:24px">This invite is used up</h1><p style="color:#b6a6bd">An invite link works once, and only for a little while. Ask for a new one.</p>');
  }
  const who = row.username ? esc(row.username) : 'Someone';
  return wrap(`<h1 style="color:#ec5a76;font-size:24px">${who} invited you to play</h1>
<p style="color:#b6a6bd">Moonshine streams a game from their PC to yours. This link works once.</p>
<p><a href="moonshine://join/${secret}" style="${BUTTON}background:#c42847;color:#fff">Open in Moonshine</a></p>
<p><a href="/web#invite=${secret}" style="${BUTTON}background:#271e30;color:#f7f1f3">Play in your browser</a></p>
<p style="color:#b6a6bd;font-size:13px">No install: the game streams into a browser tab (best in Chrome or Edge).</p>
${getMoonshine()}`);
}

/** Where a Discord "Join" button lands: opens Moonshine on this PC, or offers to get it. Nothing secret is in it. */
function playPage(url) {
  const h = url.searchParams.get('h') || '';
  const u = url.searchParams.get('u') || '';
  const a = (url.searchParams.get('a') || '').slice(0, 100);
  const ok = /^[\w-]{8,64}$/.test(h) && /^[\w.-]{1,40}$/.test(u);
  const open = ok ? `moonshine://play?${new URLSearchParams({ h, u, a })}` : '';
  // No question here: Moonshine is opened at once and joins by itself. If it doesn't open (not installed,
  // or the browser blocked it: the page can't tell which), the buttons show.
  const inner = ok
    ? `<h1 style="color:#ec5a76;font-size:24px">Opening Moonshine…</h1>
<p style="color:#b6a6bd">Joining ${esc(u)}’s stream${a && !/^desktop$/i.test(a) ? ` (${esc(a)})` : ''}.</p>
<div id="fallback" style="display:none">
<p style="color:#b6a6bd;font-size:14px">Nothing opened? Moonshine may not be installed here yet, or it needs updating (joining needs 0.8.0 or newer).</p>
<p><a href="${esc(open)}" style="${BUTTON}background:#c42847;color:#fff">Open Moonshine</a></p>
${getMoonshine()}
</div>
${openApp(open)}`
    : '<h1 style="color:#ec5a76;font-size:24px">Link not right</h1><p style="color:#b6a6bd">Ask your friend to share their status again.</p>';
  return linkPage('Join in Moonshine', inner);
}

/** A party invite link: opens Moonshine with the party's code filled in (nothing secret beyond the code the host shared). */
function partyPage(url) {
  const c = (url.searchParams.get('c') || '').toUpperCase();
  const ok = /^[A-Z0-9]{4,10}$/.test(c);
  const open = ok ? 'moonshine://party?c=' + c : '';
  const inner = ok
    ? `<h1 style="color:#ec5a76;font-size:24px">Opening Moonshine…</h1>
<p style="color:#b6a6bd">Joining a party. Its code is <b>${esc(c)}</b>.</p>
<div id="fallback" style="display:none">
<p style="color:#b6a6bd;font-size:14px">Nothing opened? Moonshine may not be installed here yet, or it needs updating.</p>
<p><a href="${esc(open)}" style="${BUTTON}background:#c42847;color:#fff">Open Moonshine</a></p>
<p><a href="/web#party=${c}" style="${BUTTON}background:#271e30;color:#f7f1f3">Play in your browser</a></p>
<p><a href="${RELEASES_URL}" style="${BUTTON}background:#271e30;color:#f7f1f3">Get Moonshine</a></p>
</div>
${openApp(open)}`
    : '<h1 style="color:#ec5a76;font-size:24px">Link not right</h1><p style="color:#b6a6bd">Ask the host to share the party link again.</p>';
  return linkPage('Join a party in Moonshine', inner);
}

/**
 * Android App Links: with this file (and the app's verified https filter for /play) a tap on a Discord
 * Join button opens the Moonshine app directly on a phone that has it, with no page in between.
 * The fingerprint is the SHA-256 of the key Moonshine for Android is signed with.
 */
function assetLinks() {
  const fingerprint = 'dceb3cbafd6f03bbc684abd6dee4ef051fbb4ba83989b67797413c90099f3ecd'.toUpperCase().match(/../g).join(':');
  return new Response(JSON.stringify([{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: { namespace: 'android_app', package_name: 'com.moonshine.android', sha256_cert_fingerprints: [fingerprint] },
  }]), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600' } });
}

// ---- Arcade parties -------------------------------------------------------------------------------
//
// A host opens a party for a game (POST /party). Public parties are listed (GET /parties); private ones are
// joined with their code, or by the host's accepted friends. Joining is right away, or waits for the host's
// yes (ask_first). An approved member may ask the host PC for a direct connection and chat in the party's
// room (one PartyRoom Durable Object per party, nothing saved). Hosts can kick and block; anyone can report.
// A party whose host stops reporting (POST /party/beat, every minute) is closed after PARTY_STALE_MS.

const PARTY_STALE_MS = 3 * 60 * 1000;
const PARTY_MAX_PLAYERS = 8; // besides the host
const PARTY_LIST_MAX = 50;
const PARTY_TITLE_MAX = 40;

/** Easy to read out: no 0/O/1/I. */
const partyCode = () => {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return [...crypto.getRandomValues(new Uint8Array(6))].map((b) => letters[b % letters.length]).join('');
};

/** Tell all of a user's connected PCs that a party changed. */
async function notifyParty(env, userId, message) {
  try {
    const hub = hubOf(env, userId);
    await hub.fetch('https://hub/broadcast', { method: 'POST', body: JSON.stringify({ type: 'party', ...message }) });
  } catch (err) {
    console.error('party notify', userId, err && err.message);
  }
}

const LIST_KEY = new Request('https://moonshine.invalid/parties');
/** The public list is cached for 20 s; anything that changes it clears the cache (in this data centre) so hosts see it at once. */
const forgetList = () => caches.default.delete(LIST_KEY).catch(() => {});

const partyRoom = (env, id) => env.PARTY.get(env.PARTY.idFromName(String(id)));

const clampPlayers = (n, fallback) => Math.min(Math.max(Math.floor(Number(n) || fallback), 1), PARTY_MAX_PLAYERS);

async function partyById(env, id) {
  return env.DB.prepare(
    `SELECT p.*, u.username AS host_name, u.avatar AS host_avatar, d.host_uuid, d.port, d.name AS host_pc,
       (SELECT COUNT(*) FROM party_members m WHERE m.party = p.id AND m.status = 'in') AS players
     FROM parties p JOIN users u ON u.id = p.host_user JOIN devices d ON d.id = p.host_device WHERE p.id = ?`,
  ).bind(id).first();
}

/** Close a party: members are told, its chat is wiped. */
async function closeParty(env, party, reason) {
  const { results } = await env.DB.prepare('SELECT user FROM party_members WHERE party = ?').bind(party.id).all();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM party_members WHERE party = ?').bind(party.id),
    env.DB.prepare('DELETE FROM parties WHERE id = ?').bind(party.id),
  ]);
  try { await partyRoom(env, party.id).fetch('https://room/close', { method: 'POST' }); } catch { /* nobody there */ }
  try { await callRoom(env, `p${party.id}`).fetch('https://call/close', { method: 'POST', body: JSON.stringify({ reason: 'closed' }) }); } catch { /* nobody in voice */ }
  await forgetList();
  const msg = { what: 'closed', party: party.id, reason };
  await Promise.all([party.host_user, ...results.map((r) => r.user)].map((u) => notifyParty(env, u, msg)));
}

async function openParty(env, me, body) {
  if (me.guest) return fail(403, 'Not available to guests.');
  const title = cleanText(body.title, PARTY_TITLE_MAX);
  if (!title) return fail(400, 'Give the party a name.');
  const device = await env.DB.prepare('SELECT host_uuid, kind FROM devices WHERE id = ?').bind(me.device_id).first();
  if (!device || !device.host_uuid || device.kind) return fail(400, 'Only a PC that is hosting can open a party.');
  const old = await env.DB.prepare('SELECT * FROM parties WHERE host_user = ?').bind(me.user_id).first();
  if (old) await closeParty(env, old, 'replaced');
  const now = Date.now();
  const row = await env.DB.prepare(
    `INSERT INTO parties (host_user, host_device, title, game, max_players, visibility, ask_first, code, created, beat)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id, code`,
  ).bind(me.user_id, me.device_id, title, cleanText(body.game, 80), clampPlayers(body.maxPlayers, 3),
    body.visibility === 'private' ? 'private' : 'public', body.askFirst ? 1 : 0, partyCode(), now, now).first();
  await forgetList();
  return json({ id: row.id, code: row.code });
}

async function updateParty(env, me, body) {
  const p = await hostedParty(env, me);
  if (!p) return fail(404, 'You have no party open.');
  const title = body.title === undefined ? p.title : cleanText(body.title, PARTY_TITLE_MAX) || p.title;
  const max = body.maxPlayers === undefined ? p.max_players : clampPlayers(body.maxPlayers, p.max_players);
  const visibility = body.visibility === undefined ? p.visibility : body.visibility === 'private' ? 'private' : 'public';
  const ask = body.askFirst === undefined ? p.ask_first : body.askFirst ? 1 : 0;
  const game = body.game === undefined ? p.game : cleanText(body.game, 80);
  await env.DB.prepare('UPDATE parties SET title = ?, max_players = ?, visibility = ?, ask_first = ?, game = ?, beat = ? WHERE id = ?')
    .bind(title, max, visibility, ask, game, Date.now(), p.id).run();
  await forgetList();
  return json({ ok: true });
}

async function beatParty(env, me) {
  const res = await env.DB.prepare('UPDATE parties SET beat = ? WHERE host_user = ?').bind(Date.now(), me.user_id).run();
  return res.meta.changes ? json({ ok: true }) : fail(404, 'You have no party open.');
}

async function closeMyParty(env, me) {
  const p = await hostedParty(env, me);
  if (p) await closeParty(env, p, 'closed');
  return json({ ok: true });
}

/** Public parties, the same for everybody (cached for 20 s), minus the ones whose host blocked you. */
async function listParties(env, me, ctx) {
  const cache = caches.default;
  let rows;
  const hit = await cache.match(LIST_KEY);
  if (hit) {
    rows = await hit.json();
  } else {
    const { results } = await env.DB.prepare(
      `SELECT p.id, p.title, p.game, p.max_players, p.ask_first, p.host_user, u.username AS host, u.avatar AS host_avatar,
         (SELECT COUNT(*) FROM party_members m WHERE m.party = p.id AND m.status = 'in') AS players
       FROM parties p JOIN users u ON u.id = p.host_user
       WHERE p.visibility = 'public' AND p.beat > ? ORDER BY p.created DESC LIMIT ?`,
    ).bind(Date.now() - PARTY_STALE_MS, PARTY_LIST_MAX).all();
    rows = results;
    ctx.waitUntil(cache.put(LIST_KEY, new Response(JSON.stringify(rows), { headers: { 'Cache-Control': 'public, max-age=20' } })));
  }
  const { results: blockers } = await env.DB.prepare('SELECT owner FROM blocks WHERE blocked = ?').bind(me.user_id).all();
  const hidden = new Set(blockers.map((b) => b.owner));
  const { results: mine } = await env.DB.prepare('SELECT party, status FROM party_members WHERE user = ?').bind(me.user_id).all();
  const status = new Map(mine.map((m) => [m.party, m.status]));
  return json({
    friends: await friendParties(env, me, hidden),
    parties: rows.filter((p) => !hidden.has(p.host_user) && p.host_user !== me.user_id).map((p) => ({
      id: p.id, title: p.title, game: p.game, host: p.host || '', hostAvatar: p.host_avatar || '',
      players: p.players, maxPlayers: p.max_players, askFirst: Boolean(p.ask_first), mine: status.get(p.id) || '',
    })),
  });
}

/** Private parties of the host's accepted friends are listed to those friends, not to everyone. */
async function friendParties(env, me, hidden) {
  const { results } = await env.DB.prepare(
    `SELECT p.id, p.title, p.game, p.max_players, p.ask_first, p.host_user, u.username AS host, u.avatar AS host_avatar,
       (SELECT COUNT(*) FROM party_members m WHERE m.party = p.id AND m.status = 'in') AS players
     FROM parties p JOIN users u ON u.id = p.host_user
     WHERE p.visibility = 'private' AND p.beat > ?1 AND p.host_user IN
       (SELECT CASE WHEN a = ?2 THEN b ELSE a END FROM friends WHERE status = 'accepted' AND (a = ?2 OR b = ?2))`,
  ).bind(Date.now() - PARTY_STALE_MS, me.user_id).all();
  return results.filter((p) => !hidden.has(p.host_user)).map((p) => ({
    id: p.id, title: p.title, game: p.game, host: p.host || '', hostAvatar: p.host_avatar || '',
    players: p.players, maxPlayers: p.max_players, askFirst: Boolean(p.ask_first), private: true,
  }));
}

/** The party a user hosts, is in, or is waiting for; null if none. Hosts also see who is asking. */
async function myParty(env, me) {
  let id = (await hostedParty(env, me) || {}).id;
  let role = 'host';
  let status = 'in';
  if (!id) {
    const m = await env.DB.prepare('SELECT party, status FROM party_members WHERE user = ?').bind(me.user_id).first();
    if (!m) return json({ party: null });
    id = m.party; role = 'member'; status = m.status;
  }
  const p = await partyById(env, id);
  if (!p) return json({ party: null });
  const { results } = await env.DB.prepare(
    'SELECT m.user, m.status, m.muted, u.username, u.avatar FROM party_members m JOIN users u ON u.id = m.user WHERE m.party = ? ORDER BY m.joined',
  ).bind(id).all();
  const members = results.filter((m) => role === 'host' || m.status === 'in')
    .map((m) => ({ user: m.user, username: m.username || 'Player', avatar: m.avatar || '', status: m.status, muted: Boolean(m.muted) }));
  return json({
    party: {
      id: p.id, title: p.title, game: p.game, maxPlayers: p.max_players, visibility: p.visibility, askFirst: Boolean(p.ask_first),
      role, status, code: role === 'host' ? p.code : '', members,
      host: { userId: p.host_user, device: p.host_device, uuid: p.host_uuid, port: p.port, name: p.host_pc, user: p.host_name || '', avatar: p.host_avatar || '' },
    },
  });
}

async function removeMember(env, partyId, userId, reason) {
  await env.DB.prepare('DELETE FROM party_members WHERE party = ? AND user = ?').bind(partyId, userId).run();
  try {
    await partyRoom(env, partyId).fetch('https://room/kick', { method: 'POST', body: JSON.stringify({ user: userId, reason }) });
  } catch { /* nobody in the room */ }
  try {
    await callRoom(env, `p${partyId}`).fetch('https://call/kick', { method: 'POST', body: JSON.stringify({ user: userId }) });
  } catch { /* not in voice */ }
  const party = await env.DB.prepare('SELECT host_user FROM parties WHERE id = ?').bind(partyId).first();
  if (party) await notifyParty(env, party.host_user, { what: 'left', party: partyId, user: userId, reason });
  await notifyParty(env, userId, { what: 'removed', party: partyId, reason });
}

async function joinParty(env, me, body) {
  if (me.guest) return fail(403, 'Not available to guests.');
  const code = String(body.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  let found = null;
  if (code) {
    found = await env.DB.prepare('SELECT id FROM parties WHERE code = ?').bind(code).first();
  } else if (Number.isInteger(body.id)) {
    found = await env.DB.prepare('SELECT id, visibility, host_user FROM parties WHERE id = ?').bind(body.id).first();
    if (found && found.visibility !== 'public' && !(await areFriends(env, me.user_id, found.host_user))) found = null;
  }
  const party = found && await partyById(env, found.id);
  if (!party || party.beat < Date.now() - PARTY_STALE_MS) return fail(404, 'That party isn’t open, or the code is wrong.');
  if (party.host_user === me.user_id) return fail(400, 'That’s your own party.');
  if (await env.DB.prepare('SELECT 1 AS ok FROM blocks WHERE owner = ? AND blocked = ?').bind(party.host_user, me.user_id).first()) {
    return fail(403, 'You can’t join this party.');
  }
  const existing = await env.DB.prepare('SELECT status FROM party_members WHERE party = ? AND user = ?').bind(party.id, me.user_id).first();
  if (existing) return json({ status: existing.status, party: party.id });
  if (party.players >= party.max_players) return fail(409, 'This party is full.');
  const other = await env.DB.prepare('SELECT party FROM party_members WHERE user = ?').bind(me.user_id).first();
  if (other) await removeMember(env, other.party, me.user_id, 'left'); // one party at a time
  const status = party.ask_first ? 'pending' : 'in';
  await env.DB.prepare('INSERT INTO party_members (party, user, status, joined) VALUES (?, ?, ?, ?)')
    .bind(party.id, me.user_id, status, Date.now()).run();
  await notifyParty(env, party.host_user, {
    what: status === 'in' ? 'joined' : 'request', party: party.id, user: me.user_id, username: me.username || 'Player',
  });
  return json({ status, party: party.id });
}

async function leaveParty(env, me) {
  const m = await env.DB.prepare('SELECT party FROM party_members WHERE user = ?').bind(me.user_id).first();
  if (m) await removeMember(env, m.party, me.user_id, 'left');
  return json({ ok: true });
}

/** The party this user hosts. */
const hostedParty = (env, me) => env.DB.prepare('SELECT * FROM parties WHERE host_user = ?').bind(me.user_id).first();

async function answerParty(env, me, body) {
  const p = await hostedParty(env, me);
  const user = Number(body.user);
  if (!p || !Number.isInteger(user)) return fail(404, 'You have no party open.');
  if (!body.allow) {
    await removeMember(env, p.id, user, 'denied');
    return json({ ok: true });
  }
  const full = await env.DB.prepare("SELECT COUNT(*) AS n FROM party_members WHERE party = ? AND status = 'in'").bind(p.id).first();
  if (full.n >= p.max_players) return fail(409, 'Your party is full.');
  const res = await env.DB.prepare("UPDATE party_members SET status = 'in' WHERE party = ? AND user = ? AND status = 'pending'").bind(p.id, user).run();
  if (res.meta.changes) await notifyParty(env, user, { what: 'allowed', party: p.id });
  return json({ ok: true });
}

async function kickFromParty(env, me, body) {
  const p = await hostedParty(env, me);
  const user = Number(body.user);
  if (!p || !Number.isInteger(user)) return fail(404, 'You have no party open.');
  if (body.block) await env.DB.prepare('INSERT OR IGNORE INTO blocks (owner, blocked) VALUES (?, ?)').bind(me.user_id, user).run();
  await removeMember(env, p.id, user, body.block ? 'blocked' : 'kicked');
  return json({ ok: true });
}

/** The host silences (or lets speak again) a member in the party chat. They stay in the party and can read it. */
async function muteInParty(env, me, body) {
  const p = await hostedParty(env, me);
  const user = Number(body.user);
  if (!p || !Number.isInteger(user) || user === me.user_id) return fail(404, 'You have no party open.');
  const muted = body.muted ? 1 : 0;
  const res = await env.DB.prepare('UPDATE party_members SET muted = ? WHERE party = ? AND user = ?').bind(muted, p.id, user).run();
  if (!res.meta || !res.meta.changes) return fail(404, 'They aren’t in your party.');
  await partyRoom(env, p.id).fetch('https://room/mute', { method: 'POST', body: JSON.stringify({ user, muted: Boolean(muted) }) });
  return json({ ok: true });
}

/** Stop seeing (and being seen by) a person's parties; if they are in yours they go. */
async function blockUser(env, me, body) {
  const user = Number(body.user);
  if (!Number.isInteger(user) || user === me.user_id) return fail(400, 'bad request');
  await env.DB.prepare('INSERT OR IGNORE INTO blocks (owner, blocked) VALUES (?, ?)').bind(me.user_id, user).run();
  const p = await hostedParty(env, me);
  if (p) await removeMember(env, p.id, user, 'blocked');
  return json({ ok: true });
}

async function reportParty(env, me, body) {
  const target = Number(body.user);
  const partyId = Number(body.party);
  if (!Number.isInteger(target) || !Number.isInteger(partyId) || target === me.user_id) return fail(400, 'bad request');
  const ok = await env.DB.prepare(
    `SELECT 1 AS ok FROM parties p WHERE p.id = ?1 AND (p.host_user = ?2 OR EXISTS (SELECT 1 FROM party_members m WHERE m.party = p.id AND m.user = ?2))`,
  ).bind(partyId, me.user_id).first();
  if (!ok) return fail(404, 'You can only report people in your own party.');
  const recent = await env.DB.prepare('SELECT COUNT(*) AS n FROM reports WHERE reporter = ? AND created > ?').bind(me.user_id, Date.now() - 3600000).first();
  if (recent.n >= 10) return fail(429, 'You have sent a lot of reports. Try again later.');
  let log = '';
  try { log = (await (await partyRoom(env, partyId).fetch('https://room/history')).text()).slice(0, 8000); } catch { /* no chat */ }
  await env.DB.prepare('INSERT INTO reports (party, reporter, target, reason, log, created) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(partyId, me.user_id, target, cleanText(body.reason, 300), log, Date.now()).run();
  return json({ ok: true });
}

/** Chat: a one-time pass (the same kind the live link uses) opens the party's room for a member or the host. */
async function partyChatConnect(env, request, url) {
  if ((request.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') return fail(426, 'WebSocket only');
  const ticket = url.searchParams.get('ticket') || '';
  if (!validSession(ticket)) return fail(401, 'Sign in again.');
  const row = await env.DB.prepare('DELETE FROM hub_tickets WHERE ticket = ? RETURNING user_id, created').bind(ticket).first();
  if (!row || Date.now() - row.created > TICKET_TTL_MS) return fail(401, 'Sign in again.');
  const user = await env.DB.prepare('SELECT username, banned FROM users WHERE id = ?').bind(row.user_id).first();
  if (!user || user.banned) return fail(403, 'Not available.');
  const party = await env.DB.prepare(
    `SELECT id, host_user FROM parties WHERE host_user = ?1
     UNION SELECT p.id, p.host_user FROM party_members m JOIN parties p ON p.id = m.party WHERE m.user = ?1 AND m.status = 'in'`,
  ).bind(row.user_id).first();
  if (!party) return fail(403, 'You aren’t in a party.');
  const q = new URLSearchParams({ user: String(row.user_id), name: user.username || 'Player', host: party.host_user === row.user_id ? '1' : '0' });
  return partyRoom(env, party.id).fetch(`https://room/connect?${q}`, { headers: request.headers });
}

/** The chat room of one party: members only; the last 50 messages are kept until the party closes. */
export class PartyRoom extends DurableObject {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/connect') {
      const user = url.searchParams.get('user') || '';
      if (!/^\d+$/.test(user)) return new Response('bad user', { status: 400 });
      // The same account can be in the chat from several devices at once: it is announced once, when its first connects
      const alreadyHere = this.ctx.getWebSockets(user).length > 0;
      const pair = new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1], [user]);
      const who = { user: Number(user), name: (url.searchParams.get('name') || 'Player').slice(0, 40), host: url.searchParams.get('host') === '1', last: 0 };
      pair[1].serializeAttachment(who);
      pair[1].send(JSON.stringify({ type: 'history', messages: (await this.ctx.storage.get('history')) || [] }));
      if (!alreadyHere) await this.say(null, `${who.name} joined`);
      return new Response(null, { status: 101, webSocket: pair[0] });
    }
    if (url.pathname === '/kick' && request.method === 'POST') {
      const { user, reason } = await request.json();
      const name = this.ctx.getWebSockets(String(user)).map((ws) => (ws.deserializeAttachment() || {}).name)[0];
      for (const ws of this.ctx.getWebSockets(String(user))) {
        try { ws.send(JSON.stringify({ type: 'removed', reason })); ws.close(4001, String(reason || 'removed').slice(0, 40)); } catch { /* closing */ }
      }
      if (name && reason === 'left') await this.say(null, `${name} left`);
      return new Response('ok');
    }
    if (url.pathname === '/mute' && request.method === 'POST') {
      const { user, muted } = await request.json();
      const set = new Set((await this.ctx.storage.get('muted')) || []);
      if (muted) set.add(Number(user)); else set.delete(Number(user));
      await this.ctx.storage.put('muted', [...set]);
      for (const ws of this.ctx.getWebSockets(String(user))) {
        try { ws.send(JSON.stringify({ type: 'muted', muted: Boolean(muted) })); } catch { /* closing */ }
      }
      return new Response('ok');
    }
    if (url.pathname === '/close' && request.method === 'POST') {
      for (const ws of this.ctx.getWebSockets()) {
        try { ws.send(JSON.stringify({ type: 'removed', reason: 'closed' })); ws.close(4001, 'closed'); } catch { /* closing */ }
      }
      await this.ctx.storage.deleteAll();
      return new Response('ok');
    }
    if (url.pathname === '/history') {
      const history = (await this.ctx.storage.get('history')) || [];
      return new Response(history.map((m) => `${m.name || '*'}: ${m.text}`).join('\n'));
    }
    return new Response('not found', { status: 404 });
  }

  /** Keep (the last 50) and send to everyone. A notice has no name. */
  async say(who, text) {
    const message = { type: 'message', name: who ? who.name : '', user: who ? who.user : 0, host: who ? who.host : false, text, at: Date.now() };
    const history = (await this.ctx.storage.get('history')) || [];
    history.push({ name: message.name, user: message.user, host: message.host, text, at: message.at });
    await this.ctx.storage.put('history', history.slice(-50));
    const out = JSON.stringify(message);
    for (const ws of this.ctx.getWebSockets()) {
      try { ws.send(out); } catch { /* closing */ }
    }
  }

  async webSocketMessage(ws, raw) {
    const who = ws.deserializeAttachment();
    if (!who || typeof raw !== 'string') return;
    let data;
    try { data = JSON.parse(raw); } catch { return; }
    const text = cleanText(data && data.text, 300);
    if (!text) return;
    if (!who.host && ((await this.ctx.storage.get('muted')) || []).includes(who.user)) {
      try { ws.send(JSON.stringify({ type: 'muted', muted: true })); } catch { /* closing */ }
      return;
    }
    const now = Date.now();
    if (now - (who.last || 0) < 1000) { // about a message a second
      try { ws.send(JSON.stringify({ type: 'slow' })); } catch { /* closing */ }
      return;
    }
    ws.serializeAttachment({ ...who, last: now });
    await this.say(who, text);
  }

  async webSocketClose(ws) {
    try { ws.close(1000, 'bye'); } catch { /* already closed */ }
  }

  async webSocketError(ws) {
    try { ws.close(1011, 'error'); } catch { /* already closed */ }
  }
}

// ---- Voice calls ---------------------------------------------------------------------------------
//
// A call is a CallRoom (one Durable Object per call). Everyone in it holds a WebSocket to the room, which
// only passes the voice set-up (offers, answers, network candidates) between them and tells everyone who
// is there, muted or deafened; the voice itself goes straight between the devices (or through the relay).
// Friend calls ring through the live link of every device of the person called that can take a call.
// Whoever is in a call can ring their own friends into it. Party voice ("p<party id>") is open to the
// party's host and its members, and never rings anyone.

const CALL_MAX = 10;
const callRoom = (env, id) => env.CALL.get(env.CALL.idFromName(String(id)));
const validCallId = (id) => typeof id === 'string' && /^(f[A-Za-z0-9_-]{22}|p[1-9]\d{0,11})$/.test(id);

/** Ring these users' devices that can take a call (TVs never ring; they ignore it anyway). */
async function ring(env, me, call, targets, people) {
  const message = { type: 'call-ring', call, from: { username: me.username || '', avatar: me.avatar || '' }, people };
  await Promise.all(targets.map((t) => pushTo(env, t, message).catch(() => false)));
}

/** People to ring: accepted friends of `me` with a device online that has calls. Returns { ok: [{user, devices}], unavailable: [names] }. */
async function callTargets(env, me, usernames) {
  const ok = [];
  const unavailable = [];
  for (const name of usernames) {
    const friend = await acceptedFriend(env, me, String(name || ''));
    if (!friend) { unavailable.push(String(name || '')); continue; }
    const devices = await onlineDevices(env, [friend.id], CALLS_SINCE);
    if (devices.length) ok.push({ user: friend, devices }); else unavailable.push(friend.username);
  }
  return { ok, unavailable };
}

async function startCall(env, me, body) {
  if (!me.username) return fail(400, 'Pick a username first.');
  const names = Array.isArray(body.usernames) ? [...new Set(body.usernames.map(String))].slice(0, CALL_MAX - 1) : [];
  if (!names.length) return fail(400, 'Pick someone to call.');
  const { ok, unavailable } = await callTargets(env, me, names);
  if (!ok.length) {
    return fail(409, names.length === 1
      ? `${unavailable[0] || 'They'} can’t take a call right now: they need Moonshine open on a PC, on a phone or in a browser, updated to ${CALLS_SINCE} or newer.`
      : 'None of them can take a call right now: they need Moonshine open on a PC, on a phone or in a browser, updated to the newest version.');
  }
  const call = `f${randomToken(16)}`;
  await callRoom(env, call).fetch('https://call/invite', { method: 'POST', body: JSON.stringify({ users: [me.user_id, ...ok.map((t) => t.user.id)] }) });
  const people = [me.username, ...ok.map((t) => t.user.username)];
  for (const t of ok) await ring(env, me, call, t.devices, people);
  return json({ call, rung: ok.map((t) => t.user.username), unavailable });
}

async function inviteToCall(env, me, body) {
  const call = String(body.call || '');
  if (!validCallId(call) || !call.startsWith('f')) return fail(400, 'bad request');
  const room = callRoom(env, call);
  const { users, people } = await (await room.fetch('https://call/members')).json();
  if (!users.includes(me.user_id)) return fail(403, 'You aren’t in that call.');
  if (users.length >= CALL_MAX) return fail(409, `A call can have up to ${CALL_MAX} people.`);
  const { ok, unavailable } = await callTargets(env, me, [body.username]);
  if (!ok.length) return fail(409, `${unavailable[0] || 'They'} can’t take a call right now.`);
  const t = ok[0];
  if (users.includes(t.user.id)) return fail(409, `${t.user.username} is already in the call.`);
  await room.fetch('https://call/invite', { method: 'POST', body: JSON.stringify({ users: [t.user.id], name: t.user.username, by: me.username }) });
  await ring(env, me, call, t.devices, [...people, t.user.username]);
  return json({ ok: true });
}

async function declineCall(env, me, body) {
  const call = String(body.call || '');
  if (!validCallId(call) || !call.startsWith('f')) return fail(400, 'bad request');
  await callRoom(env, call).fetch('https://call/decline', { method: 'POST', body: JSON.stringify({ user: me.user_id, name: me.username || '' }) });
  await stopRinging(env, me.user_id, call);
  return json({ ok: true });
}

/**
 * This user's devices stop ringing for this call: 'call-taken' when it was answered or declined on one of
 * them, 'call-over' when everyone hung up before they answered (shown as a missed call).
 */
async function stopRinging(env, userId, call, type = 'call-taken') {
  try {
    await hubOf(env, userId).fetch('https://hub/broadcast', { method: 'POST', body: JSON.stringify({ type, call }) });
  } catch { /* nothing connected */ }
}

async function callConnect(env, request, url) {
  if ((request.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') return fail(426, 'WebSocket only');
  const ticket = url.searchParams.get('ticket') || '';
  const call = url.searchParams.get('call') || '';
  if (!validSession(ticket) || !validCallId(call)) return fail(401, 'Sign in again.');
  const row = await env.DB.prepare('DELETE FROM hub_tickets WHERE ticket = ? RETURNING user_id, created').bind(ticket).first();
  if (!row || Date.now() - row.created > TICKET_TTL_MS) return fail(401, 'Sign in again.');
  const user = await env.DB.prepare('SELECT username, avatar, banned, guest FROM users WHERE id = ?').bind(row.user_id).first();
  if (!user || user.banned || user.guest) return fail(403, 'Not available.');
  if (call.startsWith('p')) {
    const party = Number(call.slice(1));
    const ok = await env.DB.prepare(`SELECT 1 AS ok FROM parties p WHERE p.id = ?1 AND ${inParty('?2')}`).bind(party, row.user_id).first();
    if (!ok) return fail(403, 'You aren’t in that party.');
  }
  const q = new URLSearchParams({ user: String(row.user_id), name: user.username || 'Player', avatar: user.avatar || '', call, party: call.startsWith('p') ? '1' : '0' });
  return callRoom(env, call).fetch(`https://call/connect?${q}`, { headers: request.headers });
}

/**
 * One call. Each WebSocket is one device in the call (tagged with its user id); an account is in a call
 * from one device at a time, and joining from another moves it there. Storage holds who was rung, so
 * only they (and, in party voice, the party) can come in; it is wiped once everyone has left.
 */
export class CallRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  people(except) {
    return this.ctx.getWebSockets().filter((ws) => ws !== except && ws.readyState === WebSocket.READY_STATE_OPEN)
      .map((ws) => ws.deserializeAttachment()).filter(Boolean)
      .map(({ peer, user, name, avatar, muted, deafened }) => ({ peer, user, name, avatar, muted, deafened }));
  }

  send(ws, message) {
    try { ws.send(JSON.stringify(message)); } catch { /* closing */ }
  }

  broadcast(message, except) {
    for (const ws of this.ctx.getWebSockets()) if (ws !== except) this.send(ws, message);
  }

  async fetch(request) {
    const url = new URL(request.url);
    const body = request.method === 'POST' ? await request.json().catch(() => ({})) : {};
    if (url.pathname === '/invite') {
      const invited = new Set((await this.ctx.storage.get('invited')) || []);
      for (const u of body.users || []) invited.add(Number(u));
      await this.ctx.storage.put('invited', [...invited]);
      if (body.name) this.broadcast({ type: 'ringing', name: body.name, by: body.by || '' });
      return new Response('ok');
    }
    if (url.pathname === '/decline') {
      const user = Number(body.user);
      const invited = ((await this.ctx.storage.get('invited')) || []).filter((u) => u !== user);
      await this.ctx.storage.put('invited', invited);
      if (!this.ctx.getWebSockets(String(user)).length) this.broadcast({ type: 'declined', name: String(body.name || '') });
      if (!invited.length) await this.forgetIfEmpty();
      return new Response('ok');
    }
    if (url.pathname === '/members') {
      const people = this.people(null);
      return Response.json({ users: [...new Set(people.map((p) => p.user))], people: people.map((p) => p.name) });
    }
    if (url.pathname === '/kick' || url.pathname === '/close') {
      const list = url.pathname === '/kick' ? this.ctx.getWebSockets(String(Number(body.user))) : this.ctx.getWebSockets();
      for (const ws of list) {
        this.send(ws, { type: 'ended', reason: body.reason || 'removed' });
        try { ws.close(4001, 'removed'); } catch { /* closing */ }
      }
      if (url.pathname === '/close') await this.ctx.storage.deleteAll();
      return new Response('ok');
    }
    if (url.pathname === '/connect') {
      const user = Number(url.searchParams.get('user'));
      if (!Number.isInteger(user)) return new Response('bad user', { status: 400 });
      const party = url.searchParams.get('party') === '1';
      const call = url.searchParams.get('call') || '';
      const mine = this.ctx.getWebSockets(String(user));
      if (!party && !mine.length && !((await this.ctx.storage.get('invited')) || []).includes(user)) {
        return new Response('not invited', { status: 403 });
      }
      if (!mine.length && new Set(this.people(null).map((p) => p.user)).size >= CALL_MAX) return new Response('full', { status: 409 });
      // In a call from one device at a time: joining from another moves the call there
      for (const old of mine) {
        const was = old.deserializeAttachment();
        this.send(old, { type: 'ended', reason: 'moved' });
        try { old.close(4002, 'moved'); } catch { /* closing */ }
        if (was) this.broadcast({ type: 'left', peer: was.peer }, old);
      }
      const pair = new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1], [String(user)]);
      const me = { peer: randomToken(9), user, name: (url.searchParams.get('name') || 'Player').slice(0, 40), avatar: (url.searchParams.get('avatar') || '').slice(0, 80), muted: false, deafened: false, call };
      pair[1].serializeAttachment(me);
      // The newcomer starts the voice set-up with everyone already here (so two sides never both start it)
      this.send(pair[1], { type: 'welcome', you: me.peer, people: this.people(pair[1]) });
      this.broadcast({ type: 'joined', person: { peer: me.peer, user, name: me.name, avatar: me.avatar, muted: false, deafened: false } }, pair[1]);
      if (!party) {
        const joined = new Set((await this.ctx.storage.get('joined')) || []);
        if (!joined.has(user)) await this.ctx.storage.put('joined', [...joined, user]);
        await stopRinging(this.env, user, call);
      }
      return new Response(null, { status: 101, webSocket: pair[0] });
    }
    return new Response('not found', { status: 404 });
  }

  async webSocketMessage(ws, raw) {
    const me = ws.deserializeAttachment();
    if (!me || typeof raw !== 'string' || raw.length > 20000) return;
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (msg.type === 'signal' && typeof msg.to === 'string') {
      const to = this.ctx.getWebSockets().find((w) => (w.deserializeAttachment() || {}).peer === msg.to);
      if (to) this.send(to, { type: 'signal', from: me.peer, data: msg.data });
    } else if (msg.type === 'state') {
      const next = { ...me, muted: Boolean(msg.muted), deafened: Boolean(msg.deafened) };
      ws.serializeAttachment(next);
      this.broadcast({ type: 'state', peer: me.peer, muted: next.muted, deafened: next.deafened }, ws);
    } else if (msg.type === 'leave') {
      try { ws.close(1000, 'left'); } catch { /* closing */ }
      await this.gone(ws);
    }
  }

  async gone(ws) {
    const me = ws.deserializeAttachment();
    if (!me || me.gone) return;
    ws.serializeAttachment({ ...me, gone: true });
    this.broadcast({ type: 'left', peer: me.peer }, ws);
    await this.forgetIfEmpty(me.call);
  }

  /** Nobody left in the call: forget it, and stop the phones of anyone still being rung (friend calls). */
  async forgetIfEmpty(call) {
    if (this.people(null).length) return;
    const invited = (await this.ctx.storage.get('invited')) || [];
    const joined = (await this.ctx.storage.get('joined')) || [];
    await this.ctx.storage.deleteAll();
    if (call && call.startsWith('f')) {
      await Promise.all(invited.filter((u) => !joined.includes(u)).map((u) => stopRinging(this.env, u, call, 'call-over')));
    }
  }

  async webSocketClose(ws) {
    try { ws.close(1000, 'bye'); } catch { /* already closed */ }
    await this.gone(ws);
  }

  async webSocketError(ws) {
    try { ws.close(1011, 'error'); } catch { /* already closed */ }
    await this.gone(ws);
  }
}

// ---- Playing in a browser ---------------------------------------------------------------------------
//
// The browser player (/web) asks to play a PC it may reach (POST /web/start: the same friend, own PC, invite
// guest and party rules as a direct connection). The service makes a room, tells the host PC (hub message
// "web-start"), and both sides open the room's socket (GET /web/ws). The room only passes their messages to
// each other: the video set-up and, after that, nothing. The stream itself goes straight from the host PC
// to the browser (or through the relay), never through here. The host's Moonshine decides what this person
// may do there, and the host engine enforces it, exactly as for an installed Moonshine.

const WEB_SINCE = '0.9.6'; // the first Moonshine (on the host PC) that can be played from a browser
const WEB_ROOM_WAIT_MS = 2 * 60 * 1000; // both sides must arrive within this
const webRoom = (env, id) => env.WEB.get(env.WEB.idFromName(id));
const validRoom = (r) => typeof r === 'string' && /^[A-Za-z0-9_-]{20,32}$/.test(r);

/** The browser player. Everything it shows is set as text by its own script, and it only talks to this service. */
const WEB_HTML = WEB_PAGE.replaceAll('__WEB_SINCE__', WEB_SINCE)
  .replace('/*__APP_CSS__*/', () => APP_CSS)
  .replace('/*__APP_SCRIPTS__*/', () => `${APP_SELECT}\n${APP_TOOLTIP}\n${APP_SOUNDS}`)
  .replace('/*__APP_SHARED__*/', () => APP_SHARED)
  .replace('/*__APP_CALLBAR__*/', () => APP_CALLBAR)
  .replace('/*__APP_CALL_ENGINE__*/', () => APP_CALL_ENGINE)
  .replace('/*__APP_CALLS__*/', () => APP_CALLS)
  .replace('/*__APP_SPEEDTEST__*/', () => APP_SPEEDTEST)
  .replaceAll('__APP_LOGO__', `data:image/svg+xml,${encodeURIComponent(APP_LOGO)}`);
const webPage = (url) => new Response(WEB_HTML, {
  headers: {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self' ${url.protocol === 'https:' ? 'wss' : 'ws'}://${url.host} https://speed.cloudflare.com; img-src 'self' data: blob:; media-src 'self' blob:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
    'Permissions-Policy': 'gamepad=(self), fullscreen=(self), microphone=(self)',
  },
});

async function webStart(env, me, body) {
  const target = await reachableDevice(env, me, body.device);
  if (!target) return fail(404, 'That PC isn’t one you can play.');
  const dev = await env.DB.prepare('SELECT kind, version, host_uuid, hosting, last_seen FROM devices WHERE id = ?').bind(target.id).first();
  if (!dev || dev.kind || !dev.host_uuid) return fail(404, 'That PC isn’t one you can play.');
  if (Date.now() - dev.last_seen >= ONLINE_MS) return fail(409, 'That PC is offline.');
  if (!dev.hosting) return fail(409, 'That PC isn’t sharing right now.');
  if (compareVersions(dev.version, WEB_SINCE) < 0) {
    return fail(409, `That PC needs Moonshine ${WEB_SINCE} or newer before it can be played in a browser.`);
  }
  const room = randomToken(16);
  await webRoom(env, room).fetch('https://web/init', { method: 'POST', body: JSON.stringify({ viewer: me.device_id, host: target.id }) });
  const name = cleanText(body.name, 40) || 'Browser';
  const inv = me.guest ? await guestInvite(env, me.user_id) : null;
  const sent = await pushTo(env, target, {
    type: 'web-start',
    room,
    from: me.guest
      ? { username: 'Guest', device: me.device_id, name, guest: true, invite: inv ? inv.id : 0 }
      : { username: me.username || '', device: me.device_id, name, ...(target.party ? { party: target.party, user: me.user_id } : {}) },
  });
  if (!sent) return fail(409, 'Their Moonshine isn’t connected right now.');
  return json({ room });
}

/** A room's socket, for the browser that asked or the PC it asked (a one-time pass from /hub/ticket). */
async function webConnect(env, request, url) {
  if ((request.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') return fail(426, 'WebSocket only');
  const ticket = url.searchParams.get('ticket') || '';
  const room = url.searchParams.get('room') || '';
  if (!validSession(ticket) || !validRoom(room)) return fail(401, 'Sign in again.');
  const row = await env.DB.prepare('DELETE FROM hub_tickets WHERE ticket = ? RETURNING device_id, user_id, created').bind(ticket).first();
  if (!row || Date.now() - row.created > TICKET_TTL_MS) return fail(401, 'Sign in again.');
  const user = await env.DB.prepare('SELECT banned FROM users WHERE id = ?').bind(row.user_id).first();
  if (!user || user.banned) return fail(403, 'Not available.');
  return webRoom(env, room).fetch(`https://web/connect?device=${row.device_id}`, { headers: request.headers });
}

/**
 * One browser play session: two sockets at most, tagged "viewer" (the browser) and "host" (the PC). Messages
 * from one side go to the other as they are. Storage holds which devices may come in; it is wiped once both
 * have left, or if they never both turned up.
 */
export class WebRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  open(role) {
    return this.ctx.getWebSockets(role).filter((ws) => ws.readyState === WebSocket.READY_STATE_OPEN);
  }

  send(sockets, text) {
    for (const ws of sockets) {
      try { ws.send(text); } catch { /* closing */ }
    }
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/init' && request.method === 'POST') {
      const { viewer, host } = await request.json();
      await this.ctx.storage.put('room', { viewer: Number(viewer), host: Number(host), created: Date.now() });
      await this.ctx.storage.setAlarm(Date.now() + WEB_ROOM_WAIT_MS);
      return new Response('ok');
    }
    if (url.pathname === '/connect') {
      const room = await this.ctx.storage.get('room');
      if (!room) return new Response('This play session has ended.', { status: 410 });
      const device = Number(url.searchParams.get('device'));
      const role = device === room.viewer ? 'viewer' : device === room.host ? 'host' : '';
      if (!role) return new Response('not in this room', { status: 403 });
      // One socket per side: a reconnect replaces the old one
      for (const old of this.ctx.getWebSockets(role)) {
        try { old.close(4000, 'replaced'); } catch { /* closing */ }
      }
      const pair = new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1], [role]);
      pair[1].serializeAttachment({ role });
      const other = role === 'viewer' ? 'host' : 'viewer';
      const here = this.open(other).length > 0;
      pair[1].send(JSON.stringify({ type: 'welcome', role, other: here }));
      if (here) this.send(this.open(other), JSON.stringify({ type: 'joined' }));
      if (!room.met && here) await this.ctx.storage.put('room', { ...room, met: true });
      return new Response(null, { status: 101, webSocket: pair[0] });
    }
    return new Response('not found', { status: 404 });
  }

  async webSocketMessage(ws, raw) {
    const me = ws.deserializeAttachment();
    if (!me || typeof raw !== 'string' || raw.length > 65536) return;
    this.send(this.open(me.role === 'viewer' ? 'host' : 'viewer'), raw);
  }

  async gone(ws) {
    const me = ws.deserializeAttachment();
    if (!me || me.gone) return;
    ws.serializeAttachment({ ...me, gone: true });
    const other = this.open(me.role === 'viewer' ? 'host' : 'viewer');
    if (other.length) {
      this.send(other, JSON.stringify({ type: 'left', role: me.role }));
    } else if (!this.open(me.role).some((w) => w !== ws)) {
      await this.ctx.storage.deleteAll(); // nobody left: the room is over
    }
  }

  async webSocketClose(ws) {
    try { ws.close(1000, 'bye'); } catch { /* already closed */ }
    await this.gone(ws);
  }

  async webSocketError(ws) {
    try { ws.close(1011, 'error'); } catch { /* already closed */ }
    await this.gone(ws);
  }

  /** The two sides never both arrived in time: close the room. */
  async alarm() {
    const room = await this.ctx.storage.get('room');
    if (!room || room.met) return;
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(JSON.stringify({ type: 'left', role: 'timeout' }));
        ws.close(4001, 'timeout');
      } catch { /* closing */ }
    }
    await this.ctx.storage.deleteAll();
  }
}

/** Run every few minutes: close parties whose host went quiet and forget what has run out. */
async function cleanup(env) {
  const now = Date.now();
  const { results } = await env.DB.prepare('SELECT * FROM parties WHERE beat < ?').bind(now - PARTY_STALE_MS).all();
  for (const p of results) await closeParty(env, p, 'expired');
  await env.DB.batch([
    env.DB.prepare('DELETE FROM logins WHERE created < ?').bind(now - LOGIN_TTL_MS),
    env.DB.prepare('DELETE FROM hub_tickets WHERE created < ?').bind(now - TICKET_TTL_MS),
    env.DB.prepare('DELETE FROM message_log WHERE at < ?').bind(now - 60000),
    env.DB.prepare('DELETE FROM pending_messages WHERE at < ?').bind(now - PENDING_KEEP_MS),
    env.DB.prepare('DELETE FROM turn_log WHERE at < ?').bind(now - 60 * 60 * 1000),
    env.DB.prepare('DELETE FROM reports WHERE created < ?').bind(now - 90 * 24 * 60 * 60 * 1000),
    env.DB.prepare('DELETE FROM problem_reports WHERE created < ?').bind(now - 90 * 24 * 60 * 60 * 1000),
  ]);
  await cleanupInvites(env);
}

const GUEST_ROUTES = new Set(['GET /me', 'POST /hub/ticket', 'POST /tunnel/offer', 'POST /tunnel/answer', 'POST /tunnel/relay', 'POST /turn', 'POST /invites/end', 'POST /web/start']);

const legalPage = (html) => new Response(html.replace('/*__LEGAL_CSS__*/', () => LEGAL_CSS), { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=300' } });

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(cleanup(env));
  },

  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const route = `${request.method} ${url.pathname}`;
    try {
      switch (route) {
        case 'GET /': return new Response(HOME_PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=300' } });
        case 'GET /privacy': return legalPage(PRIVACY_PAGE);
        case 'GET /terms': return legalPage(TERMS_PAGE);
        case 'GET /og-home.png': return new Response(OG_HOME, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' } });
        case 'GET /og-web.png': return new Response(OG_WEB, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' } });
        case 'GET /icon.svg': return new Response(APP_LOGO, { headers: { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=86400' } });
        case 'GET /auth/discord/start': return await startLogin(env, url);
        case 'GET /auth/discord/callback': return await providerCallback(env, ctx, url, 'discord');
        case 'GET /auth/google/start': return await startGoogle(env, url);
        case 'GET /auth/google/callback': return await providerCallback(env, ctx, url, 'google');
        case 'GET /auth/methods': return json(signInMethods(env));
        case 'GET /auth/signin': return await signInPage(env, url);
        case 'POST /auth/password/signin': return await passwordSignIn(env, url, request, await readJson(request));
        case 'POST /auth/password/signup': return await passwordSignUp(env, url, request, await readJson(request));
        case 'POST /auth/password/reset': return await passwordReset(env, url, request, await readJson(request));
        case 'GET /auth/dev': return await devLogin(env, ctx, url);
        case 'GET /auth/poll': return await pollLogin(env, url);
        case 'POST /auth/tv/start': return await tvStart(env, await readJson(request));
        case 'GET /tv': return await tvPage(env, url, '');
        case 'POST /invites/redeem': return await redeemInvite(env, await readJson(request));
        case 'GET /hub': return await hubConnect(env, ctx, request, url);
        case 'GET /party/chat': return await partyChatConnect(env, request, url);
        case 'GET /call/ws': return await callConnect(env, request, url);
        case 'GET /play': return playPage(url);
        case 'GET /p': return partyPage(url);
        case 'GET /web': return webPage(url);
        case 'GET /web/ws': return await webConnect(env, request, url);
        case 'GET /.well-known/assetlinks.json': return assetLinks();
        default: break;
      }

      if (request.method === 'GET' && url.pathname.startsWith('/join/')) return await joinPage(env, url.pathname.slice(6));
      if (request.method === 'GET' && url.pathname.startsWith('/tv/')) return await tvPage(env, url, url.pathname.slice(4));

      const me = await authenticate(env, request);
      if (!me) return fail(401, 'Sign in again.');
      if (me.banned) return fail(403, 'This account has been removed from Moonshine.');
      // A guest (joined by an invite link) can only ask for a connection to the PC that invited them
      if (me.guest && !GUEST_ROUTES.has(route)) return fail(403, 'Not available to guests.');
      const body = request.method === 'POST' ? await readJson(request) : {};
      switch (route) {
        case 'POST /auth/signout': return await signOut(env, ctx, me);
        case 'POST /me/devices/signout': return await signOutDevice(env, ctx, me, body);
        case 'GET /me': return json({ username: me.username });
        case 'POST /me/username': return await setUsername(env, ctx, me, body);
        case 'GET /me/account': return await accountInfo(env, me);
        case 'POST /me/account/link': return await startLink(env, me, url, body);
        case 'GET /me/account/link': return await linkState(env, me, url);
        case 'POST /me/account/unlink': return await unlink(env, ctx, me, body);
        case 'POST /me/account/password': return await setPassword(env, request, me, body);
        case 'POST /me/account/recovery': return await newRecovery(env, request, me, body);
        case 'POST /me/account/delete': return await deleteMyAccount(env, ctx, request, me, body);
        case 'POST /presence': return await presence(env, ctx, me, body, request);
        case 'GET /friends': return await listFriends(env, me, request);
        case 'POST /friends/check': return await checkFriends(env, me, body);
        case 'GET /friends/profile': return await friendProfile(env, me, url);
        case 'POST /report-problem': return await reportProblem(env, ctx, me, body);
        case 'POST /pcnames': return await setPcName(env, me, body);
        case 'GET /me/settings': return await accountSettings(env, me, {}, false);
        case 'POST /me/settings': return await accountSettings(env, me, body, true);
        case 'POST /pcvolume': return await setPcVolume(env, me, body);
        case 'GET /friends/avatar': return await avatarPicture(env, me, url);
        case 'POST /friends/request': return await requestFriend(env, ctx, me, body);
        case 'POST /friends/respond': return await respondFriend(env, ctx, me, body);
        case 'POST /friends/remove': return await removeFriend(env, ctx, me, body);
        case 'POST /friends/nickname': return await setNickname(env, ctx, me, body);
        case 'POST /messages/send': return await sendMessage(env, me, body);
        case 'POST /friends/play-invite': return await playInvite(env, me, body);
        case 'POST /friends/play-answer': return await playAnswer(env, me, body);
        case 'POST /friends/file-offer': return await fileOffer(env, me, body);
        case 'POST /me/play-on': return await playOn(env, me, body);
        case 'POST /friends/file-answer': return await fileAnswer(env, me, body);
        case 'POST /hub/ticket': return await hubTicket(env, me);
        case 'POST /tunnel/offer': return await tunnelOffer(env, me, body);
        case 'POST /tunnel/answer': return await tunnelAnswer(env, me, body);
        case 'POST /tunnel/relay': return await tunnelRelay(env, me, body);
        case 'POST /turn': return await turnCredentials(env, me);
        case 'POST /party': return await openParty(env, me, body);
        case 'POST /party/update': return await updateParty(env, me, body);
        case 'POST /party/beat': return await beatParty(env, me);
        case 'POST /party/close': return await closeMyParty(env, me);
        case 'GET /parties': return await listParties(env, me, ctx);
        case 'GET /party': return await myParty(env, me);
        case 'POST /party/join': return await joinParty(env, me, body);
        case 'POST /party/leave': return await leaveParty(env, me);
        case 'POST /party/answer': return await answerParty(env, me, body);
        case 'POST /party/kick': return await kickFromParty(env, me, body);
        case 'POST /party/mute': return await muteInParty(env, me, body);
        case 'POST /party/report': return await reportParty(env, me, body);
        case 'POST /me/block': return await blockUser(env, me, body);
        case 'POST /web/start': return await webStart(env, me, body);
        case 'POST /call/start': return await startCall(env, me, body);
        case 'POST /call/invite': return await inviteToCall(env, me, body);
        case 'POST /call/decline': return await declineCall(env, me, body);
        case 'POST /invites': return await createInvite(env, me, request);
        case 'GET /invites': return await listInvites(env, me);
        case 'POST /invites/revoke': return await endInvite(env, me, body);
        case 'POST /invites/end': return await endInvite(env, me, body);
        default: return fail(404, 'not found');
      }
    } catch (err) {
      console.error(route, err && err.stack);
      return fail(500, 'Something went wrong on Moonshine’s service.');
    }
  },
};
