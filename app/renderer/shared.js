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

// ---- Settings > Account: the ways into your account, and deleting it --------------------------------------

/**
 * A small window that asks for one or a few things. fields: [{ key, label, type, autocomplete, max }]. `submit(values)`
 * may throw: its words are shown in the window, which stays open. Resolves what submit returned, or null if closed.
 */
function askFields({ title, text, fields, okLabel, danger = false, ready = () => true, submit }) {
  return new Promise((resolve) => {
    const inputs = {};
    const error = el('p', { className: 'hint ask-error' });
    error.setAttribute('role', 'alert');
    const ok = el('button', { type: 'submit', className: danger ? 'danger' : '', textContent: okLabel });
    const cancel = el('button', { type: 'button', className: 'secondary', textContent: 'Cancel' });
    const values = () => Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value]));
    const check = () => { ok.disabled = !ready(values()); };
    const form = el('form', { className: 'dialog ask-dialog' }, el('h2', { textContent: title }), el('p', { className: 'hint', textContent: text }),
      ...fields.map((f) => {
        const input = el('input', { type: f.type || 'text', maxLength: f.max || 128, autocomplete: f.autocomplete || 'off', spellcheck: false });
        input.setAttribute('autocapitalize', 'none');
        input.addEventListener('input', check);
        inputs[f.key] = input;
        return el('label', { className: 'ask-field' }, el('span', { textContent: f.label }), input);
      }), error, el('div', { className: 'actions end' }, cancel, ok));
    const box = el('div', { className: 'overlay' }, form);
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(null); } };
    const finish = (result) => { document.removeEventListener('keydown', onKey, true); box.remove(); resolve(result); };
    cancel.addEventListener('click', () => finish(null));
    document.addEventListener('keydown', onKey, true);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (ok.disabled) return;
      ok.disabled = cancel.disabled = true;
      error.textContent = '';
      try {
        const result = await submit(values());
        finish(result === undefined ? true : result);
      } catch (err) {
        error.textContent = String((err && err.message) || err).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '');
        cancel.disabled = false;
        check();
      }
    });
    check();
    document.body.append(box);
    Object.values(inputs)[0].focus();
  });
}

/** The code that resets a forgotten password, shown once: it stays until the person says they kept it. */
function showRecovery(code) {
  return new Promise((resolve) => {
    const copy = el('button', { type: 'button', className: 'secondary', textContent: 'Copy the code' });
    copy.addEventListener('click', () => navigator.clipboard.writeText(code).then(() => { copy.textContent = 'Copied'; }, () => { copy.textContent = 'Select the code and copy it'; }));
    const kept = el('input', { type: 'checkbox' });
    const done = el('button', { type: 'button', textContent: 'Done', disabled: true });
    kept.addEventListener('change', () => { done.disabled = !kept.checked; });
    const box = el('div', { className: 'overlay' }, el('div', { className: 'dialog ask-dialog' }, el('h2', { textContent: 'Save your recovery code' }),
      el('p', { className: 'hint', textContent: 'If you ever forget your password, this code lets you set a new one. It’s only shown once, so write it down or save it somewhere safe. An older code stops working.' }),
      el('div', { className: 'recovery-code', textContent: code }), copy,
      el('label', { className: 'check' }, kept, ' I’ve saved my recovery code'), el('div', { className: 'actions end' }, done)));
    done.addEventListener('click', () => { box.remove(); resolve(); });
    document.body.append(box);
  });
}

const PASSWORD_MIN = 8;
/**
 * Fills `box` with the ways to sign in to your account, and Delete account. acc: { info, link(provider), linkState(session),
 * unlink(provider), password({ password, current }), recovery(password), remove({ username, password }) }.
 * `link` opens the browser and resolves the session to ask linkState about. Returns load().
 */
