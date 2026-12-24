// Pieces of the screens that the PC app and the browser page (cloud/src/web.html, which reads this file in as text)
// both show: icons, chat bubbles and a friend's profile. They use the el() and gameLabel() of the page they are in.

const ICONS = {
  call: ['M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z'],
  play: ['M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zM9.5 16.5v-9l7 4.5-7 4.5z'],
  apps: ['M4 4h6.5v6.5H4z', 'M13.5 4H20v6.5h-6.5z', 'M4 13.5h6.5V20H4z', 'M13.5 13.5H20V20h-6.5z'],
  message: ['M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z', 'M8 9h8', 'M8 13h5'],
  trash: ['M3 6h18', 'M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2', 'M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6', 'M10 11v6', 'M14 11v6'],
  send: ['M22 2L11 13', 'M22 2l-7 20-4-9-9-4z'],
  tv: ['M3 5h18v12H3z', 'M8 21h8'],
  virtual: ['M3 4h18v13H3z', 'M8 21h8', 'M12 7.5v6', 'M9 10.5h6'], // a screen with a plus: one added just for the stream
  gear: ['M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z', 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z'],
};
const FILLED_ICONS = new Set(['play', 'apps']); // solid glyphs, like the phone's
/** A small icon (names in ICONS), drawn in the text colour. */
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', FILLED_ICONS.has(name) ? 'icon-svg filled' : 'icon-svg');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of ICONS[name]) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}
/** A button that is only an icon: its words are the tooltip and the screen-reader label. */
function iconButton(name, label, onClick) {
  const b = el('button', { type: 'button', className: 'secondary icon-button', title: label });
  b.setAttribute('aria-label', label);
  b.append(icon(name));
  if (onClick) b.addEventListener('click', onClick);
  return b;
}

/**
 * The virtual display switch beside a PC's play button: lit while it's on, and remembered for that PC.
 * `save(on)` stores it; `say` shows a toast.
 */
function virtualDisplayButton(name, on, save, say) {
  const b = iconButton('virtual', '', async () => {
    b.disabled = true;
    try {
      await save(!on);
      on = !on;
      show();
      say(on ? `Virtual display on for ${name}. Press play and it makes an extra screen at your resolution, just for the stream.` : `Virtual display off. ${name} streams its real screen.`);
    } catch (err) {
      say(err.message);
    } finally {
      b.disabled = false;
    }
  });
  const show = () => {
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
    b.title = `Virtual display: ${on ? 'on' : 'off'}. When on, ${name} makes an extra screen at your resolution, just for the stream, even if its own monitor is smaller or off.`;
    b.setAttribute('aria-label', `Virtual display for ${name}`);
  };
  show();
  return b;
}

// ---- Your own devices ------------------------------------------------------------------------

/** What one of your devices, or a friend's phone or TV, is doing. "Standby": reachable, with Moonshine not on screen. */
const deviceState = (d) => (d.offline ? 'Offline' : d.dnd ? 'Do not disturb' : d.idle ? 'Standby' : 'Online');
const deviceDot = (d) => `dot ${d.offline ? '' : d.dnd || d.idle ? 'busy' : 'online'}`;
/** The class of a device's row on a person's card: `off` greys it out. */
const deviceRowClass = (offline) => `friend-pc${offline ? ' off' : ''}`;
/** A person's whole card is greyed out only when they are offline and so is every device on it. */
const cardAway = (online, rows) => !online && rows.every((r) => r.classList.contains('off'));
const DEVICE_KINDS = { pc: 'PC', phone: 'Phone', tv: 'TV', web: 'Browser' };

/**
 * The devices signed in to your account, each with Sign out. `devices`: { kind, name, offline, idle, dnd, device } (a
 * browser has no `device`: they are one entry, signed out together). `signOut` tells the service.
 */
function accountDevices(devices, signOut) {
  if (!devices.length) return [el('div', { className: 'empty', textContent: 'You’re not signed in on any other device.' })];
  return devices.map((d) => {
    const out = el('button', { type: 'button', className: 'danger', textContent: 'Sign out' });
    out.addEventListener('click', async () => {
      const text = d.kind === 'web' ? 'Sign out of every browser you use Moonshine in?'
        : `Sign out “${d.name}”? It leaves your account and your PCs stop letting it in. To use it again, sign in on it.`;
      if (!(await askConfirm(text, 'Sign out'))) return;
      busy(out, 'Signing out…', async () => {
        await signOut(d.kind === 'web' ? { web: true } : { device: d.device });
        toast(d.kind === 'web' ? 'Signed out of your browsers.' : `${d.name} is signed out.`);
      });
    });
    return el('div', { className: 'item' }, el('span', { className: deviceDot(d) }),
      el('div', { className: 'grow' }, el('div', { className: 'account-device-name', textContent: d.name }),
        el('div', { className: 'meta hint', textContent: d.name === DEVICE_KINDS[d.kind] ? deviceState(d) : `${DEVICE_KINDS[d.kind]} · ${deviceState(d)}` })), out);
  });
}

// ---- Quick messages ------------------------------------------------------------------------

const QUICK_MESSAGES = ['Want to play?', 'Join me!', 'On my way', 'Give me 5 minutes', 'Can’t right now', 'GG!'];

function chatTime(at) {
  const d = new Date(at);
  const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function chatBubble(m) {
  return el('div', { className: `chat-msg${m.mine ? ' mine' : ''}` }, m.text, el('time', { textContent: chatTime(m.at) }));
}

// ---- A friend's profile ----------------------------------------------------------------------

/** What a friend plays most and played lately, from the service's answer. */
function profileSections({ favourites, recent }) {
  // Window titles sometimes carry frame-rate numbers: drop them and add up the same game
  const clean = (g) => gameLabel(g).replace(/\s+\d+(\.\d+)?\s*fps\b.*$/i, '').trim();
  const merge = (rows, pick) => { const m = new Map(); for (const r of rows) { const k = clean(r.game); m.set(k, pick(m.get(k), r)); } return [...m];};
  const most = merge(favourites, (o, r) => ({ plays: (o ? o.plays : 0) + r.plays, last: Math.max(o ? o.last : 0, r.last || 0) })).sort((x, y) => y[1].plays - x[1].plays);
  const lately = merge(recent, (o, r) => ({ last: Math.max(o ? o.last : 0, r.last) })).sort((x, y) => y[1].last - x[1].last);
  const ago = (t) => { const d = Math.floor((Date.now() - t) / 86400000); return d < 1 ? 'Today' : d === 1 ? 'Yesterday' : `${d} days ago`; };
  const topPlays = most.length ? most[0][1].plays : 1;
  const section = (heading, rows, meta, ranked) => el('div', { className: 'profile-section' }, el('h3', { textContent: heading }),
    rows.length ? el('ul', { className: 'profile-games' }, ...rows.map(([game, r], i) => {
      const li = el('li', {},
        ...(ranked ? [el('span', { className: 'rank', textContent: String(i + 1) })] : [el('span', { className: 'dot' })]),
        el('span', { className: 'pg-name', textContent: game }), el('span', { className: 'meta', textContent: meta(r) }));
      if (ranked) li.style.setProperty('--share', `${Math.max(6, Math.round((r.plays / topPlays) * 100))}%`); // how much of the top game's plays this one has
      return li;
    }))
      : el('p', { className: 'profile-note', textContent: 'Nothing yet.' }));
  const total = most.reduce((n, [, r]) => n + r.plays, 0);
  const stat = (value, label) => el('div', { className: 'profile-stat' }, el('b', { textContent: String(value) }), el('span', { textContent: label }));
  return [
    el('div', { className: 'profile-stats' }, stat(total, 'Times played'), stat(most.length ? most[0][0] : '–', 'Favourite game')),
    section('Plays most', most.slice(0, 5), (r) => `${r.plays} ${r.plays === 1 ? 'time' : 'times'}`, true),
    section('Played lately', lately.slice(0, 5), (r) => ago(r.last), false),
    el('p', { className: 'profile-note', textContent: 'Shown only for games they share with friends.' }),
  ];
}