function accountWays(box, acc) {
  const NAMES = { discord: 'Discord', google: 'Google' };
  let info = null;
  let waiting = null; // { provider, session }: a link being finished in the browser

  const row = (title, detail, ...buttons) => el('div', { className: 'diagnostics-row' },
    el('div', {}, el('div', { className: 'diagnostics-title', textContent: title }), el('div', { className: 'hint', textContent: detail })),
    el('div', { className: 'ways-buttons' }, ...buttons));
  const button = (text, run, className = 'secondary') => {
    const b = el('button', { type: 'button', className, textContent: text });
    b.addEventListener('click', () => busy(b, text, run));
    return b;
  };

  async function startLink(provider) {
    const mine = { provider, session: await acc.link(provider) };
    waiting = mine;
    draw();
    const until = Date.now() + 10 * 60 * 1000;
    while (waiting === mine && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 2000));
      const state = await acc.linkState(mine.session).catch(() => ({ pending: true })); // no internet for a moment: keep waiting
      if (waiting !== mine) return;
      if (state.pending) continue;
      waiting = null;
      toast(state.linked ? `${NAMES[provider]} is linked. You can sign in with it now.` : state.error || 'Nothing was linked.');
      return load();
    }
    if (waiting === mine) { waiting = null; draw(); }
  }

  async function unlink(provider) {
    const text = provider === 'password' ? 'Remove your password? You won’t be able to sign in with your username and password any more, and your recovery code stops working.'
      : `Unlink ${NAMES[provider]}? You won’t be able to sign in with it any more.${provider === 'discord' ? ' Your Discord picture goes away too.' : ''}`;
    if (!(await askConfirm(text, provider === 'password' ? 'Remove' : 'Unlink'))) return;
    info = await acc.unlink(provider);
    toast(provider === 'password' ? 'Your password is gone.' : `${NAMES[provider]} is unlinked.`);
    draw();
  }

  async function password() {
    const code = await askFields({
      title: info.password ? 'Change your password' : 'Add a password',
      text: info.password ? 'Forgot the current one? Remove the password (if you have another way to sign in), then add a new one.' : `Lets you sign in as ${info.username} without Discord or Google.`,
      okLabel: 'Save',
      fields: [...(info.password ? [{ key: 'current', label: 'Current password', type: 'password', autocomplete: 'current-password' }] : []),
        { key: 'password', label: `New password (at least ${PASSWORD_MIN} characters)`, type: 'password', autocomplete: 'new-password' },
        { key: 'again', label: 'New password again', type: 'password', autocomplete: 'new-password' }],
      submit: async (v) => {
        if (v.password !== v.again) throw new Error('The two new passwords aren’t the same.');
        return (await acc.password({ password: v.password, current: v.current })).recovery;
      },
    });
    if (!code) return;
    await showRecovery(code);
    await load();
  }

  async function recovery() {
    const code = await askFields({
      title: 'New recovery code', text: 'For when you lost the old one, which stops working. Type your password to get a new code.', okLabel: 'Get a new code',
      fields: [{ key: 'password', label: 'Your password', type: 'password', autocomplete: 'current-password' }],
      submit: async (v) => (await acc.recovery(v.password)).recovery,
    });
    if (code) await showRecovery(code);
  }

  async function remove() {
    if (!(await askConfirm('Delete your Moonshine account? Your username, friends, nicknames, messages, settings and sign-ins are erased, and every device is signed out. This can’t be undone.', 'Continue'))) return;
    const word = info.username || 'DELETE';
    await askFields({
      title: 'Delete your account for good?', danger: true, okLabel: 'Delete my account',
      text: `Type ${word} to confirm. Discord and Google are unlinked, and your username becomes free for anyone to take.`,
      fields: [{ key: 'username', label: info.username ? 'Your username' : 'Type DELETE', max: 20 },
        ...(info.password ? [{ key: 'password', label: 'Your password', type: 'password', autocomplete: 'current-password' }] : [])],
      ready: (v) => v.username.trim().toLowerCase() === word.toLowerCase() && (!info.password || Boolean(v.password)),
      submit: (v) => acc.remove(v),
    });
  }

  function draw() {
    if (!info) return;
    const ways = ['discord', 'google', 'password'].filter((k) => info[k]).length;
    const off = (provider, text) => {
      const b = button(text, () => unlink(provider));
      if (ways < 2) { b.disabled = true; b.title = 'It’s your only way to sign in. Add another one first.'; }
      return b;
    };
    const rows = ['discord', 'google'].filter((p) => info[p] || info.available[p]).map((p) => {
      if (waiting && waiting.provider === p) return row(NAMES[p], 'Finish in your browser, then come back here.', button('Cancel', async () => { waiting = null; draw(); }));
      return info[p] ? row(NAMES[p], info[p].label ? `Linked: ${info[p].label}` : 'Linked', off(p, 'Unlink'))
        : row(NAMES[p], 'Not linked', button('Link', () => startLink(p)));
    });
    rows.push(info.password ? row('Password', `Sign in as ${info.username} with your password`, button('New recovery code', recovery), button('Change', password), off('password', 'Remove'))
      : info.username ? row('Password', 'Not set', button('Add a password', password))
        : row('Password', 'Pick a username on the Friends tab first, then you can add a password.'));
    box.replaceChildren(
      el('h2', { className: 'settings-heading', textContent: 'Ways to sign in' }),
      el('p', { className: 'hint', textContent: ways < 2 ? 'You have only one. Add another, so you can still get in if you ever lose it.' : 'Any of these opens this same account.' }),
      el('div', { className: 'panel toggles' }, ...rows),
      el('h2', { className: 'settings-heading', textContent: 'Delete account' }),
      el('div', { className: 'panel toggles' }, row('Delete your Moonshine account', 'Erases your username, friends and everything else Moonshine’s service keeps about you.', button('Delete account', remove, 'danger'))));
  }

  async function load() {
    try {
      info = await acc.info();
      draw();
    } catch (err) {
      info = null;
      box.replaceChildren(el('p', { className: 'hint', textContent: `Couldn’t load your account. ${String((err && err.message) || '').replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '')}` }),
        button('Try again', load));
    }
  }
  return load;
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
