const { host, connect } = window.moonshine;
const $ = (sel) => document.querySelector(sel);

/** Moonshine’s own “are you sure?” box (the Windows one looks out of place). Resolves true on the red button. */
function askConfirm(text, okLabel = 'OK') {
  return new Promise((resolve) => {
    const box = $('#confirm-dialog');
    $('#confirm-text').textContent = text;
    $('#confirm-ok').textContent = okLabel;
    const finish = (answer) => {
      box.classList.add('hidden');
      document.removeEventListener('keydown', onKey, true);
      resolve(answer);
    };
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      finish(false);
    };
    $('#confirm-ok').onclick = () => finish(true);
    $('#confirm-cancel').onclick = () => finish(false);
    document.addEventListener('keydown', onKey, true);
    box.classList.remove('hidden');
    $('#confirm-cancel').focus(); // Enter alone never removes anything
  });
}

// The native confirm box leaves the page without the keyboard on Windows (text boxes ignore typing until the
// window loses and regains focus), so the window is handed the keyboard again as soon as it closes.
const nativeConfirm = window.confirm.bind(window);
window.confirm = (message) => {
  const answer = nativeConfirm(message);
  setTimeout(() => window.moonshine.refocus(), 0);
  return answer;
};

const ICONS = {
  call: ['M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z'],
  play: ['M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zM9.5 16.5v-9l7 4.5-7 4.5z'],
  apps: ['M4 4h6.5v6.5H4z', 'M13.5 4H20v6.5h-6.5z', 'M4 13.5h6.5V20H4z', 'M13.5 13.5H20V20h-6.5z'],
  message: ['M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z', 'M8 9h8', 'M8 13h5'],
  trash: ['M3 6h18', 'M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2', 'M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6', 'M10 11v6', 'M14 11v6'],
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

let lastOnce = { text: '', at: 0 };
/** A toast that doesn't repeat while something keeps triggering it (like a drag moving over a card). */
function toastOnce(text) {
  if (lastOnce.text === text && Date.now() - lastOnce.at < 6000) return;
  lastOnce = { text, at: Date.now() };
  toast(text);
}

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

let toastTimer;
function toast(message) {
  const t = $('#toast');
  t.textContent = message;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 4000);
}

/** An error's message without Electron's "Error invoking remote method" wrapper. */
function errorText(err) {
  return err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

async function busy(button, label, fn) {
  const original = button.textContent;
  const iconOnly = button.classList.contains('icon-button'); // keeps its icon: only the tooltip says what it is doing
  button.disabled = true;
  if (!iconOnly) button.textContent = label;
  try {
    return await fn();
  } catch (err) {
    toast(errorText(err));
  } finally {
    button.disabled = false;
    if (!iconOnly) button.textContent = original;
  }
}

// Only a tick-box itself toggles it; clicking the text beside it does nothing.
document.addEventListener('click', (e) => {
  const label = e.target.closest('label.check');
  if (label && e.target.tagName !== 'INPUT') e.preventDefault();
});

// ---- Tabs -------------------------------------------------------------------

const tabLoaders = {
  friends: () => { showHostList(); loadFriends(true); loadHost(true); },
  arcade: () => loadArcade(),
  beta: () => loadBeta(),
  settings: () => showSettingsPane(settingsPane),
};

/** Fill each slider's track up to its handle. */
function paintRange(input) {
  const span = Number(input.max) - Number(input.min);
  input.style.setProperty('--fill', `${span > 0 ? ((Number(input.value) - Number(input.min)) / span) * 100 : 0}%`);
}
function paintRanges() { document.querySelectorAll('input[type="range"]').forEach(paintRange); }
document.addEventListener('input', (e) => { if (e.target.type === 'range') paintRange(e.target); });

function selectTab(name) {
  setTimeout(paintRanges, 0); setTimeout(paintRanges, 600); // sliders set from saved values (no input event) get their fill
  document.querySelectorAll('.tab, .page').forEach((n) => n.classList.remove('active'));
  document.querySelector(`.tab[data-tab="${name}"]`).classList.add('active');
  $(`#tab-${name}`).classList.add('active');
  tabLoaders[name]();
}

document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => selectTab(tab.dataset.tab));
});

// ---- Arcade: parties to join or host --------------------------------------------------------------------

const arcade = window.moonshine.arcade;
let arcadeState = { signedIn: true, party: null, chat: [] };

function loadArcade() {
  refreshArcade();
}

/** The first letter on a colour; `version` (their picture's version, from the service) swaps in their profile picture once it loads. */
function letterAvatar(name, version = '') {
  const hue = [...String(name || '?')].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 0);
  const a = el('div', { className: 'arcade-letter', textContent: String(name || '?').charAt(0).toUpperCase(), style: `background:hsl(${hue} 55% 42%)` });
  if (version && name) {
    window.moonshine.friends.avatar(name, version).then((url) => {
      if (!url) return;
      a.textContent = '';
      a.style.background = `center / cover no-repeat url(${url})`;
    }).catch(() => { /* the letter stays */ });
  }
  return a;
}

async function refreshArcade() {
  try {
    arcadeState = await arcade.state();
  } catch (err) {
    toast(errorText(err));
    return;
  }
  $('#arcade-signin').classList.toggle('hidden', arcadeState.signedIn);
  $('#arcade-new').classList.toggle('hidden', !arcadeState.signedIn || Boolean(arcadeState.party));
  const party = arcadeState.party;
  $('#arcade-party').classList.toggle('hidden', !party);
  $('#arcade-browse').classList.toggle('hidden', !arcadeState.signedIn || Boolean(party));
  if (!arcadeState.signedIn) return;
  if (party) {
    $('#arcade-create').classList.add('hidden');
    renderParty(party);
  } else {
    renderBrowse();
  }
}

async function renderBrowse() {
  const box = $('#arcade-list');
  let data;
  try {
    data = await arcade.list();
  } catch (err) {
    box.replaceChildren(el('p', { className: 'hint', textContent: errorText(err) }));
    return;
  }
  const rows = [...(data.friends || []), ...(data.parties || [])];
  if (!rows.length) {
    box.replaceChildren(el('p', { className: 'hint', textContent: 'No parties are open right now. Open one, or ask a friend for a code.' }));
    return;
  }
  box.replaceChildren(...rows.map((p) => {
    const join = el('button', { textContent: p.mine === 'pending' ? 'Waiting…' : 'Join', disabled: p.mine === 'pending' });
    join.addEventListener('click', () => busy(join, 'Joining…', async () => { arcadeState = await arcade.join({ id: p.id }); refreshArcade(); }));
    return el('div', { className: 'arcade-row' }, letterAvatar(p.host, p.hostAvatar),
      el('div', { className: 'grow' },
        el('div', { className: 'name', textContent: p.title }),
        el('div', { className: 'sub', textContent: `${p.game || 'A game'} · hosted by ${p.host || 'someone'} · ${p.players + 1}/${p.maxPlayers + 1} players${p.askFirst ? ' · asks first' : ''}${p.private ? ' · friends only' : ''}` })),
      join);
  }));
}

function renderParty(party) {
  const box = $('#arcade-party');
  const host = party.role === 'host';
  const pending = party.members.filter((m) => m.status === 'pending');
  const inParty = party.members.filter((m) => m.status === 'in');
  const head = el('div', { className: 'row' },
    el('div', {},
      el('div', { className: 'arcade-title', textContent: party.title }),
      el('div', { className: 'sub', textContent: `${party.game || 'A game'} · ${inParty.length + 1}/${party.maxPlayers + 1} players · ${party.visibility === 'private' ? 'private' : 'public'}${party.askFirst ? ' · everyone asks first' : ''}` }),
      host ? el('div', { className: 'sub' }, 'Code: ', el('span', { className: 'arcade-code-big', textContent: party.code })) : ''),
    el('div', { className: 'actions' }));
  const actions = head.querySelector('.actions');
  if (!host && party.status === 'in') {
    const play = el('button', { textContent: 'Join' });
    play.addEventListener('click', () => busy(play, 'Connecting…', () => arcade.play()));
    actions.append(play);
  }
  if (host) {
    const copy = el('button', { className: 'secondary', textContent: 'Copy code' });
    copy.addEventListener('click', () => { navigator.clipboard.writeText(party.code).then(() => toast('Code copied.')); });
    const link = el('button', { className: 'secondary', textContent: 'Copy link' });
    link.addEventListener('click', () => { navigator.clipboard.writeText(`https://moonshine.illuminaex.workers.dev/p?c=${party.code}`).then(() => toast('Link copied. Anyone who opens it lands on your party’s code.')); });
    actions.append(copy, link);
  }
  const voice = party.status === 'in' || host ? window.callUi.partyButton(party) : null;
  if (voice) actions.append(voice);
  const leave = el('button', { className: 'secondary', textContent: host ? 'Close party' : 'Leave' });
  leave.addEventListener('click', () => busy(leave, '…', async () => { await (host ? arcade.close() : arcade.leave()); refreshArcade(); }));
  if (host && arcadeState.hosting && arcadeState.hosting.hwnd) {
    const change = el('button', { className: 'secondary', textContent: 'Change window' });
    change.addEventListener('click', async () => {
      const hwnd = await pickWindow({ title: 'Share a different window', hint: 'Everyone in the party switches to it. Nobody sees your whole PC.' });
      if (hwnd) busy(change, '…', async () => { arcadeState = await arcade.changeWindow(hwnd); refreshArcade(); });
    });
    actions.append(change);
  }
  actions.append(leave);

  const people = [];
  if (host) people.push(memberRow({ username: `${arcadeState.username || 'You'} (you)`, picture: arcadeState.username, avatar: party.host.avatar, status: 'in' }, party, 'self'));
  else people.push(memberRow({ username: party.host.user || 'Host', user: party.host.userId, avatar: party.host.avatar, status: 'in' }, party, 'host'));
  for (const m of pending) people.push(memberRow(m, party));
  for (const m of inParty) people.push(memberRow(m, party));

  const children = [head];
  if (!host && party.status === 'pending') children.push(el('p', { className: 'hint', textContent: 'Waiting for the host to let you in…' }));
  children.push(...people);
  if (party.status === 'in') children.push(chatBox());
  box.replaceChildren(...children);
  paintChat();
}

/** One person in the party. `kind`: 'self' (the host's own row), 'host' (the host, seen by a guest) or nothing. */
function memberRow(m, party, kind = '') {
  const host = party.role === 'host';
  const row = el('div', { className: 'arcade-row' }, letterAvatar(m.picture || m.username, m.avatar),
    el('div', { className: 'grow' }, el('div', { className: 'name', textContent: m.username }),
      el('div', { className: 'sub', textContent: m.status === 'pending' ? 'Wants to join' : kind === 'host' || kind === 'self' ? 'Host' : '' })));
  const btn = (label, fn, secondary = true) => {
    const b = el('button', { className: secondary ? 'secondary' : '', textContent: label });
    b.addEventListener('click', () => busy(b, '…', async () => { await fn(); refreshArcade(); }));
    return b;
  };
  if (kind === 'self') return row;
  if (host && m.status === 'pending') {
    row.append(btn('Let in', () => arcade.answer(m.user, true), false), btn('No', () => arcade.answer(m.user, false)));
  } else if (host) {
    row.append(btn(m.muted ? 'Unmute' : 'Mute', () => arcade.mute(m.user, !m.muted)),
      btn('Kick', () => arcade.kick(m.user, false)),
      btn('Block', async () => { if (await askConfirm(`Block ${m.username}? They are removed and can’t join your parties again.`, 'Block')) return arcade.kick(m.user, true); }),
      btn('Report', () => reportPerson(m)));
  } else {
    row.append(btn('Report', () => reportPerson(m)));
  }
  return row;
}

async function reportPerson(m) {
  if (!(await askConfirm(`Report ${m.username} to Moonshine? The party’s recent chat is sent with the report.`, 'Report'))) return;
  await arcade.report(m.user, '');
  toast('Reported. Thank you.');
}

function chatBox() {
  const log = el('div', { className: 'arcade-log', id: 'arcade-log' });
  const input = el('input', { id: 'arcade-say', maxLength: 300, placeholder: 'Say something…' });
  const send = el('button', { textContent: 'Send' });
  const go = async () => {
    const text = input.value;
    if (text.trim() && await arcade.say(text)) input.value = '';
  };
  send.addEventListener('click', go);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  return el('div', { className: 'arcade-chat' }, log, el('div', { className: 'arcade-say' }, input, send));
}

function chatLine(m) {
  if (!m.name) return el('div', { className: 'notice', textContent: m.text });
  return el('div', {}, el('b', { textContent: m.name }), m.host ? el('span', { className: 'host-tag', textContent: 'host' }) : '', `: ${m.text}`);
}

function paintChat() {
  const log = $('#arcade-log');
  if (!log) return;
  log.replaceChildren(...(arcadeState.chat || []).map(chatLine));
  log.scrollTop = log.scrollHeight;
}

arcade.onChat((m) => {
  if (m.type === 'history') arcadeState.chat = m.messages || [];
  else if (m.type === 'slow') { toast('Slow down a little.'); return; } else if (m.type === 'muted') { toast(m.muted ? 'The host muted you in the chat.' : 'You can chat again.'); return; } else arcadeState.chat = [...(arcadeState.chat || []), m].slice(-100);
  paintChat();
});
arcade.onCode((code) => { $('#arcade-code').value = code; });
arcade.onChanged(() => { if ($('#tab-arcade').classList.contains('active')) refreshArcade(); });

/**
 * Choose a window to share, from small live pictures of every window (like Discord's picker).
 * Resolves to a window handle, 0 for the whole PC (only when `whole` names that button), or null if cancelled.
 */
let pickedWindowTitle = ''; // the name of the window pickWindow last returned
function pickWindow({ title, hint = '', whole = '' }) {
  return new Promise((resolve) => {
    const dialog = $('#window-dialog');
    const grid = $('#window-grid');
    const wholeButton = $('#window-whole');
    $('#window-title').textContent = title;
    $('#window-hint').textContent = hint;
    wholeButton.textContent = whole;
    wholeButton.classList.toggle('hidden', !whole);
    grid.replaceChildren();
    const cards = new Map();
    let timer = 0;
    let closed = false;
    const done = (value) => { closed = true; clearTimeout(timer); dialog.classList.add('hidden'); resolve(value); };
    const paint = async () => {
      let list;
      try { list = await window.moonshine.windows.previews(); } catch (err) {
        if (!cards.size) { toast(errorText(err)); done(null); return; }
        list = null;
      }
      if (closed) return;
      if (list) {
        const seen = new Set(list.map((w) => w.hwnd));
        for (const w of list) {
          let card = cards.get(w.hwnd);
          if (!card) {
            card = el('button', { type: 'button', className: 'window-card' }, el('img', { className: 'window-thumb', alt: '' }),
              el('span', { className: 'window-name' }, el('img', { className: 'window-icon', alt: '' }), el('span', { className: 'window-label' })));
            card.addEventListener('click', () => { pickedWindowTitle = card.querySelector('.window-label').textContent; done(w.hwnd); });
            cards.set(w.hwnd, card);
            grid.append(card);
          }
          const thumb = card.querySelector('.window-thumb');
          if (w.thumb) thumb.src = w.thumb;
          thumb.classList.toggle('empty', !w.thumb);
          const icon = card.querySelector('.window-icon');
          if (w.icon) icon.src = w.icon;
          icon.classList.toggle('hidden', !w.icon);
          card.querySelector('.window-label').textContent = w.title;
          card.title = `${w.title} (${w.process})`;
        }
        for (const [hwnd, card] of cards) if (!seen.has(hwnd)) { card.remove(); cards.delete(hwnd); }
        $('#window-empty').classList.toggle('hidden', cards.size > 0);
      }
      timer = setTimeout(paint, 1500);
    };
    wholeButton.onclick = () => done(0);
    $('#window-cancel').onclick = () => done(null);
    dialog.classList.remove('hidden');
    paint();
  });
}

/** Ask what an invited friend gets to see. Resolves to a window handle, 0 for the whole PC, null if cancelled. */
const pickInviteWindow = (name) => pickWindow({
  title: `Invite ${name}`,
  hint: 'Pick one window to share: they see only it and get a controller. Or share your whole PC.',
  whole: 'Share my whole PC',
});

// Opening a party
async function showArcadeCreate() {
  const apps = ((await window.moonshine.apollo.getApps().catch(() => ({ apps: [] }))) || {}).apps || [];
  arcadeWindow = null;
  // Whole PC first and chosen, like a normal stream; the Desktop entry is what streams it
  const desktop = apps.find((a) => a.name === 'Desktop');
  const others = apps.filter((a) => a !== desktop);
  const groups = [...(desktop ? [el('option', { value: desktop.uuid, textContent: 'My whole PC' })] : []),
    ...(others.length ? [el('optgroup', { label: 'Games and apps' }, ...others.map((a) => el('option', { value: a.uuid, textContent: a.name })))] : [])];
  groups.push(el('option', { value: 'window', textContent: 'Just one window… (everyone who joins sees only it)' }));
  $('#arcade-app').replaceChildren(...groups);
  $('#arcade-app').selectedIndex = 0;
  const players = $('#arcade-players');
  players.replaceChildren(...[2, 3, 4, 5, 6, 7, 8].map((n) => el('option', { value: String(n), textContent: String(n) })));
  players.value = '4';
  $('#arcade-players-warning').classList.add('hidden');
  $('#arcade-create').classList.remove('hidden');
}
// Choosing "Just one window" opens the picker right away; the choice is kept in arcadeWindow
let arcadeWindow = null;
$('#arcade-app').addEventListener('change', async () => {
  const select = $('#arcade-app');
  if (select.value !== 'window') return;
  const hwnd = await pickWindow({ title: 'Share one window', hint: 'Everyone who joins sees only this window and gets a controller.' });
  const option = select.querySelector('option[value="window"]');
  if (hwnd) {
    arcadeWindow = hwnd;
    option.textContent = `One window: ${pickedWindowTitle.slice(0, 50)}`;
  } else {
    select.selectedIndex = 0;
  }
});
$('#arcade-new').addEventListener('click', () => showArcadeCreate().catch((err) => toast(errorText(err))));
$('#arcade-create-cancel').addEventListener('click', () => $('#arcade-create').classList.add('hidden'));
$('#arcade-players').addEventListener('change', () => $('#arcade-players-warning').classList.toggle('hidden', Number($('#arcade-players').value) <= 4));
$('#arcade-open').addEventListener('click', (e) => busy(e.currentTarget, 'Opening…', async () => {
  const picked = $('#arcade-app').value;
  const hwnd = picked === 'window' ? arcadeWindow || 0 : 0;
  const appUuid = picked === 'window' ? '' : picked;
  if (picked === 'window' && !hwnd) throw new Error('Choose the window to share.');
  if (!appUuid && !hwnd) throw new Error('Choose the game or app to play. Add one in Settings → Applications first.');
  arcadeState = await arcade.open({
    appUuid, hwnd, title: $('#arcade-title').value, maxPlayers: Number($('#arcade-players').value) - 1,
    visibility: $('#arcade-visibility').value, askFirst: $('#arcade-ask').value === '1',
  });
  $('#arcade-create').classList.add('hidden');
  refreshArcade();
}));
$('#arcade-join-code').addEventListener('click', (e) => busy(e.currentTarget, 'Joining…', async () => {
  const code = $('#arcade-code').value.trim();
  if (!code) throw new Error('Type the party’s code.');
  arcadeState = await arcade.join({ code });
  $('#arcade-code').value = '';
  refreshArcade();
}));

// ---- Settings ---------------------------------------------------------------------------
// One tab: Moonshine's own settings, streaming, and the host's settings (host, applications, commands,
// logs, troubleshooting, advanced), picked from a list on the left.

const { apollo } = window.moonshine;
let settingsPane = 'moonshine';

const SETTINGS_NAV = [
  { group: 'Moonshine', items: [['moonshine', 'General'], ['streaming', 'Streaming']] },
  { group: 'This PC as a host', items: [['hosting', 'Hosting'], ['apps', 'Applications'], ['commands', 'Commands']] },
  { group: 'Support', items: [['help', 'Help and repair']] },
  { group: '', items: [['advanced', 'Advanced']] },
];
const HOST_PANES = ['hosting', 'advanced', 'apps', 'commands'];

const apolloLoaders = {
  help: () => loadApolloLogs(),
  moonshine: async () => { await loadSettings(); fillPcPicker().then(loadSettings); },
  streaming: async () => { await loadSettings(); fillPcPicker().then(loadSettings); },
  hosting: () => { apolloSection = 'host'; return Promise.all([loadHost(), loadApolloSettings()]); },
  advanced: () => { apolloSection = 'advanced'; return loadApolloSettings(); },
  apps: () => loadApolloApps(),
  commands: () => loadApolloCommands(),
};

function renderSettingsNav() {
  const nodes = [];
  for (const g of SETTINGS_NAV) {
    if (g.group) nodes.push(el('div', { className: 'nav-group', textContent: g.group }));
    for (const [id, label] of g.items) {
      const b = el('button', { type: 'button', textContent: label });
      b.dataset.pane = id;
      b.addEventListener('click', () => showSettingsPane(id));
      nodes.push(b);
    }
  }
  $('#settings-nav').replaceChildren(...nodes);
}
renderSettingsNav();

function showSettingsPane(name) {
  if (!apolloLoaders[name]) name = 'moonshine';
  settingsPane = name;
  document.querySelectorAll('#settings-nav button').forEach((b) => b.classList.toggle('active', b.dataset.pane === name));
  const shown = name === 'advanced' ? 'host' : name; // Hosting and Advanced share one form
  if (name === 'hosting' || name === 'advanced') (name === 'advanced' ? $('#apollo-sub-settings') : $('#pane-hosting')).append($('#apollo-settings-wrap'));
  document.querySelectorAll('.pane').forEach((n) => n.classList.toggle('hidden', n.dataset.pane !== shown));
  $('#apollo-restart').classList.toggle('hidden', !HOST_PANES.includes(name));
  $('#apollo-message').classList.add('hidden');
  $('#settings-results').classList.add('hidden');
  return apolloLoaders[name]();
}

// ---- Search: finds a setting in any section ----------------------------------------------------

const paneLabel = (id) => SETTINGS_NAV.flatMap((g) => g.items).find(([p]) => p === id)[1];

/** Every setting that can be searched: Moonshine's own (read from the page), then the host's (from its list). */
function searchableSettings() {
  const found = [];
  for (const pane of ['moonshine', 'hosting', 'streaming', 'help']) {
    document.querySelectorAll(`#pane-${pane} label`).forEach((node) => {
      const copy = node.cloneNode(true);
      copy.querySelectorAll('select, input, button, .hint').forEach((n) => n.remove());
      const title = copy.textContent.replace(/\s+/g, ' ').trim();
      if (!title) return;
      let heading = node.closest('.panel') || node;
      while (heading && !heading.matches('h2.settings-heading')) heading = heading.previousElementSibling;
      const hint = node.querySelector('.hint') || node.nextElementSibling;
      found.push({ pane, title, group: heading ? heading.textContent : '', desc: hint && hint.matches('.hint') ? hint.textContent.trim() : '', node });
    });
  }
  const host = (pane, groups) => groups.forEach((g) => g.fields.forEach((f) => found.push({ pane, title: f.label, group: g.title, desc: f.desc || '', key: f.key })));
  host('hosting', SETTINGS_PAGES.host.groups);
  host('advanced', [...SETTINGS_PAGES.advanced.groups, ...SETTINGS_PAGES.encoders.map((e) => ({ title: e.title, fields: e.fields }))]);
  for (const pane of ['apps', 'commands']) found.push({ pane, title: paneLabel(pane), group: '', desc: '' });
  return found;
}

/** Open the section a result is in, and point at the setting. */
async function openSearchResult(hit) {
  $('#settings-search').value = '';
  await showSettingsPane(hit.pane);
  const target = hit.node || [...settingsFormEl.querySelectorAll('.field .name')].find((n) => n.title === hit.key);
  if (!target) return;
  target.closest('details')?.setAttribute('open', '');
  const row = hit.node ? target : target.closest('.field');
  row.scrollIntoView({ block: 'center' });
  row.classList.add('search-hit');
  setTimeout(() => row.classList.remove('search-hit'), 2000);
}

/** How many letters differ between two words (small words only, so it stays quick). */
function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1); // two letters swapped
    }
  }
  return d[a.length][b.length];
}

/** How well one typed word fits a setting: 0 = not at all. Exact and partial words score best; typos are forgiven. */
function wordScore(word, title, rest) {
  if (title.includes(word)) return 3;
  if (rest.includes(word)) return 2;
  const allowed = word.length <= 3 ? 0 : word.length <= 8 ? 1 : 2;
  if (!allowed) return 0;
  const near = `${title} ${rest}`.split(/[^a-z0-9]+/).some((t) => t && ((t.length >= 4 && word.startsWith(t)) || editDistance(word, t) <= allowed || editDistance(word, t.slice(0, word.length)) <= allowed));
  return near ? 1 : 0;
}

function runSettingsSearch() {
  const words = $('#settings-search').value.toLowerCase().split(/\s+/).filter(Boolean);
  const box = $('#settings-results');
  if (!words.length) {
    if (!box.classList.contains('hidden')) showSettingsPane(settingsPane);
    return;
  }
  const hits = searchableSettings().map((s) => {
    const title = s.title.toLowerCase();
    const rest = `${s.group} ${s.desc} ${paneLabel(s.pane)}`.toLowerCase();
    const scores = words.map((w) => wordScore(w, title, rest));
    return { s, score: scores.every(Boolean) ? scores.reduce((a, b) => a + b, 0) : 0 };
  }).filter((x) => x.score).sort((a, b) => b.score - a.score).map((x) => x.s);
  document.querySelectorAll('.pane').forEach((n) => n.classList.add('hidden'));
  $('#apollo-message').classList.add('hidden');
  $('#apollo-restart').classList.add('hidden');
  box.classList.remove('hidden');
  box.replaceChildren(...(hits.length ? hits.slice(0, 40).map((hit) => {
    const where = [paneLabel(hit.pane), hit.group && hit.group !== paneLabel(hit.pane) ? hit.group : ''].filter(Boolean).join(' › ');
    const row = el('button', { type: 'button', className: 'search-result' },
      el('span', { className: 'search-title', textContent: hit.title }),
      el('span', { className: 'search-where', textContent: where }),
      ...(hit.desc ? [el('span', { className: 'search-desc', textContent: hit.desc.length > 140 ? `${hit.desc.slice(0, 140)}…` : hit.desc })] : []));
    row.addEventListener('click', () => openSearchResult(hit));
    return row;
  }) : [el('div', { className: 'empty', textContent: 'No settings match that.' })]));
}
$('#settings-search').addEventListener('input', runSettingsSearch);
$('#settings-search').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.target.value = ''; runSettingsSearch(); } });

/** Open the Settings tab on one of its sections. */
function openSettings(pane) {
  selectTab('settings');
  showSettingsPane(pane);
}

function showApolloMessage(text, actionLabel, action) {
  $('#apollo-message').classList.remove('hidden');
  $('#apollo-message-text').textContent = text;
  const button = $('#apollo-message-action');
  button.textContent = actionLabel;
  button.onclick = action;
  document.querySelectorAll('.pane').forEach((n) => n.classList.add('hidden'));
}

/** Show why the host can't be reached. Returns true if the call worked. */
function apolloReachable(res) {
  if (res.ok) return true;
  const goHost = () => { selectTab('settings'); showSettingsPane('hosting'); };
  if (res.reason === 'login') showApolloMessage('Sign in to the host in Settings > Hosting first.', 'Go to Hosting', goHost);
  else if (res.reason === 'stopped') showApolloMessage('Hosting is off, so its settings aren’t available.', 'Go to Hosting', goHost);
  else showApolloMessage('The host isn’t installed on this PC, so its settings aren’t available.', 'Repair Moonshine', repairMoonshine);
  return false;
}

/** Run a host call from a button; returns the data, or undefined if it didn't work. */
async function apolloAction(button, label, call) {
  return busy(button, label, async () => {
    const res = await call();
    return apolloReachable(res) ? res.data : undefined;
  });
}

$('#apollo-restart').addEventListener('click', (e) => apolloAction(e.target, 'Restarting…', async () => {
  const res = await apollo.restart();
  if (res.ok) {
    toast('The host is restarting.');
    setTimeout(() => { if ($('#tab-settings').classList.contains('active') && HOST_PANES.includes(settingsPane)) showSettingsPane(settingsPane); }, 4000);
  }
  return res;
}));

// ---- Host settings: tools -----------------------------------------------------------

$('#tool-close-app').addEventListener('click', (e) => apolloAction(e.target, 'Closing…', async () => {
  const res = await apollo.closeApp();
  if (res.ok) toast('Closed the running app.');
  return res;
}));

$('#tool-reset-display').addEventListener('click', (e) => apolloAction(e.target, 'Resetting…', async () => {
  const res = await apollo.resetDisplay();
  if (res.ok) toast(res.data && res.data.status ? 'Display settings reset.' : 'There was nothing to reset.');
  return res;
}));

// ---- Host settings: settings --------------------------------------------------------

const settingsFormEl = $('#apollo-settings-form');
let apolloConfig = null; // what Apollo has saved
let apolloEdits = {}; // key -> new value, not saved yet
const allFields = APOLLO_SCHEMA.flatMap((s) => s.fields);

// apollo-schema.js is generated from the host's own page, which has its own sections. Moonshine shows
// the everyday ones under Host and puts everything else under Advanced; nothing is removed, only moved
// (a few switches that Moonshine handles itself are left out, and keep whatever value they have).
const ENCODER_SECTIONS = ['nv', 'amd', 'qsv', 'sw'];
const HIDDEN_KEYS = ['min_log_level', 'enable_pairing', 'enable_discovery',
  // Moonshine picks these itself (the upload limit and lowest frame rate are under Hosting)
  'adapter_name', 'output_name', 'dd_configuration_option', 'dd_resolution_option', 'dd_manual_resolution', 'dd_refresh_rate_option', 'dd_manual_refresh_rate',
  'dd_config_revert_delay', 'dd_config_revert_on_disconnect', 'dd_wa_hdr_toggle_delay', 'max_bitrate', 'minimum_fps_target',
  'address_family', 'port', 'origin_web_ui_allowed', 'external_ip', 'lan_encryption_mode', 'wan_encryption_mode', 'ping_timeout'];
const HOST_GROUPS = [
  { title: 'Controllers', keys: ['gamepad', 'motion_as_ds4', 'touchpad_as_ds4', 'ds4_back_as_touchpad_click', 'back_button_timeout', 'enable_input_only_mode'] },
  { title: 'Virtual display', keys: ['fallback_mode', 'headless_mode', 'double_refreshrate', 'isolated_virtual_display_option'] },
  { title: 'HDR', keys: ['dd_hdr_option'] },
];
const ADVANCED_GROUPS = [
  { title: 'Input', keys: ['key_repeat_delay', 'key_repeat_frequency', 'always_send_scancodes', 'key_rightalt_to_key_win', 'high_resolution_scrolling', 'native_pen_touch', 'forward_rumble'] },
  { title: 'Audio', keys: ['audio_sink', 'virtual_sink', 'install_steam_audio_drivers', 'keep_sink_default', 'auto_capture_sink', 'stream_audio'] },
  { title: 'Video formats', keys: ['hevc_mode', 'av1_mode'] },
  { title: 'Capture and encoding', keys: ['capture', 'encoder', 'limit_framerate', 'qp', 'min_threads', 'ignore_encoder_probe_failure'] },
  { title: 'Network', keys: ['fec_percentage'] },
  { title: 'Compatibility', keys: ['envvar_compatibility_mode', 'legacy_ordering'] },
];
let gpuVendors = []; // ['nv', 'amd', 'qsv'] found on this PC
const SETTINGS_PAGES = (() => {
  const byKey = new Map(allFields.map((f) => [f.key, f]));
  const placed = new Set(HIDDEN_KEYS);
  const take = (keys) => keys.map((k) => { placed.add(k); return byKey.get(k); }).filter(Boolean);
  const host = HOST_GROUPS.map((g) => ({
    title: g.title,
    fields: take(g.keys),
  }));
  const advanced = ADVANCED_GROUPS.map((g) => ({ title: g.title, fields: take(g.keys) }));
  const encoders = ENCODER_SECTIONS.map((id) => {
    const section = APOLLO_SCHEMA.find((p) => p.id === id);
    return section ? { id, title: section.title, fields: take(section.fields.map((f) => f.key)) } : null;
  }).filter(Boolean);
  const rest = allFields.filter((f) => !placed.has(f.key)); // settings a newer host added
  const page = (id, title, groups) => ({ id, title, groups: groups.filter((g) => g.fields.length) });
  return {
    host: page('host', 'Host', host),
    advanced: page('advanced', 'Advanced', [...advanced, { title: 'Other', fields: rest }]),
    encoders,
  };
})();
let apolloSection = 'host';

const ON_VALUES = ['enabled', 'true', 'yes', 'on', '1'];

/** Apollo's checkboxes store "enabled"/"disabled" or "true"/"false", matching their default. */
function checkboxValues(field) {
  return ['true', 'false'].includes(String(field.default)) ? ['true', 'false'] : ['enabled', 'disabled'];
}

function savedValue(field) {
  const v = apolloConfig[field.key];
  if (v !== undefined && v !== '') return String(v);
  if (field.default !== undefined) return String(field.default);
  return field.type === 'select' && field.options.length ? field.options[0].value : '';
}

function fieldValue(field) {
  return field.key in apolloEdits ? apolloEdits[field.key] : savedValue(field);
}

/** Every setting's current value, for the schema's show/hide conditions. */
function currentValues() {
  const c = {};
  for (const f of allFields) c[f.key] = fieldValue(f);
  return c;
}

function isChecked(field) {
  const on = ON_VALUES.includes(fieldValue(field).toLowerCase());
  return field.inverse ? !on : on;
}

function setEdit(field, value) {
  if (value === savedValue(field)) delete apolloEdits[field.key];
  else apolloEdits[field.key] = value;
  $('#apollo-save-bar').classList.toggle('hidden', !Object.keys(apolloEdits).length);
}

/** Home/Guide button emulation: a slider for how long to hold Back/Select (Off, 1, 2 or 3 seconds). */
const HOLD_STOPS = [{ ms: -1, label: 'Off' }, { ms: 1000, label: '1 second' }, { ms: 2000, label: '2 seconds' }, { ms: 3000, label: '3 seconds' }];
function holdSlider(field) {
  const saved = Number(fieldValue(field));
  let index = 0; // the stop nearest the saved number (a value typed into the config file by hand lands on one)
  if (saved > 0) {
    index = 1;
    for (let i = 2; i < HOLD_STOPS.length; i++) {
      if (Math.abs(HOLD_STOPS[i].ms - saved) < Math.abs(HOLD_STOPS[index].ms - saved)) index = i;
    }
  }
  const out = el('output', { textContent: HOLD_STOPS[index].label });
  const range = el('input', { type: 'range', min: 0, max: HOLD_STOPS.length - 1, step: 1, value: index });
  range.addEventListener('input', () => { out.textContent = HOLD_STOPS[Number(range.value)].label; });
  range.addEventListener('change', () => {
    setEdit(field, String(HOLD_STOPS[Number(range.value)].ms));
    renderApolloSection();
  });
  return el('div', { className: 'range-row hold-slider' }, range, out);
}

function fieldControl(field) {
  let input;
  if (field.type === 'checkbox') {
    input = el('input', { type: 'checkbox', className: 'switch', checked: isChecked(field) });
    input.addEventListener('change', () => {
      const [on, off] = checkboxValues(field);
      setEdit(field, input.checked !== Boolean(field.inverse) ? on : off);
      renderApolloSection();
    });
    return input;
  }
  if (field.type === 'select') {
    input = el('select', {}, ...field.options.map((o) => el('option', { value: o.value, textContent: o.label })));
    const value = fieldValue(field);
    // A value set by hand in the config file that isn't one of the choices.
    if (!field.options.some((o) => o.value === value)) input.append(el('option', { value, textContent: value }));
    input.value = value;
    input.addEventListener('change', () => { setEdit(field, input.value); renderApolloSection(); });
    return input;
  }
  if (field.key === 'back_button_timeout') return holdSlider(field);
  input = el('input', {
    type: field.type === 'number' ? 'number' : 'text',
    value: fieldValue(field),
    placeholder: field.placeholder || (field.default !== undefined && field.default !== '' ? String(field.default) : ''),
  });
  for (const k of ['min', 'max', 'step']) if (field[k] !== undefined) input[k] = field[k];
  input.addEventListener('input', () => {
    // An empty box means "use Apollo's default".
    setEdit(field, input.value === '' && field.default !== undefined ? String(field.default) : input.value);
    input.closest('.field').classList.toggle('changed', field.key in apolloEdits);
  });
  input.addEventListener('change', () => renderApolloSection());
  return input;
}

function renderApolloSection() {
  const section = apolloSection === 'advanced' ? advancedPage() : SETTINGS_PAGES.host;
  const c = currentValues();
  const shown = (fields) => fields.filter((f) => !f.when || f.when(c));
  const fieldRow = (f) => el('div', { className: `field${f.key in apolloEdits ? ' changed' : ''}` },
    el('div', { className: 'name', textContent: f.label, title: f.key }),
    el('div', { className: 'control' }, fieldControl(f)),
    el('div', { className: 'desc', textContent: f.desc }));
  const scroll = settingsFormEl.scrollTop;
  const body = section.groups.flatMap((g) => {
    const fields = shown(g.fields);
    if (!fields.length) return [];
    return [el('div', { className: 'panel' }, el('h2', { textContent: g.title }), ...fields.map(fieldRow))];
  });
  settingsFormEl.replaceChildren(...(apolloSection === 'advanced' ? [el('h2', { className: 'settings-heading', textContent: section.title })] : []), ...body);
  settingsFormEl.scrollTop = scroll;
}

/** Advanced: only the encoders this PC has (all of them if the graphics card can't be told). */
function advancedPage() {
  const page = SETTINGS_PAGES.advanced;
  const everyEncoder = SETTINGS_PAGES.encoders.map((e) => ({ title: e.title, fields: e.fields }));
  if (!gpuVendors.length) return { ...page, groups: [...page.groups, ...everyEncoder] };
  const mine = SETTINGS_PAGES.encoders.filter((e) => gpuVendors.includes(e.id) || e.id === 'sw');
  return { ...page, groups: [...page.groups, ...mine.map((e) => ({ title: e.title, fields: e.fields }))] };
}

async function loadApolloSettings() {
  if (apolloConfig && Object.keys(apolloEdits).length) return renderApolloSection(); // keep unsaved edits
  settingsFormEl.replaceChildren(el('div', { className: 'empty', textContent: 'Loading settings…' }));
  const res = await apollo.getConfig();
  if (!apolloReachable(res)) return;
  apolloConfig = res.data;
  apolloEdits = {};
  if (!gpuVendors.length) gpuVendors = await window.moonshine.host.gpuVendors().catch(() => []);
  $('#apollo-save-bar').classList.add('hidden');
  renderApolloSection();
}

$('#apollo-discard').addEventListener('click', () => {
  apolloEdits = {};
  $('#apollo-save-bar').classList.add('hidden');
  renderApolloSection();
});

$('#apollo-save').addEventListener('click', (e) => apolloAction(e.target, 'Saving…', async () => {
  // Values back at Apollo's default are removed from the file (null), like Apollo's own page does.
  const changes = {};
  for (const [key, value] of Object.entries(apolloEdits)) {
    const field = allFields.find((f) => f.key === key);
    changes[key] = field.default !== undefined && value === String(field.default) ? null : value;
  }
  const res = await apollo.saveConfig(changes);
  if (res.ok) {
    toast('Saved. The host is restarting…');
    apolloConfig = null;
    apolloEdits = {};
    $('#apollo-save-bar').classList.add('hidden');
    setTimeout(() => { if (['hosting', 'advanced'].includes(settingsPane) && $('#tab-settings').classList.contains('active')) loadApolloSettings(); }, 4000);
  }
  return res;
}));

// ---- Command lists ------------------------------------------------------------------
// Editable rows of commands: an app's own, the host's global ones, and server commands.

const CMD_COLUMNS = {
  pair: [{ key: 'do', label: 'Do' }, { key: 'undo', label: 'Undo' }],
  server: [{ key: 'name', label: 'Name' }, { key: 'cmd', label: 'Command' }],
};
// Lists on the Commands page; changes there show the save bar. The rest belong to the app editor.
const GLOBAL_CMD_LISTS = ['global_prep_cmd', 'global_state_cmd', 'server_cmd'];

function cmdColumns(listId) {
  return listId === 'server_cmd' ? CMD_COLUMNS.server : CMD_COLUMNS.pair;
}

function cmdChanged(listId) {
  if (GLOBAL_CMD_LISTS.includes(listId)) updateCommandsSaveBar();
}

function cmdRow(listId, value = {}) {
  const row = el('div', { className: 'cmd-row' });
  for (const col of cmdColumns(listId)) {
    const input = el('input', { placeholder: col.label, value: value[col.key] || '' });
    input.dataset.key = col.key;
    input.setAttribute('aria-label', col.label);
    row.append(input);
  }
  const admin = el('input', { type: 'checkbox', checked: Boolean(value.elevated) });
  admin.dataset.key = 'elevated';
  const remove = el('button', { type: 'button', className: 'danger', textContent: 'Remove' });
  remove.addEventListener('click', () => { row.remove(); cmdChanged(listId); });
  row.append(el('label', { className: 'check', title: 'Run as administrator' }, admin, 'Admin'), remove);
  row.addEventListener('input', () => cmdChanged(listId));
  return row;
}

function renderCmdList(listId, values) {
  $(`#cmd-${listId}`).replaceChildren(...(values || []).map((v) => cmdRow(listId, v)));
}

/** The list's rows as objects; rows with nothing typed are left out. */
function readCmdList(listId) {
  const columns = cmdColumns(listId);
  return [...$(`#cmd-${listId}`).children].map((row) => {
    const entry = {};
    for (const col of columns) entry[col.key] = row.querySelector(`[data-key="${col.key}"]`).value.trim();
    entry.elevated = row.querySelector('[data-key="elevated"]').checked;
    return entry;
  }).filter((entry) => columns.some((col) => entry[col.key]));
}

document.querySelectorAll('[data-add-cmd]').forEach((b) => b.addEventListener('click', () => {
  const listId = b.dataset.addCmd;
  const row = cmdRow(listId);
  $(`#cmd-${listId}`).append(row);
  row.querySelector('input').focus();
}));

// ---- Host settings: applications ----------------------------------------------------

let apolloApps = { apps: [], current_app: '' };
let editingApp = null;
const appForm = $('#app-form');
const APP_CHECKS = ['virtual-display', 'elevated', 'auto-detach', 'wait-all', 'terminate-on-pause', 'allow-client-commands',
  'use-app-identity', 'per-client-app-identity', 'exclude-global-prep-cmd', 'exclude-global-state-cmd'];
const NEW_APP = {
  name: '', cmd: '', 'working-dir': '', 'image-path': '', detached: [], 'prep-cmd': [], 'state-cmd': [], 'exit-timeout': 5,
  'auto-detach': true, 'wait-all': true, elevated: false, 'exclude-global-prep-cmd': false,
};

async function loadApolloApps() {
  const res = await apollo.getApps();
  if (!apolloReachable(res)) return;
  apolloApps = res.data;
  renderApolloApps();
}

let appImageCache = {}; // image file name -> data address
let draggedApp = '';

function renderApolloApps() {
  const list = $('#apollo-apps');
  if (!apolloApps.apps.some((a) => a.name !== 'Desktop')) {
    list.replaceChildren(el('div', { className: 'empty', textContent: 'No other applications yet. Play always streams the whole PC.' }));
    return;
  }
  const missing = apolloApps.apps.map((a) => a['image-path']).filter((p) => p && !(p in appImageCache));
  if (missing.length) {
    for (const p of missing) appImageCache[p] = '';
    window.moonshine.apollo.appImages(missing).then((found) => {
      Object.assign(appImageCache, found);
      renderApolloApps();
    }).catch(() => {});
  }
  list.replaceChildren(...apolloApps.apps.map((a) => {
    if (a.name === 'Desktop') return null; // the whole PC: shown as the play button, never as a card (can’t be deleted or edited)
    const running = a.uuid && a.uuid === apolloApps.current_app;
    const art = el('div', { className: 'art' });
    const image = appImageCache[a['image-path']];
    if (image) art.style.backgroundImage = `url("${image}")`;
    else art.textContent = a.name.slice(0, 1).toUpperCase();
    const launch = el('button', { className: 'secondary', textContent: running ? 'Close' : 'Launch' });
    launch.addEventListener('click', () => apolloAction(launch, running ? 'Closing…' : 'Launching…', async () => {
      const res = running ? await apollo.closeApp() : await apollo.launchApp(a.uuid);
      if (res.ok) setTimeout(loadApolloApps, 1500);
      return res;
    }));
    const edit = iconButton('gear', `Settings for ${a.name}`, () => openAppEditor(a));
    const remove = iconButton('trash', `Delete ${a.name}`, async () => {
      if (!(await askConfirm(`Delete “${a.name}” from this PC’s applications?`, 'Delete'))) return;
      apolloAction(remove, 'Deleting…', async () => {
        const res = await apollo.deleteApp(a.uuid);
        if (res.ok) loadApolloApps();
        return res;
      });
    });
    remove.classList.add('danger');
    const card = el('div', { className: 'game app-card', draggable: a.uuid ? 'true' : 'false', title: 'Drag to change the order everyone sees' },
      art,
      el('div', { className: 'title' }, a.name, running ? el('span', { className: 'running', textContent: ' ●' }) : ''),
      el('div', { className: 'app-card-actions' }, launch, edit, remove));
    card.addEventListener('dragstart', (e) => {
      draggedApp = a.uuid;
      e.dataTransfer.effectAllowed = 'move';
      card.classList.add('dragging');
    });
    card.addEventListener('dragend', () => { draggedApp = ''; card.classList.remove('dragging'); });
    card.addEventListener('dragover', (e) => {
      if (!draggedApp || draggedApp === a.uuid) return;
      e.preventDefault();
      card.classList.add('drop-target');
    });
    card.addEventListener('dragleave', () => card.classList.remove('drop-target'));
    card.addEventListener('drop', async (e) => {
      e.preventDefault();
      card.classList.remove('drop-target');
      const from = apolloApps.apps.findIndex((x) => x.uuid === draggedApp);
      const to = apolloApps.apps.indexOf(a);
      if (from < 0 || to < 0 || from === to) return;
      const moved = apolloApps.apps.splice(from, 1)[0];
      apolloApps.apps.splice(to, 0, moved);
      renderApolloApps();
      const res = await apollo.reorderApps(apolloApps.apps.map((x) => x.uuid).filter(Boolean));
      if (!res || !res.ok) { toast('Couldn’t save the new order.'); loadApolloApps(); }
    });
    return card;
  }).filter(Boolean));
}

function openAppEditor(entry) {
  editingApp = entry;
  const a = { ...NEW_APP, ...(entry || {}) };
  $('#app-dialog-title').textContent = entry ? `Edit ${entry.name}` : 'Add application';
  for (const name of ['name', 'cmd', 'working-dir', 'image-path', 'exit-timeout', 'gamepad', 'scale-factor']) {
    appForm.elements[name].value = a[name] ?? '';
  }
  appForm.elements.detached.value = (a.detached || []).join('\n');
  for (const name of APP_CHECKS) appForm.elements[name].checked = Boolean(a[name]);
  renderCmdList('prep-cmd', a['prep-cmd']);
  renderCmdList('state-cmd', a['state-cmd']);
  $('#app-dialog').classList.remove('hidden');
  appForm.elements.name.focus();
}

$('#app-add').addEventListener('click', () => openAppEditor(null));
$('#app-cancel').addEventListener('click', () => $('#app-dialog').classList.add('hidden'));

appForm.querySelectorAll('[data-browse]').forEach((b) => b.addEventListener('click', async () => {
  const target = b.dataset.browse;
  const kind = { 'working-dir': 'folder', 'image-path': 'image' }[target] || 'program';
  const picked = await apollo.browse(kind);
  if (!picked) return;
  appForm.elements[target].value = picked;
  // Picking a program fills in its folder and name when they're still empty.
  if (target === 'cmd') {
    const folder = picked.replace(/[\\/][^\\/]+$/, '');
    if (!appForm.elements['working-dir'].value) appForm.elements['working-dir'].value = folder;
    if (!appForm.elements.name.value) appForm.elements.name.value = picked.replace(/^.*[\\/]/, '').replace(/\.\w+$/, '');
  }
}));

appForm.addEventListener('submit', (e) => {
  e.preventDefault();
  // Start from the saved entry so anything this form doesn't show is kept.
  const entry = { ...NEW_APP, ...(editingApp || {}), uuid: editingApp ? editingApp.uuid : '' };
  for (const name of ['name', 'cmd', 'working-dir', 'image-path', 'gamepad']) entry[name] = appForm.elements[name].value.trim();
  entry['exit-timeout'] = Number(appForm.elements['exit-timeout'].value || 5);
  const scale = appForm.elements['scale-factor'].value;
  if (scale) entry['scale-factor'] = Number(scale);
  else delete entry['scale-factor'];
  entry.detached = appForm.elements.detached.value.split('\n').map((s) => s.trim()).filter(Boolean);
  for (const name of APP_CHECKS) entry[name] = appForm.elements[name].checked;
  entry['prep-cmd'] = readCmdList('prep-cmd');
  entry['state-cmd'] = readCmdList('state-cmd');
  apolloAction(e.submitter, 'Saving…', async () => {
    const res = await apollo.saveApp(entry);
    if (res.ok) {
      $('#app-dialog').classList.add('hidden');
      toast(`Saved ${entry.name}.`);
      loadApolloApps();
    }
    return res;
  });
});

// ---- Host settings: commands --------------------------------------------------------

let commandsSaved = null; // list id -> JSON of what the host has saved

function commandsDirty() {
  return Boolean(commandsSaved) && GLOBAL_CMD_LISTS.some((id) => JSON.stringify(readCmdList(id)) !== commandsSaved[id]);
}

function updateCommandsSaveBar() {
  $('#commands-save-bar').classList.toggle('hidden', !commandsDirty());
}

function renderCommands() {
  for (const id of GLOBAL_CMD_LISTS) renderCmdList(id, JSON.parse(commandsSaved[id]));
  updateCommandsSaveBar();
}

async function loadApolloCommands() {
  if (commandsDirty()) return; // keep unsaved edits
  const res = await apollo.getConfig();
  if (!apolloReachable(res)) return;
  commandsSaved = {};
  for (const id of GLOBAL_CMD_LISTS) {
    // The host stores each list as JSON text in its config file.
    let list = [];
    try { list = JSON.parse(res.data[id] || '[]'); } catch { /* unreadable: start empty */ }
    renderCmdList(id, Array.isArray(list) ? list : []);
    commandsSaved[id] = JSON.stringify(readCmdList(id));
  }
  updateCommandsSaveBar();
}

$('#commands-discard').addEventListener('click', renderCommands);

$('#commands-save').addEventListener('click', (e) => apolloAction(e.target, 'Saving…', async () => {
  const changes = {};
  for (const id of GLOBAL_CMD_LISTS) {
    const list = readCmdList(id);
    changes[id] = list.length ? JSON.stringify(list) : null; // an empty list is removed from the file
  }
  const res = await apollo.saveConfig(changes);
  if (res.ok) {
    toast('Saved. The host is restarting…');
    for (const id of GLOBAL_CMD_LISTS) commandsSaved[id] = JSON.stringify(readCmdList(id));
    updateCommandsSaveBar();
  }
  return res;
}));

// ---- Host settings: logs ------------------------------------------------------------

const LOG_LINES = 3000;
let apolloLogText = '';

async function loadApolloLogs() {
  const res = await apollo.getLogs();
  if (!apolloReachable(res)) return;
  apolloLogText = res.data || '';
  renderApolloLogs();
}

function renderApolloLogs() {
  const pre = $('#apollo-logs');
  const filter = $('#logs-filter').value.trim().toLowerCase();
  let lines = apolloLogText.split(/\r?\n/);
  if (filter) lines = lines.filter((l) => l.toLowerCase().includes(filter));
  lines = lines.slice(-LOG_LINES);
  pre.replaceChildren(...lines.map((l) => {
    const level = /\b(Error|Fatal):/.test(l) ? 'error' : /\bWarning:/.test(l) ? 'warning' : '';
    return el('span', { className: level, textContent: `${l}\n` });
  }));
  if (!lines.length) pre.textContent = filter ? 'No matching lines.' : 'The log is empty.';
  pre.scrollTop = pre.scrollHeight;
}

$('#logs-filter').addEventListener('input', renderApolloLogs);
$('#logs-refresh').addEventListener('click', (e) => busy(e.target, 'Refreshing…', loadApolloLogs));
$('#logs-copy').addEventListener('click', () => {
  navigator.clipboard.writeText($('#apollo-logs').textContent);
  toast('Log copied.');
});

// ---- Connect: the PCs behind the list ----------------------------------------------

let hostsCache = []; // every PC found, with its games (main.js findHosts)
let currentHost = null;
let loadingHosts = null;

function showHostList() {
  currentHost = null;
  $('#host-view').classList.add('hidden');
  $('#host-list-view').classList.remove('hidden');
}

async function loadHosts() {
  loadingHosts ||= connect.hosts().finally(() => { loadingHosts = null; });
  hostsCache = (await loadingHosts).hosts;
}

/** Reached through a direct connection (lib/tunnels.js), not a real address on a network. */

// ---- Connect: pairing ------------------------------------------------------------

function showPairDialog(state) {
  if (!state) {
    $('#pair-dialog').classList.add('hidden');
    return;
  }
  $('#pair-dialog').classList.remove('hidden');
  const pin = $('#pair-pin');
  $('#pair-title').textContent = `Pair with ${state.host}`;
  pin.textContent = state.pin;
  pin.classList.remove('hidden');
  if (state.checking) {
    $('#pair-text').textContent = `Reaching ${state.host}…`;
  } else if (state.moonshine) {
    $('#pair-text').textContent = `Waiting for ${state.host} to accept. They get a popup in Moonshine; nobody has to type the PIN.`;
  } else {
    $('#pair-text').textContent = 'Enter this PIN on that PC, in Moonshine’s PIN page.';
  }
}

async function pairHost(h) {
  showPairDialog({ pin: '····', host: h.name, checking: true });
  try {
    const res = await connect.pair(h);
    if (res.ok) {
      toast(`Paired with ${h.name}.`);
      h.paired = true;
      h.apps = await connect.apps(h);
      openHost(h);
      loadHosts();
      friendsFullAt = 0;
    } else if (res.reason !== 'cancelled') {
      toast({
        declined: `${h.name} declined.`,
        timeout: `No answer from ${h.name}.`,
        closed: `Moonshine isn’t open on ${h.name}, so nobody saw the request. Ask them to open it and try again.`,
        disabled: `${h.name} has pairing turned off.`,
        busy: `${h.name} has too many pairing requests waiting. Try again in a few minutes.`,
      }[res.reason] || res.message || 'Pairing failed. Check the PIN and try again.');
    }
  } catch (err) {
    toast(errorText(err));
  } finally {
    $('#pair-dialog').classList.add('hidden');
  }
}

connect.onPairState(showPairDialog);
$('#pair-cancel').addEventListener('click', () => connect.cancelPair());

// ---- Connect: one host's games ---------------------------------------------------

// PCs whose owner only lets us join the whole PC (their list holds just "Desktop"): "View apps" is hidden for them.
// Learned whenever their list is seen (opening View apps, or pressing play), so it follows the owner’s setting.
const NO_GAMES_KEY = 'moonshine.noGames';
function noGamesPcs() {
  try { return new Set(JSON.parse(localStorage.getItem(NO_GAMES_KEY) || '[]')); } catch { return new Set(); }
}
function learnGames(h) {
  if (!h || !h.uuid || !Array.isArray(h.apps) || !h.apps.length) return;
  const set = noGamesPcs();
  const none = h.apps.every((a) => a.name === 'Desktop');
  if (none === set.has(h.uuid)) return;
  if (none) set.add(h.uuid); else set.delete(h.uuid);
  localStorage.setItem(NO_GAMES_KEY, JSON.stringify([...set]));
}

function renderApps(h) {
  learnGames(h);
  const apps = $('#apps');
  if (!h.online || !h.paired) {
    const text = !h.online ? 'This PC is offline.' : 'Not paired with this PC yet.';
    const box = el('div', { className: 'empty' }, el('div', { textContent: text }));
    if (h.online) {
      const pair = el('button', { textContent: 'Pair' });
      pair.addEventListener('click', () => pairHost(h));
      box.append(pair);
    }
    apps.replaceChildren(box);
    return;
  }
  // "Desktop" is the whole PC: the play button streams it, so it isn’t listed as a game
  const games = h.apps.filter((a) => a.name !== 'Desktop');
  if (!games.length) {
    apps.replaceChildren(el('div', { className: 'empty', textContent: 'No other games listed on this PC. Press play to stream the whole PC.' }));
    return;
  }
  if (h.online && h.paired && games.some((a) => !a.boxArt)) connect.fetchArt(h).catch(() => {});
  apps.replaceChildren(...games.map((a) => {
    const art = el('div', { className: 'art' });
    if (a.boxArt) art.style.backgroundImage = `url("${a.boxArt}")`;
    else art.textContent = a.name.slice(0, 1).toUpperCase();
    const tile = el('button', { className: 'game', title: `Play ${a.name}` }, art, el('div', { className: 'title', textContent: a.name }));
    tile.addEventListener('click', () => connect.stream({ uuid: h.uuid, name: h.name, address: h.address }, a.name));
    return tile;
  }));
}

function openHost(h) {
  currentHost = h;
  $('#host-list-view').classList.add('hidden');
  $('#host-view').classList.remove('hidden');
  $('#host-view-name').textContent = h.name;
  $('#host-view-meta').textContent = [h.tailnetUser || h.user, h.busy ? 'A game is running' : ''].filter(Boolean).join(' · ');
  $('#rename-host').classList.toggle('hidden', Boolean(h.account || h.moonshine)); // a Moonshine PC is renamed in its person’s settings
  $('#quit-app').classList.toggle('hidden', !h.busy);
  $('#remove-host').classList.toggle('hidden', !h.saved);
  $('#refresh-apps').classList.toggle('hidden', !h.online || !h.paired);
  $('#send-files').classList.toggle('hidden', !canSendTo(h));
  renderApps(h);
  // Opened from the list before its games were looked up
  if (h.online && h.paired && !h.apps.length) {
    connect.apps(h).then((apps) => {
      h.apps = apps;
      if (currentHost === h) renderApps(h);
    }).catch(() => {});
  }
  const key = h.uuid || h.address;
  connect.volume(key).then((v) => { if (currentHost === h) showVolume('#host-volume', v); });
}

// ---- Volume boost: a PC's stream played up to 10x louder ---------------------------

let streamVolumeKey = '';

function showVolume(sel, value) {
  $(sel).value = value;
  $(`${sel}-value`).textContent = value > 1 ? `${value}×` : 'Off';
}

function bindVolume(sel, keyOf) {
  $(sel).addEventListener('input', (e) => {
    const key = keyOf();
    if (!key) return;
    const value = Number(e.target.value);
    showVolume(sel, value);
    connect.setVolume(key, value);
    // the other slider shows the same PC's boost
    const other = sel === '#host-volume' ? '#stream-volume' : '#host-volume';
    const otherKey = other === '#host-volume' ? (currentHost && (currentHost.uuid || currentHost.address)) : streamVolumeKey;
    if (otherKey === key) showVolume(other, value);
  });
}
bindVolume('#host-volume', () => currentHost && (currentHost.uuid || currentHost.address));
bindVolume('#stream-volume', () => streamVolumeKey);
connect.onVolume(({ key, value }) => {
  if (key === streamVolumeKey) showVolume('#stream-volume', value);
  if (currentHost && (currentHost.uuid || currentHost.address) === key) showVolume('#host-volume', value);
});

connect.onArt(({ uuid, apps }) => {
  if (!currentHost || currentHost.uuid !== uuid) return;
  currentHost.apps = apps;
  renderApps(currentHost);
});

$('#back-to-hosts').addEventListener('click', showHostList);

// Rename a PC: its name turns into a box (Enter saves, Esc cancels, empty goes back to its own name)
$('#rename-host').addEventListener('click', () => {
  const h = currentHost;
  if (!h) return;
  const title = $('#host-view-name');
  const input = el('input', { className: 'name-edit', value: h.name || '', maxLength: 60, placeholder: h.ownName || 'Name' });
  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    const value = input.value.trim();
    if (save && value !== h.name) {
      await connect.rename(h.uuid, value === h.ownName ? '' : value);
      h.name = value || h.ownName || h.name;
      toast(value && value !== h.ownName ? `Renamed to ${value}.` : `Back to “${h.ownName}”.`);
      friendsFullAt = 0;
    }
    title.textContent = h.name || h.address;
    input.replaceWith(title);
  };
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') finish(true);
    if (ev.key === 'Escape') finish(false);
  });
  input.addEventListener('blur', () => finish(true));
  title.replaceWith(input);
  input.focus();
  input.select();
});

$('#remove-host').addEventListener('click', async (e) => {
  const h = currentHost;
  if (!h) return;
  const still = h.online ? ' It’s still reachable, so it stays in the list as not paired.' : '';
  if (!(await askConfirm(`Remove ${h.name || h.address}? You’ll have to pair again to connect.${still}`, 'Remove'))) return;
  busy(e.currentTarget, 'Removing…', async () => {
    await connect.remove({ uuid: h.uuid, name: h.name, address: h.address });
    toast(`Removed ${h.name || h.address}.`);
    showHostList();
    await loadHosts();
    friendsFullAt = 0;
    loadFriends();
  });
});
// ---- Sending files: the PC page's button, files dropped on the page or a PC row ------------

const canSendTo = (h) => Boolean(h && h.online && h.paired && h.uuid && h.address);
const sendTarget = (h) => ({ uuid: h.uuid, name: h.name, address: h.address });

$('#send-files').addEventListener('click', () => {
  if (canSendTo(currentHost)) window.moonshine.files.pick(sendTarget(currentHost)).catch((err) => toast(err.message));
});

/** Let files be dropped on `node` to send them to the PC `pcOf()` returns (null: not now). */
function acceptDrops(node, pcOf) {
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  node.addEventListener('dragover', (e) => {
    const pc = pcOf();
    if (!hasFiles(e) || !pc) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
    $('#drop-hint-name').textContent = pc.name;
    $('#drop-hint').classList.remove('hidden');
    node.classList.add('dropping');
  });
  node.addEventListener('dragleave', (e) => {
    if (node.contains(e.relatedTarget)) return;
    node.classList.remove('dropping');
    $('#drop-hint').classList.add('hidden');
  });
  node.addEventListener('drop', (e) => {
    node.classList.remove('dropping');
    $('#drop-hint').classList.add('hidden');
    const pc = pcOf();
    if (!hasFiles(e) || !pc) return;
    e.preventDefault();
    e.stopPropagation();
    const paths = window.moonshine.files.pathsOf(e.dataTransfer.files);
    if (!paths.length) return;
    if (pc.sendPaths) pc.sendPaths(paths);
    else window.moonshine.files.send(sendTarget(pc), paths).catch((err) => toast(err.message));
  });
}
acceptDrops($('#host-view'), () => (canSendTo(currentHost) && !$('#host-view').classList.contains('hidden') ? currentHost : null));
// Dropping a file anywhere else must not open it in the window
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

const TRANSFER_STATES = {
  asking: (t) => `Waiting for ${t.pc} to accept…`,
  sending: (t) => `Sending to ${t.pc}`,
  receiving: (t) => `Coming from ${t.pc}`,
  saving: (t) => `Saving from ${t.pc}…`,
  done: (t) => (t.dir === 'in' ? `From ${t.pc}` : `Sent to ${t.pc}`),
  failed: (t) => t.error || 'Didn’t work',
  cancelled: (t) => t.error || 'Cancelled',
};

async function renderTransfers() {
  const list = await window.moonshine.files.list();
  $('#transfers').classList.toggle('hidden', !list.length);
  $('#transfers-list').replaceChildren(...list.map((t) => {
    const pct = percent(t.sent, t.size);
    const row = el('div', { className: `transfer ${t.state}` },
      el('div', { className: 'transfer-name', textContent: `${t.dir === 'in' ? '↓' : '↑'} ${t.name}`, title: t.name }),
      el('div', { className: 'transfer-state', textContent: TRANSFER_STATES[t.state](t) + (['sending', 'receiving', 'saving'].includes(t.state) && t.size ? ` · ${pct}%` : '') }));
    if (['sending', 'receiving', 'asking'].includes(t.state)) {
      const bar = el('div', { className: 'transfer-bar' }, el('span'));
      bar.firstChild.style.width = `${pct}%`;
      row.append(bar);
      const cancel = el('button', { className: 'secondary small', textContent: 'Cancel' });
      cancel.addEventListener('click', () => window.moonshine.files.cancel(t.id));
      row.append(cancel);
    } else if (t.state === 'done' && t.path) {
      const show = el('button', { className: 'secondary small', textContent: 'Show' });
      show.addEventListener('click', () => window.moonshine.files.show(t.id));
      row.append(show);
    }
    return row;
  }));
}
let transfersQueued = false;
window.moonshine.files.onChanged(() => {
  // progress comes in fast: redraw at most every 200 ms
  if (transfersQueued) return;
  transfersQueued = true;
  setTimeout(() => { transfersQueued = false; renderTransfers(); }, 200);
});
$('#transfers-clear').addEventListener('click', () => window.moonshine.files.clear());

$('#refresh-apps').addEventListener('click', (e) => busy(e.target, 'Refreshing…', async () => {
  const h = currentHost;
  h.apps = await connect.apps(h);
  if (currentHost === h) renderApps(h);
}));
$('#quit-app').addEventListener('click', (e) => busy(e.target, 'Closing…', async () => {
  if (await connect.quitApp(currentHost)) {
    currentHost.busy = false;
    $('#quit-app').classList.add('hidden');
    toast('Closed the running game.');
  } else {
    toast('Couldn’t close the game. Only the PC that started it can close it.');
  }
}));

// ---- Streaming -----------------------------------------------------------------

connect.onStreamState((state) => {
  $('#stream-overlay').classList.toggle('hidden', !state.active);
  $('#stream-label').textContent = state.reconnecting ? 'Reconnecting' : 'Streaming';
  $('#stream-hint').textContent = state.reconnecting
    ? `The connection dropped. Getting it back and picking up where you left off (try ${state.attempt} of ${state.attempts})…`
    : 'You can keep using Moonshine while it runs. Ctrl+Alt+Shift+Q ends it.';
  $('#end-stream').textContent = state.reconnecting ? 'Stop reconnecting' : 'End stream';
  $('#stream-overlay').classList.toggle('reconnecting', Boolean(state.reconnecting));
  if (state.active) {
    $('#stream-title').textContent = `${state.app} on ${state.host}`;
    streamVolumeKey = state.volumeKey || '';
    showVolume('#stream-volume', state.volume || 1);
  }
  if (state.error) toast(state.error);
  if (!state.active) loadHosts();
});
$('#end-stream').addEventListener('click', () => connect.endStream());

// ---- Friends ---------------------------------------------------------------------

let friendsTimer = null;
let friendsFullAt = 0;

/** "dark@github" -> "dark" */
function personName(user) {
  return (user || '').replace(/@.*$/, '') || user;
}

/**
 * A round picture: the first letter on a colour from `seed`. `photo` ({ user, version }) swaps in that
 * person's profile picture (from their Discord sign-in) once it has loaded; without one, the letter stays.
 */
function avatarFor(seed, text, photo = null, status = '', dotted = false) {
  const hue = [...seed].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 360, 7);
  const a = el('div', { className: 'avatar', textContent: (text.trim()[0] || '?').toUpperCase() });
  a.style.background = `linear-gradient(135deg, hsl(${hue} 70% 55%), hsl(${(hue + 40) % 360} 75% 35%))`;
  if (status) { // a ring: green online, red do not disturb, dotted when only on a phone, grey offline, red do not disturb
    a.classList.add('ring', `ring-${status}`);
    if (dotted) a.classList.add('ring-dotted'); // online on a phone only
    a.title = status === 'dnd' ? (dotted ? 'Do not disturb on their phone' : 'Do not disturb') : status === 'online' ? (dotted ? 'Online on their phone' : 'Online') : 'Offline';
  }
  if (photo) {
    const load = (triesLeft) => window.moonshine.friends.avatar(photo.user, photo.version).then((url) => {
      if (url) {
        a.textContent = '';
        a.style.background = `center / cover no-repeat url(${url})`;
      } else if (triesLeft > 0) {
        setTimeout(() => { if (a.isConnected) load(triesLeft - 1); }, 65000); // maybe the network wasn't up yet
      }
    }).catch(() => { /* the letter stays */ });
    load(3);
  }
  return a;
}

/** "Desktop" reads better as what it is. */
function gameLabel(game) {
  return /^desktop$/i.test(game) ? 'the desktop' : game;
}

/** "0.10.0" vs "0.9.2"; '' (a Moonshine too old to say) is older than everything. */
function compareVersions(a, b) {
  const p = (v) => String(v || '0').split('-')[0].split('.').map((n) => parseInt(n, 10) || 0);
  const x = p(a); const y = p(b);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
}

/** A badge when a friend's online PCs run an older or newer Moonshine than this one. */
function versionBadge(list, mine) {
  const versions = list.filter((p) => p.account && p.online).map((p) => p.version || '');
  if (!versions.length || !mine) return null;
  const oldest = versions.reduce((a, b) => (compareVersions(a, b) <= 0 ? a : b));
  if (compareVersions(oldest, mine) < 0) {
    const badge = el('span', { className: 'version-badge', textContent: 'Older Moonshine' });
    badge.title = `Their Moonshine is ${oldest || 'older than 0.3.0'} and yours is ${mine}. Messages, live updates and what they’re playing need the newest version on both PCs. Ask them to update: Moonshine updates itself from its sidebar.`;
    return badge;
  }
  if (versions.every((v) => compareVersions(v, mine) > 0)) {
    const newest = versions.reduce((a, b) => (compareVersions(a, b) >= 0 ? a : b));
    const badge = el('span', { className: 'version-badge newer', textContent: 'Update yours' });
    badge.title = `They have Moonshine ${newest}; you have ${mine}. Click to check for the update.`;
    badge.addEventListener('click', () => { selectTab('settings'); checkForUpdates(); });
    return badge;
  }
  return null;
}

function friendPcStatus(pc) {
  if (pc.guest) return { dot: 'online', text: `Invited${pc.hostUser ? ` by ${pc.hostUser}` : ''} · you can play on this PC until you leave`, title: 'This PC was shared with you by an invite link. It ends when you leave or they end it.' };
  if (!pc.online) return pc.account && !pc.everPaired
    ? { dot: '', text: 'Offline · pairs by itself once it’s on', title: 'Moonshine pairs with a friend’s PC automatically the first time it sees it online. Nobody has to type a PIN.' }
    : { dot: '', text: 'Offline' };
  if (pc.account && !pc.reachable && !pc.canConnectDirectly) return { dot: 'busy', text: 'Online · can’t reach it from here yet', title: 'Their PC is on, but this PC has no way to reach it: no shared network, and their Moonshine can’t take direct connections right now (both PCs need the latest Moonshine, open and signed in).' };
  const game = pc.game ? ` · ${gameLabel(pc.game)}` : '';
  if (pc.guests > 0) return { dot: 'hosting', text: `Hosting · ${pc.guests} connected${game}` };
  if (pc.busy) return { dot: 'busy', text: `In a game${game}` };
  return { dot: 'online', text: 'Free' };
}

/** A PC's name in the list; clicking it opens the PC's page (games, rename, remove). */
/** A PC's name is only a label: Connect is what opens it. */
function friendPcName(pc) {
  return el('div', { className: 'friend-pc-name static', textContent: pc.name || pc.address });
}

/** A phone or a TV with Moonshine (Android) in a person's device list: drop files on it, or use Send file. */
function friendDeviceRow(target) {
  const pick = el('input', { type: 'file', multiple: true, className: 'hidden' });
  pick.addEventListener('change', () => {
    const paths = window.moonshine.files.pathsOf(pick.files);
    pick.value = '';
    if (paths.length) target.sendPaths(paths);
  });
  const send = el('button', { className: 'secondary', textContent: 'Send file', title: `Send a file to ${target.name}. They get to say yes or no first.` });
  send.addEventListener('click', () => pick.click());
  const row = el('div', { className: 'friend-pc' },
    el('span', { className: target.offline ? 'dot' : 'dot online' }),
    el('div', { className: 'friend-pc-text' },
      el('div', { className: 'friend-pc-name static', textContent: target.name }),
      el('div', { className: 'friend-pc-status', textContent: target.offline ? `${target.kind}, Moonshine is closed` : `${target.kind} with Moonshine` })),
    ...(target.offline ? [] : [send, pick]));
  if (!target.offline) acceptDrops(row, () => target);
  return dotByName(row);
}

/** The online dot sits right before the PC's name (the name is centred above the buttons). */
function dotByName(row) {
  const dot = row.querySelector(':scope > .dot');
  const name = row.querySelector('.friend-pc-name');
  if (dot && name) name.prepend(dot);
  return row;
}

const friendPcRow = (pc) => dotByName(buildFriendPcRow(pc));
function buildFriendPcRow(pc) {
  const status = friendPcStatus(pc);
  const row = el('div', { className: 'friend-pc' },
    el('span', { className: `dot ${status.dot}` }),
    el('div', { className: 'friend-pc-text' },
      friendPcName(pc),
      el('div', { className: 'friend-pc-status', textContent: status.text, title: status.title || '' })));
  if (!pc.online && pc.canWake) {
    // Seen on this PC's own network before: a wake-on-LAN signal can start it
    const wake = el('button', { className: 'secondary', textContent: 'Wake' });
    wake.title = `Send a wake signal to ${pc.name}. It has to be asleep or off on this network, with wake-on-LAN turned on.`;
    wake.addEventListener('click', () => busy(wake, 'Waking…', async () => {
      await window.moonshine.wakePc(pc.uuid);
      toast(`Wake signal sent to ${pc.name}. It can take a minute to start.`);
    }));
    row.append(wake);
  }
  if (!pc.online || (pc.account && !pc.reachable && !pc.canConnectDirectly)) return row;
  // Use the full host from the Connect list, so pairing and the game list work as they do there
  const host = () => hostsCache.find((h) => h.uuid === pc.uuid) || { ...pc, apps: [], tailnetUser: pc.user };
  // A PC already paired takes files at once. One reached over the internet has no connection until Connect opens it,
  // so a drop opens it first.
  acceptDrops(row, () => {
    const h = host();
    if (canSendTo(h)) return { ...h, name: pc.name || h.name };
    if (!(pc.account && (pc.direct || !pc.reachable) && (pc.paired || pc.everPaired)) || pc.pairing) return null;
    return {
      name: pc.name,
      sendPaths: (paths) => window.moonshine.friends.connect(pc.uuid)
        .then((c) => (c.paired ? window.moonshine.files.send(sendTarget(c), paths) : toast(`Pair with ${pc.name} first (press Pair).`)))
        .catch((err) => toast(errorText(err))),
    };
  });
  const appsButton = () => {
    const b = iconButton('apps', 'View apps');
    b.classList.remove('secondary');
    return b;
  };
  let button;
  let play = null; // starts the whole screen at once, with no app list in between
  const playButton = (start) => {
    const b = iconButton('play', `Stream ${pc.name}’s whole screen now`, async () => {
      b.disabled = true;
      try { await start(); } catch (err) { toast(errorText(err)); } finally { b.disabled = false; }
    });
    b.classList.remove('secondary');
    return b;
  };
  if (pc.pairing) {
    // Pairing by itself in the background (main.js autoPairFriends)
    button = el('button', { className: 'secondary', textContent: 'Pairing…', disabled: true });
    button.title = 'Pairing with your friend’s PC. Nobody has to do anything.';
  } else if (pc.account && (pc.direct || !pc.reachable)) {
    // No shared network: connect straight through both routers (opens the connection if needed)
    const paired = pc.paired || (!pc.reachable && pc.everPaired);
    button = paired ? appsButton() : el('button', { className: 'secondary', textContent: 'Pair' });
    button.title = paired ? 'View apps' : 'Connects directly over the internet, no port forwarding needed';
    if (paired && noGamesPcs().has(pc.uuid)) button.classList.add('hidden');
    if (paired) {
      play = playButton(async () => {
        const h = await window.moonshine.friends.connect(pc.uuid);
        friendsFullAt = 0;
        learnGames(h);
        if (!h.paired) return pairHost(h);
        connect.stream({ uuid: h.uuid, name: h.name, address: h.address }, 'Desktop');
      });
    }
    button.addEventListener('click', () => busy(button, 'Connecting…', async () => {
      const h = await window.moonshine.friends.connect(pc.uuid);
      friendsFullAt = 0;
      if (h.paired) {
        openHost(h);
      } else {
        pairHost(h);
      }
    }));
  } else if (pc.paired) {
    button = appsButton();
    if (noGamesPcs().has(pc.uuid)) button.classList.add('hidden');
    button.addEventListener('click', () => openHost(host()));
    play = playButton(async () => {
      const h = host();
      learnGames(h);
      connect.stream({ uuid: h.uuid, name: h.name, address: h.address }, 'Desktop');
    });
  } else {
    button = el('button', { className: 'secondary', textContent: 'Pair' });
    if (pc.moonshine) button.title = pc.account ? 'Pairing by itself didn’t work. Try again now.' : 'Their Moonshine asks them to accept.';
    button.addEventListener('click', () => pairHost(host()));
  }
  // A friend's PC: invite through the friends service (any connection). Another PC: only by its address.
  const canInvite = pc.user && pc.account ? pc.online : pc.reachable && !pc.direct;
  if (pc.moonshine && pc.mine === false && !pc.guest && canInvite) {
    const inviteButton = el('button', { className: 'secondary invite', textContent: 'Invite' });
    inviteButton.title = `Ask ${pc.user || pc.name} to join a stream on this PC`;
    inviteButton.addEventListener('click', () => busy(inviteButton, 'Inviting…', async () => {
      // A friend with an account can be shown just one window instead of the whole PC
      let hwnd = 0;
      if (pc.account && pc.user) {
        const windows = await window.moonshine.windows.list().catch(() => []);
        if (windows.length) hwnd = await pickInviteWindow(pc.name);
        if (hwnd === null) return;
      }
      const { app } = await window.moonshine.friends.invite({ name: pc.name, address: pc.address, user: pc.account ? pc.user : '', direct: pc.direct }, hwnd);
      toast(`Invited ${pc.name} to ${app}. They get a popup in Moonshine.`);
    }));
    row.append(inviteButton);
  }
  row.append(button);
  if (play && !pc.guest) row.append(play); // a guest invite is for one app, not the screen
  if (pc.guest) {
    const leave = el('button', { className: 'secondary', textContent: 'Leave' });
    leave.title = 'Give up this invite. The link can’t be used again.';
    leave.addEventListener('click', async () => {
      if (!(await askConfirm(`Leave ${pc.name}? The invite link won’t work again.`, 'Leave'))) return;
      busy(leave, 'Leaving…', async () => {
        await window.moonshine.invites.leave();
        friendsFullAt = 0;
        await loadFriends();
      });
    });
    row.append(leave);
  }
  return row;
}

// The Friends tab refreshes every few seconds; parts are only rebuilt when what they show changed,
// so typing isn't wiped and cards don't replay their entrance animation.
let accountView = '';
let requestsView = '';
let friendsView = '';

/** Mark nodes that were already on screen last time, so only new ones animate in. */
function settle(node, wasShown) {
  if (wasShown) node.style.animation = 'none';
  return node;
}

function renderAccount(service) {
  const box = $('#friend-account');
  const requests = $('#friend-requests');
  box.classList.toggle('hidden', !service || !service.configured);
  if (!service || !service.configured) {
    renderRequests(requests, { requests: [] });
    accountView = requestsView = '';
    return;
  }
  const view = !service.signedIn ? 'out' : !service.username ? 'pick' : `in:${service.username}:${service.avatar || ''}`;
  const hint = box.querySelector('.account-hint.live');
  if (view === accountView) {
    // Same view: only refresh the status line
    if (hint) hint.textContent = service.error ? `Can’t reach Moonshine’s friends service right now (${service.error}).` : 'Friends add you by this username.';
  } else {
    accountView = view;
    buildAccount(box, service, view);
  }
  renderRequests(requests, service);
}

function buildAccount(box, service, view) {
  if (view === 'out') {
    const signIn = el('button', { textContent: 'Sign in with Discord' });
    signIn.addEventListener('click', () => busy(signIn, 'Waiting for Discord…', async () => {
      const res = await window.moonshine.account.signIn();
      toast(res.username ? `Signed in as ${res.username}.` : 'Signed in. Now pick a username.');
      friendsFullAt = 0;
      await loadFriends();
    }));
    box.replaceChildren(
      el('div', { className: 'account-text' },
        el('div', { className: 'account-title', textContent: 'Add friends by username' }),
        el('div', { className: 'account-hint', textContent: 'Sign in with Discord to get a Moonshine username. Discord only tells Moonshine who you are, so you can get your username back on another PC.' })),
      signIn);
    return;
  }

  if (view === 'pick') {
    const input = el('input', { placeholder: 'Pick a username', maxLength: 20, className: 'account-input' });
    const save = el('button', { textContent: 'Save' });
    const submit = () => busy(save, 'Saving…', async () => {
      const name = await window.moonshine.account.setUsername(input.value.trim());
      toast(`You’re ${name} on Moonshine.`);
      await loadFriends();
    });
    save.addEventListener('click', submit);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
    box.replaceChildren(
      el('div', { className: 'account-text' },
        el('div', { className: 'account-title', textContent: 'Pick your username' }),
        el('div', { className: 'account-hint', textContent: 'Friends add you with it. 3–20 letters, numbers, dots, dashes or underscores.' })),
      el('div', { className: 'account-row' }, input, save));
    return;
  }

  const input = el('input', { placeholder: 'Friend’s username', maxLength: 20, className: 'account-input' });
  const add = el('button', { textContent: 'Add friend' });
  const submit = () => busy(add, 'Sending…', async () => {
    const name = input.value.trim();
    if (!name) throw new Error('Type their username first.');
    const res = await window.moonshine.account.request(name);
    toast(res.status === 'accepted' ? `You and ${name} are now friends.` : `Friend request sent to ${name}.`);
    input.value = '';
    await loadFriends();
  });
  add.addEventListener('click', submit);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
  const signOut = el('button', { className: 'link-button neutral', textContent: 'Sign out' });
  signOut.addEventListener('click', () => busy(signOut, 'Signing out…', async () => {
    await window.moonshine.account.signOut();
    await loadFriends();
  }));
  const copyInvite = el('button', { className: 'secondary', textContent: 'Copy invite link' });
  copyInvite.title = 'Copies a link that lets one person stream from this PC. It works once, and for an hour if nobody opens it.';
  copyInvite.addEventListener('click', () => busy(copyInvite, 'Copying…', async () => {
    await window.moonshine.invites.create();
    toast('Invite link copied. Send it to one person: it works once.');
  }));
  box.replaceChildren(
    avatarFor(service.username, service.username, service.avatar ? { user: service.username, version: service.avatar } : null),
    el('div', { className: 'account-text' },
      el('div', { className: 'account-title' }, 'You’re ', el('span', { className: 'account-name', textContent: service.username })),
      el('div', { className: 'account-hint live', textContent: service.error ? `Can’t reach Moonshine’s friends service right now (${service.error}).` : 'Friends add you by this username.' })),
    el('div', { className: 'account-row' }, input, add, copyInvite, signOut));
}

function renderRequests(requests, service) {
  const list = (service.signedIn && service.username && service.requests) || [];
  const view = JSON.stringify(list.map((r) => [r.username, r.status]));
  if (view === requestsView) return;
  const shown = new Set(requestsView ? JSON.parse(requestsView).map((r) => r.join('|')) : []);
  requestsView = view;
  // The Requests button on the Friends tab shows how many wait for an answer; the list is in its dialog
  const incoming = list.filter((r) => r.status === 'incoming').length;
  $('#requests-btn').classList.toggle('hidden', !list.length);
  $('#requests-count').textContent = incoming || '';
  $('#requests-count').classList.toggle('hidden', !incoming);
  if (!list.length) $('#requests-dialog').classList.add('hidden');
  if (list.length) {
    requests.replaceChildren(...list.map((r) => {
      const row = el('div', { className: 'friend-request' }, avatarFor(r.username, r.username),
        el('div', { className: 'friend-request-text' },
          el('div', { className: 'friend-name', textContent: r.username }),
          el('div', { className: 'friend-summary', textContent: r.status === 'incoming' ? 'Wants to be friends' : 'Waiting for them to accept' })));
      if (r.status === 'incoming') {
        const accept = el('button', { textContent: 'Accept' });
        const decline = el('button', { className: 'secondary', textContent: 'Decline' });
        accept.addEventListener('click', () => busy(accept, 'Accepting…', async () => {
          await window.moonshine.account.respond(r.username, true);
          toast(`You and ${r.username} are now friends.`);
          await loadFriends();
        }));
        decline.addEventListener('click', () => busy(decline, 'Declining…', async () => {
          await window.moonshine.account.respond(r.username, false);
          await loadFriends();
        }));
        row.append(accept, decline);
      } else {
        const cancel = el('button', { className: 'secondary', textContent: 'Cancel' });
        cancel.addEventListener('click', () => busy(cancel, 'Cancelling…', async () => {
          await window.moonshine.account.remove(r.username);
          await loadFriends();
        }));
        row.append(cancel);
      }
      return settle(row, shown.has(`${r.username}|${r.status}`));
    }));
  } else {
    requests.replaceChildren();
  }
}

/** What an invite link in the list says. */
function inviteRow(inv) {
  const mins = Math.max(1, Math.round((inv.expires - Date.now()) / 60000));
  const text = inv.status === 'open' ? `Link ready · unused · runs out in ${mins} min`
    : inv.streaming ? `${inv.guest || 'A guest'} is connected` : `${inv.guest || 'A guest'} joined · waiting for them to stream`;
  const row = el('div', { className: 'friend-pc invite-row' },
    el('span', { className: `dot ${inv.status === 'open' ? 'busy' : 'hosting'}` }),
    el('div', { className: 'friend-pc-text' },
      el('div', { className: 'friend-pc-name', textContent: inv.status === 'open' ? 'Invite link' : 'Invite link in use' }),
      el('div', { className: 'friend-pc-status', textContent: text })));
  if (inv.status === 'open') {
    const copy = el('button', { className: 'secondary', textContent: 'Copy' });
    copy.addEventListener('click', () => busy(copy, 'Copying…', async () => {
      await window.moonshine.invites.copy(inv.id);
      toast('Invite link copied.');
    }));
    row.append(copy);
  }
  const end = el('button', { className: 'secondary', textContent: inv.status === 'open' ? 'Revoke' : 'End' });
  end.title = inv.status === 'open' ? 'The link stops working' : 'Disconnect them and end the invite';
  end.addEventListener('click', () => busy(end, '…', () => window.moonshine.invites.revoke(inv.id)));
  row.append(end);
  return row;
}

let inviteLinksView = '';
/** Invite links that are out or in use (open ones can be revoked, used ones can be ended). Nothing shows without any. */
function renderInviteLinks(invites, signedIn) {
  const box = $('#invite-links');
  const list = signedIn ? invites : [];
  const view = JSON.stringify(list);
  if (view === inviteLinksView) return;
  inviteLinksView = view;
  box.classList.toggle('hidden', !list.length);
  box.replaceChildren(...(list.length ? [el('div', { className: 'account-title', textContent: 'Invite links' }), ...list.map(inviteRow)] : []));
}

/** An online friend with no PC hosting: which of their devices is on. */
function notHostingLabel(account) {
  if (account.dnd) return 'Do not disturb';
  const kinds = new Set((account.phones || []).map((p) => (p.kind === 'tv' ? 'TV' : 'mobile')));
  return kinds.size ? `Online (${['mobile', 'TV'].filter((k) => kinds.has(k)).join('+')})` : 'Online (not hosting)';
}

function renderFriends({ me, tailscale, pcs, alerts, shareGame, discordStatus, version, service, self, invites = [] }) {
  showGate(service, pcs.some((p) => p.guest));
  renderAccount(service);
  renderInviteLinks(invites, Boolean(service && service.signedIn));
  $('#friend-alerts').checked = Boolean(alerts);
  $('#share-game').checked = shareGame !== false;
  $('#discord-status').checked = discordStatus !== false;
  lastFriendsService = service;
  for (const pc of pcs) pc.mine = pc.own || (Boolean(me) && pc.user === me); // friends' PCs and other PCs can be invited
  const box = $('#friends');
  // Nothing changed since the last refresh: leave the cards alone (no flicker, buttons keep their state)
  const view = JSON.stringify([me, tailscale, pcs, service && service.signedIn, service && service.username, service && service.avatar,
    ((service && service.friends) || []).map((f) => [f.username, f.online, f.dnd, f.nickname, f.unread, f.avatar, f.phones]), service && service.myPhones, version]);
  if (view === friendsView && box.children.length) return;
  friendsView = view;
  const shownBefore = new Set([...box.querySelectorAll('.friend[data-key]')].map((n) => n.dataset.key));
  const myPhones = (service && service.myPhones) || [];
  if (!pcs.length && !myPhones.length && !(service && service.friends.length)) {
    box.replaceChildren(el('div', { className: 'empty', textContent: service && service.signedIn && service.username
      ? 'No friends yet. Add someone by their username above.'
      : 'Sign in to Moonshine to see your friends here.' }));
    return;
  }
  // One card per person: friends first (online ones on top), then your own PCs, then other PCs
  const groups = new Map();
  for (const f of (service && service.friends) || []) groups.set(f.username, []);
  for (const pc of pcs) {
    const key = pc.guest ? 'invite' : pc.own ? 'me' : !pc.user ? 'other' : pc.user === me ? 'me' : pc.user;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(pc);
  }
  // Your own phone or TV gets its card (to send it files) even when this is your only PC
  if (myPhones.length && !groups.has('me')) groups.set('me', []);
  const rank = (key, list) => (key === 'invite' ? -1 : key === 'me' ? 2 : key === 'other' ? 3 : list.some((p) => p.online) || (service && service.friends || []).some((f) => f.username === key && f.online) ? 0 : 1);
  const ordered = [...groups].sort(([a, la], [b, lb]) => (rank(a, la) - rank(b, lb)) || a.localeCompare(b));
  box.replaceChildren(...ordered.map(([key, list]) => {
    list.sort((a, b) => (b.online - a.online) || (a.name || '').localeCompare(b.name || ''));
    const account = (service && service.friends || []).find((f) => f.username === key);
    const isAccount = Boolean(account);
    const title = key === 'invite' ? 'Invited' : key === 'me' ? (list.length ? 'Your PCs' : 'Your devices') : key === 'other' ? 'Other PCs' : (account && account.nickname) || personName(key);
    const online = list.some((p) => p.online);
    const playing = list.find((p) => p.online && p.game);
    const summary = key === 'invite' ? 'You’re a guest on this PC' : key === 'me' && !list.length ? 'Your phone or TV: drop files here to send them'
      : key === 'me' || key === 'other'
      ? `${list.filter((p) => p.online).length} of ${list.length} online`
      : !online ? (account && account.online ? notHostingLabel(account) : 'Offline')
      : playing ? `Playing ${gameLabel(playing.game)}`
      : list.some((p) => p.guests > 0) ? 'Hosting' : list.some((p) => p.busy) ? 'In a game' : 'Online';
    const name = el('div', { className: 'friend-name', textContent: title });
    if (account && account.nickname) name.append(el('span', { className: 'friend-handle', textContent: key }));
    const badge = isAccount ? versionBadge(list, version) : null;
    if (badge) name.append(badge);
    const photo = isAccount && account.avatar ? { user: key, version: account.avatar }
      : key === 'me' && service && service.avatar ? { user: service.username, version: service.avatar } : null;
    const head = el('div', { className: 'friend-head' },
      avatarFor(key, title, photo, isAccount ? (account.dnd && account.online ? 'dnd' : account.online ? 'online' : 'offline') : '', isAccount && Boolean(account.mobileOnly)),
      el('div', { className: 'friend-head-text' },
        name,
        el('div', { className: 'friend-summary', textContent: list.length || !isAccount ? summary : (account.online ? notHostingLabel(account) : 'Offline'), title: key.includes('@') ? key : '' })));
    const actions = el('div', { className: 'friend-actions' });
    if (isAccount) {
      // Call and Message are small buttons beside the name; the rest wrap on their own row below
      const message = iconButton('message', `Send ${title} a quick message`, () => openChat(key));
      message.classList.add('message-button');
      if (account.unread) message.append(el('span', { className: 'unread-count', textContent: String(account.unread) }));
      const callButton = window.callUi && window.callUi.friendButton(account, title);
      head.append(el('div', { className: 'friend-head-buttons' }, ...(callButton ? [callButton] : []), message,
        iconButton('gear', `What ${title} can do on this PC, and their devices`, () => openClientsDialog(key, title, list))));
      const nick = el('button', { className: 'link-button neutral', textContent: 'Nickname' });
      nick.title = 'A name only you see for this friend';
      nick.addEventListener('click', () => openNickname(key, account.nickname || ''));
      const profile = el('button', { className: 'link-button neutral', textContent: 'Profile' });
      profile.title = `What ${title} plays`;
      profile.addEventListener('click', () => openProfile(key, title, photo));
      actions.append(nick, profile);
      const remove = el('button', { className: 'link-button remove', textContent: 'Remove' });
      remove.title = `Stop being friends with ${key}`;
      remove.addEventListener('click', async () => {
        if (!(await askConfirm(`Are you sure you want to remove ${key} from your friends list?`, 'Remove'))) return;
        busy(remove, 'Removing…', async () => {
          await window.moonshine.account.remove(key);
          await loadFriends();
        });
      });
      actions.append(remove);
    }
    // A phone with Moonshine (Android) can be sent files too: drop them on the card, or use the button
    const phones = key === 'me' ? (service && service.myPhones) || [] : isAccount ? account.phones || [] : [];
    // A phone or a TV with Moonshine (Android): drop files on the card, or use its button
    const phoneTargets = phones.map((p) => {
      const kind = p.kind === 'tv' ? 'TV' : 'Phone';
      const name = p.name || (key === 'me' ? `Your ${kind.toLowerCase()}` : `${title}’s ${kind.toLowerCase()}`); // each device by its own name
      return { kind, name, offline: Boolean(p.offline), sendPaths: (paths) => window.moonshine.files.sendToPhone(key, p.device, name, paths).catch((err) => toast(err.message)) };
    });
    const phoneTarget = phoneTargets[0] || null;
    // Every device the person has shows in one list: PCs first, then phones and TVs
    const rows = [...list.map(friendPcRow), ...phoneTargets.map(friendDeviceRow)];
    const card = el('div', { className: `friend${online || (account && account.online) ? '' : ' away'}${key === 'me' ? ' mine' : ''}` },
      head,
      ...(actions.children.length ? [actions] : []),
      rows.length
        ? el('div', { className: 'friend-pcs' }, ...rows)
        : el('div', { className: 'friend-summary', textContent: 'No devices with Moonshine open yet.' }));
    card.dataset.key = key;
    if (phoneTarget) acceptDrops(card, () => phoneTarget);
    return settle(card, shownBefore.has(key));
  }));
}

/** Show the Friends tab. A full search for PCs now and then; quick status checks every few seconds. */
async function loadFriends(first = false, manual = false) {
  clearTimeout(friendsTimer);
  if (!$('#tab-friends').classList.contains('active')) return;
  const box = $('#friends');
  if (first && !box.children.length) box.replaceChildren(el('div', { className: 'empty', textContent: 'Looking for friends…' }));
  const full = Date.now() - friendsFullAt > 60000;
  try {
    if (document.visibilityState === 'visible') {
      const res = await window.moonshine.friends.status(full, manual);
      if (full) friendsFullAt = Date.now();
      renderFriends(res);
      if (chatWith) showChatStatus();
    }
  } catch (err) {
    if (first) toast(errorText(err));
    if (!gateKnown) $('#gate').classList.add('hidden'); // can't tell yet: don't lock the app
  }
  friendsTimer = setTimeout(loadFriends, 5000);
}

window.moonshine.invites.onChanged(() => { friendsView = ''; loadFriends(); });
$('#friend-alerts').addEventListener('change', (e) => window.moonshine.friends.setAlerts(e.target.checked));
$('#share-game').addEventListener('change', (e) => window.moonshine.friends.setShareGame(e.target.checked));
$('#discord-status').addEventListener('change', (e) => window.moonshine.friends.setDiscordStatus(e.target.checked));
$('#dnd').addEventListener('change', async (e) => {
  await window.moonshine.dnd.set(e.target.checked);
  toast(e.target.checked ? 'Do not disturb is on: no notifications, invites get “not now”, and nobody new can stream from this PC (people already in, and people you invite, still can).' : 'Do not disturb is off.');
});
const showDnd = (d) => { $('#dnd').checked = Boolean(d && d.on); };
window.moonshine.dnd.onChange(showDnd);
window.moonshine.dnd.get().then(showDnd);

// ---- Quick messages ------------------------------------------------------------------------

const QUICK_MESSAGES = ['Want to play?', 'Join me!', 'On my way', 'Give me 5 minutes', 'Can’t right now', 'GG!'];
let lastFriendsService = null;
let chatWith = '';

function chatFriend() {
  return ((lastFriendsService && lastFriendsService.friends) || []).find((f) => f.username === chatWith);
}

function chatTime(at) {
  const d = new Date(at);
  const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function chatBubble(m) {
  return el('div', { className: `chat-msg${m.mine ? ' mine' : ''}` }, m.text, el('time', { textContent: chatTime(m.at) }));
}

function showChatStatus() {
  const f = chatFriend();
  $('#chat-status').textContent = f && f.online ? 'Online · messages arrive at once' : 'Offline · they’ll get your messages when they’re back';
}

async function openChat(username) {
  chatWith = username;
  const f = chatFriend();
  $('#chat-title').textContent = (f && f.nickname) || username;
  const log = $('#chat-log');
  const history = await window.moonshine.friends.messages(username);
  log.replaceChildren(...(history.length ? history.map(chatBubble) : [el('div', { className: 'chat-empty', textContent: 'No messages yet. Say hi, or pick a quick message below.' })]));
  $('#chat-quick').replaceChildren(...QUICK_MESSAGES.map((text) => {
    const b = el('button', { type: 'button', className: 'secondary', textContent: text });
    b.addEventListener('click', () => sendChat(text, b));
    return b;
  }));
  showChatStatus();
  $('#chat-dialog').classList.remove('hidden');
  log.scrollTop = log.scrollHeight;
  $('#chat-input').focus();
  window.moonshine.friends.chatOpen(username);
  friendsView = ''; // its unread count is gone now
  loadFriends();
}

function closeChat() {
  $('#chat-dialog').classList.add('hidden');
  chatWith = '';
  window.moonshine.friends.chatOpen('');
}

function appendChat(entry) {
  const log = $('#chat-log');
  log.querySelector('.chat-empty')?.remove();
  log.append(chatBubble(entry));
  log.scrollTop = log.scrollHeight;
}

function sendChat(text, button) {
  return busy(button, 'Sending…', async () => {
    const entry = await window.moonshine.friends.sendMessage(chatWith, text);
    appendChat(entry);
    return true;
  }).finally(showChatStatus);
}

$('#chat-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = $('#chat-input');
  const text = input.value.trim();
  if (!text || !chatWith) return;
  sendChat(text, $('#chat-submit')).then((sent) => { if (sent) input.value = ''; input.focus(); });
});
$('#chat-close').addEventListener('click', closeChat);
$('#chat-dialog').addEventListener('click', (e) => { if (e.target.id === 'chat-dialog') closeChat(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && chatWith) closeChat(); });

window.moonshine.friends.onMessage(({ username, entry, looking }) => {
  if (username === chatWith && !$('#chat-dialog').classList.contains('hidden')) {
    appendChat(entry);
    if (!looking) window.moonshine.friends.messages(username); // read it: clears the unread count
  } else {
    const f = ((lastFriendsService && lastFriendsService.friends) || []).find((x) => x.username === username);
    toast(`${(f && f.nickname) || username}: ${entry.text}`);
  }
  friendsView = '';
  loadFriends();
});
window.moonshine.friends.onOpenChat((username) => { selectTab('friends'); openChat(username); });

// ---- Nicknames: a name only you see for a friend ---------------------------------------------

let nicknameFor = '';
function openNickname(username, current) {
  nicknameFor = username;
  $('#nick-hint').textContent = `Only you see it. Leave it empty to show ${username} again.`;
  $('#nick-input').value = current;
  $('#nick-dialog').classList.remove('hidden');
  $('#nick-input').focus();
  $('#nick-input').select();
}
$('#nick-cancel').addEventListener('click', () => $('#nick-dialog').classList.add('hidden'));
$('#nick-form').addEventListener('submit', (e) => {
  e.preventDefault();
  busy($('#nick-save'), 'Saving…', async () => {
    await window.moonshine.friends.setNickname(nicknameFor, $('#nick-input').value.trim());
    $('#nick-dialog').classList.add('hidden');
    friendsView = '';
    await loadFriends(false, true);
  });
});
// ---- A friend's profile: what they play most and lately ---------------------------------------

async function openProfile(username, title, photo = null) {
  const head = el('div', { className: 'profile-head' }, avatarFor(username, title, photo),
    el('div', { className: 'profile-name', textContent: title }),
    ...(title !== username ? [el('div', { className: 'profile-handle', textContent: username })] : []));
  $('#profile-body').replaceChildren(head, el('p', { className: 'hint', textContent: 'Loading…' }));
  $('#profile-dialog').classList.remove('hidden');
  try {
    const { favourites, recent } = await window.moonshine.friends.profile(username);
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
    $('#profile-body').replaceChildren(head,
      el('div', { className: 'profile-stats' }, stat(total, 'Times played'), stat(most.length ? most[0][0] : '–', 'Favourite game')),
      section('Plays most', most.slice(0, 5), (r) => `${r.plays} ${r.plays === 1 ? 'time' : 'times'}`, true),
      section('Played lately', lately.slice(0, 5), (r) => ago(r.last), false),
      el('p', { className: 'profile-note', textContent: 'Shown only for games they share with friends.' }));
  } catch (err) {
    $('#profile-body').replaceChildren(head, el('p', { className: 'hint', textContent: errorText(err) }));
  }
}
$('#profile-close').addEventListener('click', () => $('#profile-dialog').classList.add('hidden'));

// The service said something changed (a friend came online, started streaming, sent a request...)
window.moonshine.friends.onChanged(() => loadFriends());
window.moonshine.onSelectTab((name) => selectTab(name));

$('#refresh-friends').addEventListener('click', (e) => busy(e.target, 'Refreshing…', async () => {
  friendsFullAt = 0;
  await loadFriends(false, true);
}));

// ---- Beta features ----------------------------------------------------------------

async function loadBeta() {
  const features = await window.moonshine.beta.list();
  $('#beta-list').replaceChildren(...features.map((f) => {
    const box = el('input', { type: 'checkbox', checked: f.on });
    box.addEventListener('change', async () => {
      try {
        await window.moonshine.beta.set(f.id, box.checked);
        toast(box.checked ? `${f.name} is on. It applies to your next stream.` : `${f.name} is off.`);
      } catch (err) {
        box.checked = !box.checked;
        toast(err.message);
      }
    });
    return el('div', { className: 'beta-item' },
      el('label', { className: 'check beta-name' }, box, el('span', { textContent: f.name }), el('span', { className: 'beta-pill', textContent: 'Beta' })),
      el('p', { className: 'hint', textContent: f.description }));
  }));
}

// ---- Stream settings -------------------------------------------------------------

const settingsForm = $('#settings-form');
let nativeResolution = '';

function updateBitrateLabel() {
  const mbps = Number(settingsForm.bitrateMbps.value);
  $('#bitrate-label').textContent = mbps ? `${mbps} Mbps` : 'Automatic';
  $('#opacity-label').textContent = `${settingsForm.overlayOpacity.value}%`;
}

// Which PC the settings below are for: '' is the defaults, otherwise a PC's key (uuid or address)
const PER_PC_FIELDS = ['resolution', 'fps', 'bitrateMbps', 'displayMode', 'videoCodec', 'audioConfig', 'hdr', 'virtualDisplay'];
let settingsPc = '';
let settingsPcNames = {}; // key -> name

async function fillPcPicker() {
  try { await loadHosts(); } catch { /* the saved ones below still show */ }
  const names = {};
  for (const h of hostsCache) names[h.uuid || h.address] = h.name;
  for (const o of await window.moonshine.settings.hostsWithOverrides()) names[o.key] ||= o.name;
  settingsPcNames = names;
  const picker = $('#settings-pc');
  picker.replaceChildren(el('option', { value: '', textContent: 'Everything (the defaults)' }));
  for (const [key, name] of Object.entries(names)) picker.append(el('option', { value: key, textContent: name }));
  if (settingsPc && !(settingsPc in names)) settingsPc = '';
  picker.value = settingsPc;
}

async function loadSettings() {
  const native = (await window.moonshine.settings.get()).nativeResolution;
  const { settings: s, overridden } = settingsPc
    ? await window.moonshine.settings.getForHost(settingsPc)
    : { settings: (await window.moonshine.settings.get()).settings, overridden: [] };
  nativeResolution = native;
  // For one PC, only the settings that make sense per PC can change; the rest stay with the defaults
  for (const field of settingsForm.elements) {
    if (!field.name) continue;
    field.disabled = Boolean(settingsPc) && !PER_PC_FIELDS.includes(field.name);
    field.closest('label')?.classList.toggle('inherited', Boolean(settingsPc) && PER_PC_FIELDS.includes(field.name) && !overridden.includes(field.name));
  }
  $('#settings-pc-reset').classList.toggle('hidden', !overridden.length);
  $('#settings-pc-hint').textContent = !settingsPc
    ? 'Every PC uses these unless you give it its own. Pick a PC to remember a resolution, frame rate or bitrate just for it.'
    : overridden.length
      ? `${settingsPcNames[settingsPc] || 'This PC'} has its own ${overridden.length === 1 ? 'setting' : `${overridden.length} settings`}. The rest follow the defaults.`
      : `${settingsPcNames[settingsPc] || 'This PC'} follows the defaults. Change something here to give it its own.`;
  $('#native-resolution').textContent = `This screen (${native})`;
  for (const [key, value] of Object.entries(s)) {
    const field = settingsForm.elements[key];
    if (!field) continue;
    if (field.type === 'checkbox') field.checked = value;
    else field.value = key === 'resolution' && value && value === native ? 'native' : String(value);
  }
  // A saved resolution that matches none of the presets (e.g. from another screen).
  if (settingsForm.resolution.value === '' && s.resolution) {
    settingsForm.resolution.append(el('option', { value: s.resolution, textContent: s.resolution }));
    settingsForm.resolution.value = s.resolution;
  }
  updateBitrateLabel();
}

settingsForm.addEventListener('input', updateBitrateLabel);
settingsForm.addEventListener('change', async (e) => {
  const s = {};
  for (const field of settingsForm.elements) {
    if (!field.name) continue;
    if (field.type === 'checkbox') s[field.name] = field.checked;
    else if (field.type === 'range') s[field.name] = Number(field.value);
    else s[field.name] = field.value === 'native' ? nativeResolution : field.value;
  }
  if (!settingsPc) { window.moonshine.settings.set(s); return; }
  // Only the setting just changed becomes this PC's own; the others keep following the defaults
  const name = e.target && e.target.name;
  if (!PER_PC_FIELDS.includes(name)) return;
  await window.moonshine.settings.setForHost(settingsPc, settingsPcNames[settingsPc] || '', { [name]: s[name] });
  await loadSettings();
});

$('#settings-pc').addEventListener('change', async (e) => {
  settingsPc = e.target.value;
  await loadSettings();
});
$('#settings-pc-reset').addEventListener('click', async () => {
  await window.moonshine.settings.resetForHost(settingsPc);
  await loadSettings();
  toast(`${settingsPcNames[settingsPc] || 'That PC'} now uses the defaults.`);
});

// ---- Host -------------------------------------------------------------------

let hostWokeAt = 0;
let serviceRunning = false; // the host program is up (it stays up while hosting is off)
let hostSnapshot = '';

/** Three dots that pulse one after the other, for a button that is busy. */
function dotsContent() {
  return [0, 1, 2].map((i) => { const d = el('span', { className: 'dot-anim', textContent: '.' }); d.style.animationDelay = `${i * 0.2}s`; return d; });
}

/** Refresh hosting status (guests, devices, audio, upload limit). With `statusOnly`, it is only redrawn when something changed. */
async function loadHost(statusOnly = false) {
  const s = await host.status();
  const snapshot = JSON.stringify([s.service, s.tailscale, s.tailscaleInstalled, s.loginNeeded, s.audio && [s.audio.mode, s.audio.app], s.paused, s.off, s.newDevicePerm]);
  if (statusOnly && snapshot === hostSnapshot) return;
  hostSnapshot = snapshot;
  if (s.service === 'running') loadBandwidth();

  serviceRunning = s.service === 'running';
  if (s.service === 'stopped' && Date.now() - hostWokeAt > 15000) { hostWokeAt = Date.now(); host.wake(); } // devices and apps need the host program, hosting or not
  $('#new-device-perm').value = s.newDevicePerm || 'controller';

  $('#login-panel').classList.toggle('hidden', !s.loginNeeded);
  $('#audio-panel').classList.toggle('hidden', !s.audio);
  $('#start-at-login').checked = s.startAtLogin;

  // Only when the saved setting changed, so the 3-second status refresh doesn't undo unsaved picks.
  const savedAudio = s.audio ? `${s.audio.mode}|${s.audio.app}` : '';
  if (s.audio && savedAudio !== audioSaved) {
    audioSaved = savedAudio;
    audioMode = s.audio.mode;
    audioApps = s.audio.app.split(/[,;|]/).map((a) => a.trim()).filter(Boolean);
    renderAudio();
    host.processes().then((names) => { runningApps = names; renderAudioSuggestions(); });
  }

  if (serviceRunning && !s.loginNeeded) loadClients();
  else {
    const why = serviceRunning ? 'Sign in in Settings > Hosting to see who is paired.' : 'Starting the host…';
    $('#clients').replaceChildren(el('div', { className: 'empty', textContent: why }));
    clientsSnapshot = null; // whatever shows up next repaints the list
  }
}

$('#new-device-perm').addEventListener('change', async (e) => {
  try {
    await host.setNewDevicePerm(e.target.value);
    toast({
      controller: 'Devices paired from now on can start apps and use a controller.',
      full: 'Devices paired from now on get full control.',
      watch: 'Devices paired from now on can only watch.',
    }[e.target.value]);
  } catch (err) {
    toast(errorText(err));
  }
});

// What a person may do on this PC (the host's permission bits, src/crypto.h in upstream/apollo). Seeing the app
// list, starting apps and joining a running stream are always allowed: "Ask before streaming" is the gate.
// Files have one option, "Bypass file restrictions"; everyone else is asked before a file is saved.
const PERMISSIONS = [
  { title: 'Input', items: [[1 << 12, 'Keyboard'], [1 << 11, 'Mouse'], [1 << 8, 'Controller'], [1 << 9, 'Touch'], [1 << 10, 'Pen']] },
  { title: 'Clipboard', items: [[1 << 17, 'Read this PC’s clipboard'], [1 << 16, 'Change this PC’s clipboard']] },
  { title: 'Commands', items: [[1 << 20, 'Run server commands']] },
];
const BYPASS_TIP = 'Allows anything file-related: no prompts when this person sends or receives files, and they can accept their own file offers.';
const openDevices = new Set(); // group keys whose settings are expanded

/** A person's devices are managed together: by account name, or on its own when a device has none. */
function groupClients(clients) {
  const groups = new Map();
  for (const c of clients) {
    const key = c.user ? c.user.toLowerCase() : c.uuid;
    if (!groups.has(key)) groups.set(key, { key, user: c.user || '', devices: [] });
    groups.get(key).devices.push(c);
  }
  return [...groups.values()];
}

/**
 * Save a change to every device of a person (`change(device)` gives that device's changes, or nothing to skip it)
 * and keep the copies in step; on failure, reload the true state.
 */
async function updateGroup(g, change, message) {
  try {
    for (const c of g.devices) {
      const changes = change(c);
      if (!changes) continue;
      await host.updateClient(c.uuid, changes);
      Object.assign(c, changes);
    }
    if (message) toast(message);
    return true;
  } catch (err) {
    toast(errorText(err));
    loadClients();
    return false;
  }
}

function groupDetails(g, person) {
  const first = g.devices[0];
  const own = g.devices.every((c) => c.own);
  // `some`: only part of the person's devices have it on. The box shows a dash, and a click sets it for all of them.
  const box = (checked, onChange, label, title, some = false) => {
    const input = el('input', { type: 'checkbox', checked });
    input.indeterminate = !checked && some;
    input.addEventListener('change', async () => { if (!(await onChange(input.checked))) input.checked = !input.checked; });
    const row = el('label', { className: 'check' }, input, label);
    row.title = title || (input.indeterminate ? 'On for some of their devices. Click to turn it on for all.' : '');
    return row;
  };
  // Devices limited to one app (a party or a shared window) keep their limits: only their "ask first" and app can change
  const free = (c) => !c.only_app;
  const freeDevices = g.devices.filter(free).length ? g.devices.filter(free) : g.devices;

  const groups = PERMISSIONS.map((group) => el('div', { className: 'perm-group' },
    el('h3', { textContent: group.title }),
    ...group.items.map(([bit, label]) => box(freeDevices.every((c) => c.perm & bit), (on) => updateGroup(g,
      (c) => (free(c) ? { perm: (on ? c.perm | bit : c.perm & ~bit) >>> 0 } : null)), label, '', freeDevices.some((c) => c.perm & bit)))));

  const setBypass = async (on) => {
    try {
      await host.updateClient(first.uuid, { fileBypass: on });
      for (const c of g.devices) c.fileBypass = on;
      toast(on ? `${g.user}’s files now need no asking.` : `${g.user}’s files are asked about again.`);
      return true;
    } catch (err) {
      toast(errorText(err));
      return false;
    }
  };
  const setLaunch = async (on) => {
    try {
      await host.updateClient(first.uuid, { launchApps: on });
      for (const c of g.devices) c.launchApps = on;
      toast(on ? `${g.user} can now launch any of your apps.` : `${g.user} can only join your whole PC.`);
      return true;
    } catch (err) {
      toast(errorText(err));
      return false;
    }
  };
  // Your own devices always can; people without an account name can't be told apart, so they only get the whole PC
  const apps = own || !g.user ? null : el('div', { className: 'perm-group' }, el('h3', { textContent: 'Apps' }),
    box(Boolean(first.launchApps), setLaunch, 'Allow launching apps', 'On: they can start any app in your Applications list. Off: they can only press play to join your whole PC.'));
  const files = el('div', { className: 'perm-group' }, el('h3', { textContent: 'Files' }),
    own ? el('div', { className: 'hint', textContent: 'Your own devices can always send and receive files, with no asking.' })
      : g.user ? box(Boolean(first.fileBypass), setBypass, 'Bypass file restrictions', BYPASS_TIP)
        : el('div', { className: 'hint', textContent: 'This device is asked before each file it sends.' }));

  const name = el('input', { value: first.name, maxLength: 60 });
  const rename = el('button', { className: 'secondary', textContent: 'Rename' });
  rename.addEventListener('click', () => busy(rename, 'Saving…', async () => {
    const value = name.value.trim();
    if (!value) throw new Error('Type a name first.');
    if (await updateGroup(g, () => ({ name: value }), 'Renamed.')) loadClients();
  }));

  // A device paired by hand has no owner, so it can't group with its person's other devices: let it be assigned
  const belongs = el('select', {}, el('option', { value: '', textContent: 'Nobody in particular' }));
  const me = lastFriendsService && lastFriendsService.username;
  if (me) belongs.append(el('option', { value: me, textContent: `Me (${me})` }));
  for (const f of (lastFriendsService && lastFriendsService.friends) || []) belongs.append(el('option', { value: f.username, textContent: f.username }));
  belongs.addEventListener('change', async () => {
    if (await updateGroup(g, () => ({ user: belongs.value }), belongs.value ? 'Saved.' : 'Saved: it isn’t tied to anyone.')) loadClients();
  });
  const option = (key, label) => box(g.devices.every((c) => c[key]), (on) => updateGroup(g, () => ({ [key]: on })), label);
  return el('div', { className: 'device-details' },
    ...(g.devices.length === 1 && !person ? [el('div', { className: 'detail-row' }, el('span', { className: 'detail-label', textContent: 'Name' }), name, rename)] : []),
    ...(g.user ? [] : [el('div', { className: 'detail-row' }, el('span', { className: 'detail-label', textContent: 'Belongs to' }), belongs)]),
    el('div', { className: 'perm-grid' }, ...groups, ...(apps ? [apps] : []), files),
    el('div', { className: 'perm-group' },
      option('always_use_virtual_display', 'Always give their devices their own virtual display'),
      option('allow_client_commands', 'Run their devices’ own commands when they connect')));
}

let clientsPerson = ''; // the person whose settings the open window shows (their username, lower case), or '' for the list
let clientsFilter = () => true; // which people the open Devices window shows
let clientsEmpty = 'No paired devices yet.';
let clientsSnapshot = '';
/** Each of their PCs, with a box to give it a name only you see (empty goes back to the name it gives itself). */
function fillClientsPcs(pcs) {
  const rows = pcs.filter((pc) => pc.uuid && !String(pc.uuid).includes(':')).map((pc) => {
    const input = el('input', { value: pc.name || '', maxLength: 60, placeholder: pc.ownName || 'Name' });
    const save = el('button', { className: 'secondary', textContent: 'Rename' });
    save.addEventListener('click', () => busy(save, 'Saving…', async () => {
      const value = input.value.trim();
      await connect.rename(pc.uuid, value === pc.ownName ? '' : value);
      pc.name = value || pc.ownName || pc.name;
      toast(value && value !== pc.ownName ? `Renamed to ${value}.` : `Back to “${pc.ownName}”.`);
      friendsFullAt = 0;
    }));
    return el('div', { className: 'detail-row' }, el('span', { className: 'detail-label', textContent: 'PC name' }), input, save);
  });
  $('#clients-pcs').replaceChildren(...rows);
}

const clientsOpen = () => !$('#clients-dialog').classList.contains('hidden');

/** The Devices window for one person (their username), or for you: your own devices, and any not tied to someone. */
function openClientsDialog(key, title, pcs = []) {
  fillClientsPcs(pcs);
  const friends = new Set(((lastFriendsService && lastFriendsService.friends) || []).map((f) => f.username.toLowerCase()));
  const me = String((lastFriendsService && lastFriendsService.username) || '').toLowerCase();
  clientsPerson = '';
  if (key === 'me') {
    clientsFilter = (g) => !g.user || g.key === me || !friends.has(g.key);
    clientsEmpty = 'No devices are paired with this PC yet.';
    $('#clients-hint').textContent = 'Your own devices never ask before sending or receiving files. A device you paired by hand isn’t tied to anyone: open Manage and choose who it belongs to.';
  } else {
    const wanted = key.toLowerCase();
    clientsPerson = wanted;
    clientsFilter = (g) => g.key === wanted; // devices paired by hand are listed in your own Devices window, where they can be given to someone
    clientsEmpty = `${title} hasn’t paired any device with this PC yet.`;
    $('#clients-hint').textContent = 'With “Ask before streaming” on, you get a popup to allow each stream. Remove them to revoke access completely.';
  }
  $('#clients-title').textContent = key === 'me' ? title : `${title} on this PC`;
  clientsSnapshot = null;
  $('#clients').replaceChildren(el('div', { className: 'empty', textContent: serviceRunning ? 'Loading…' : 'Starting the host…' }));
  $('#clients-dialog').classList.remove('hidden');
  if (serviceRunning) loadClients();
}
$('#clients-close').addEventListener('click', () => $('#clients-dialog').classList.add('hidden'));
$('#clients-dialog').addEventListener('mousedown', (e) => { if (e.target.id === 'clients-dialog') $('#clients-dialog').classList.add('hidden'); });

const clientsKey = (clients) => JSON.stringify(clients.map((c) => [c.uuid, c.name, c.connected, c.require_approval, c.user]));

/** Redraw the Devices list if who is paired or streaming has changed (someone joined, left or paired). */
async function refreshClientsIfChanged() {
  const clients = await host.clients().catch(() => null);
  if (clients && clientsKey(clients) !== clientsSnapshot) loadClients(clients);
}

async function loadClients(known) {
  if (!clientsOpen()) return;
  const clients = known || await host.clients().catch(() => null);
  if (!clients) {
    // The host isn't answering yet (it takes a moment after starting): say so, and try again on the next tick
    clientsSnapshot = null;
    if (!$('#clients').children.length || $('#clients .empty')) {
      $('#clients').replaceChildren(el('div', { className: 'empty', textContent: 'Loading devices…' }));
    }
    return;
  }
  clientsSnapshot = clientsKey(clients);
  const groups = groupClients(clients).filter(clientsFilter);
  if (!groups.length) {
    $('#clients').replaceChildren(el('div', { className: 'empty', textContent: clientsEmpty }));
    return;
  }
  const list = $('#clients');
  const scroll = $('#clients-dialog .dialog').scrollTop; // a redraw keeps the window where it was
  list.replaceChildren(...groups.map((g) => {
    const who = g.user || g.devices[0].name || 'Unnamed device';
    const anyAsk = g.devices.some((c) => c.require_approval);
    const ask = el('input', { type: 'checkbox', checked: anyAsk });
    ask.title = 'Show a popup on this PC to allow each stream from this person';
    ask.addEventListener('change', async () => {
      const on = ask.checked;
      const ok = await updateGroup(g, () => ({ require_approval: on }),
        on ? `${who} will ask before each stream.` : `${who} can stream without asking.`);
      if (!ok) ask.checked = !on;
    });

    const solo = g.key === clientsPerson; // their own window: the settings, with no list in front
    const details = groupDetails(g, solo);
    details.classList.toggle('hidden', !solo && !openDevices.has(g.key));
    const manage = el('button', { className: 'secondary', textContent: openDevices.has(g.key) ? 'Done' : 'Manage' });
    manage.addEventListener('click', () => {
      const open = details.classList.toggle('hidden') === false;
      if (open) openDevices.add(g.key);
      else openDevices.delete(g.key);
      manage.textContent = open ? 'Done' : 'Manage';
    });

    const buttons = [manage];
    const live = g.devices.filter((c) => c.connected);
    if (live.length) {
      const disconnect = el('button', { className: 'danger', textContent: 'Kick' });
      disconnect.title = 'End their stream now';
      disconnect.addEventListener('click', () => busy(disconnect, 'Kicking…', async () => {
        for (const c of live) await host.disconnectClient(c.uuid);
        toast(anyAsk
          ? `Kicked ${who}. They have to ask before they can stream again.`
          : `Kicked ${who}. They can reconnect without asking; turn on “Ask before streaming” to stop that.`);
        setTimeout(loadClients, 1500);
      }));
      buttons.push(disconnect);
    }
    const remove = el('button', { className: 'danger', textContent: 'Remove' });
    remove.addEventListener('click', async () => {
      if (!(await askConfirm(`Remove ${who}${g.devices.length > 1 ? ` and their ${g.devices.length} devices` : ''}? They will have to pair again to connect.`, 'Remove'))) return;
      busy(remove, 'Removing…', async () => {
        for (const c of g.devices) await host.unpair(c.uuid);
        openDevices.delete(g.key);
        loadClients();
      });
    });
    // Remove ends the settings: it takes everything away, so it sits last, apart from the options
    details.append(el('div', { className: 'detail-actions' }, remove));

    if (solo) {
      // The same kind of box as the other options, first in the list
      details.prepend(el('div', { className: 'perm-group' }, el('label', { className: 'check' }, ask, 'Ask before streaming')));
      return el('div', { className: 'device' },
        ...(buttons.length > 1 ? [el('div', { className: 'item' }, el('div', { className: 'grow' }), ...buttons.slice(1))] : []),
        details);
    }
    const own = g.devices.every((c) => c.own);
    const status = [g.user ? g.devices.map((c) => c.name).join(', ') : '', own ? 'Your devices' : '', live.length ? 'Streaming now' : ''].filter(Boolean).join(' · ');
    return el('div', { className: 'device' },
      el('div', { className: 'item' },
        el('div', { className: 'grow' },
          el('div', { textContent: who }),
          el('div', { className: `meta hint${live.length ? ' live' : ''}`, textContent: status || 'Not connected' })),
        el('label', { className: 'check small' }, ask, 'Ask before streaming'),
        ...buttons),
      details);
  }));
  $('#clients-dialog .dialog').scrollTop = scroll;
}

// ---- Host: which apps' audio is streamed ----------------------------------------

let audioSaved = null; // "mode|apps" as last loaded from the host
let audioMode = 'system';
let audioApps = [];
let runningApps = [];
// Windows' own background processes, never what anyone wants to pick.
const SYSTEM_PROCESSES = new Set(['svchost.exe', 'conhost.exe', 'csrss.exe', 'smss.exe', 'wininit.exe', 'winlogon.exe',
  'services.exe', 'lsass.exe', 'dwm.exe', 'fontdrvhost.exe', 'sihost.exe', 'taskhostw.exe', 'runtimebroker.exe',
  'dllhost.exe', 'ctfmon.exe', 'searchhost.exe', 'searchindexer.exe', 'searchprotocolhost.exe', 'searchfilterhost.exe',
  'startmenuexperiencehost.exe', 'shellexperiencehost.exe', 'textinputhost.exe', 'smartscreen.exe', 'wmiprvse.exe',
  'audiodg.exe', 'spoolsv.exe', 'registry', 'system', 'memory compression', 'secure system', 'msmpeng.exe',
  'nissrv.exe', 'securityhealthservice.exe', 'securityhealthsystray.exe', 'lsaiso.exe', 'wudfhost.exe', 'tasklist.exe',
  'cmd.exe', 'powershell.exe', 'pwsh.exe', 'openconsole.exe', 'applicationframehost.exe', 'systemsettings.exe',
  'useroobebroker.exe', 'backgroundtaskhost.exe', 'crossdeviceresume.exe', 'widgetservice.exe', 'sunshine.exe',
  'sunshinesvc.exe', 'moonshine.exe']);

const audioNotes = {
  system: 'Everything this PC plays is streamed.',
  exclude: 'Everything is streamed except these apps. With two or more, Windows system sounds are left out too, and an app that starts playing joins within a couple of seconds.',
  include: 'Only these apps are streamed. If none of them is running, the stream is silent.',
};

function renderAudio() {
  document.querySelectorAll('#audio-mode button').forEach((b) => b.classList.toggle('active', b.dataset.mode === audioMode));
  $('#audio-apps').classList.toggle('hidden', audioMode === 'system');
  $('#audio-note').textContent = `${audioNotes[audioMode]} Applying restarts the host, which ends any active stream.`;
  $('#audio-chips').replaceChildren(...audioApps.map((name) => {
    const remove = el('button', { type: 'button', textContent: '×', title: `Remove ${name}` });
    remove.addEventListener('click', () => {
      audioApps = audioApps.filter((a) => a !== name);
      renderAudio();
      renderAudioSuggestions();
    });
    return el('span', { className: 'chip' }, name, remove);
  }));
}

function addAudioApp(name) {
  name = name.trim();
  if (!name) return;
  if (!/\.exe$/i.test(name)) name += '.exe';
  if (!audioApps.some((a) => a.toLowerCase() === name.toLowerCase())) audioApps.push(name);
  $('#audio-search').value = '';
  renderAudio();
  renderAudioSuggestions();
}

function renderAudioSuggestions() {
  const query = $('#audio-search').value.trim().toLowerCase();
  const picked = new Set(audioApps.map((a) => a.toLowerCase()));
  const matches = runningApps
    .filter((n) => !SYSTEM_PROCESSES.has(n.toLowerCase()) && !picked.has(n.toLowerCase()))
    .filter((n) => !query || n.toLowerCase().includes(query))
    .slice(0, 60);
  // Only list while searching, or before anything is picked, so the panel stays tidy.
  const show = query || !audioApps.length;
  $('#audio-suggest').replaceChildren(...(show ? matches : []).map((name) => {
    const b = el('button', { type: 'button' }, el('span', { textContent: name }), el('span', { className: 'add', textContent: '+' }));
    b.addEventListener('click', () => addAudioApp(name));
    return b;
  }));
}

document.querySelectorAll('#audio-mode button').forEach((b) => b.addEventListener('click', () => {
  audioMode = b.dataset.mode;
  renderAudio();
}));
$('#audio-search').addEventListener('input', renderAudioSuggestions);
$('#audio-search').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  const first = $('#audio-suggest button span');
  addAudioApp(first && !/\.exe$/i.test(e.target.value.trim()) ? first.textContent : e.target.value);
});

$('#save-audio').addEventListener('click', (e) => busy(e.target, 'Applying…', async () => {
  if (audioMode !== 'system' && !audioApps.length) throw new Error('Pick at least one app first.');
  const apps = audioMode === 'system' ? '' : audioApps.join(', ');
  await host.setAudio(audioMode, apps);
  audioSaved = `${audioMode}|${apps}`;
  toast('Audio settings saved. Host restarting…');
  // The host is away for a few seconds: look again until it is back, so the panel never stays out of date
  for (const wait of [4000, 8000, 14000]) setTimeout(() => loadHost().catch(() => {}), wait);
}));


$('#login-form').addEventListener('submit', (e) => {
  e.preventDefault();
  busy(e.submitter, 'Signing in…', async () => {
    await host.login($('#login-user').value, $('#login-pass').value);
    loadHost();
  });
});

$('#start-tab').addEventListener('change', (e) => window.moonshine.setStartTab(e.target.value));
$('#start-at-login').addEventListener('change', (e) => window.moonshine.setStartAtLogin(e.target.checked));
$('#send-problem').addEventListener('click', () => {
  $('#problem-note').value = '';
  $('#problem-dialog').classList.remove('hidden');
  $('#problem-note').focus();
});
$('#problem-cancel').addEventListener('click', () => $('#problem-dialog').classList.add('hidden'));
$('#problem-form').addEventListener('submit', (e) => {
  e.preventDefault();
  busy($('#problem-send'), 'Sending…', async () => {
    await window.moonshine.sendProblem($('#problem-note').value.trim());
    $('#problem-dialog').classList.add('hidden');
    toast('Thank you. Your report was sent.');
  });
});

// ---- Host: guests streaming right now, with live input and ping --------------------

const ACTIVE_INPUT_MS = 350; // an icon lights up for this long after the input is used
const svgNS = 'http://www.w3.org/2000/svg';
const INPUT_ICONS = {
  controller: 'M7 9h2M8 8v2M15.5 9h.01M17.5 10.5h.01M6.5 5h11A4.5 4.5 0 0 1 22 9.5v4a3.5 3.5 0 0 1-6.3 2.1L14.6 14H9.4l-1.1 1.6A3.5 3.5 0 0 1 2 13.5v-4A4.5 4.5 0 0 1 6.5 5z',
  keyboard: 'M3 6h18a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1zM6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10',
  mouse: 'M12 3a6 6 0 0 1 6 6v6a6 6 0 0 1-12 0V9a6 6 0 0 1 6-6zM12 7v4',
};
const guestNodes = new Map(); // uuid -> { root, icons, ping, name }

function inputIcon(kind) {
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  const path = document.createElementNS(svgNS, 'path');
  path.setAttribute('d', INPUT_ICONS[kind]);
  svg.append(path);
  const wrap = el('span', { className: 'input-icon', title: kind[0].toUpperCase() + kind.slice(1) });
  wrap.append(svg);
  return wrap;
}

function pingClass(ms) {
  return !ms ? '' : ms <= 40 ? 'good' : ms <= 100 ? 'fair' : 'bad';
}

const GUEST_INPUTS = [['controller', 1 << 8, 'Controller'], ['keyboard', 1 << 12, 'Keyboard'], ['mouse', 1 << 11, 'Mouse']];

function guestNode(g) {
  const hue = [...g.uuid].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 360, 7);
  const avatar = el('div', { className: 'avatar', textContent: ((g.name || '').trim()[0] || '?').toUpperCase() });
  avatar.style.background = `linear-gradient(135deg, hsl(${hue} 70% 55%), hsl(${(hue + 40) % 360} 75% 35%))`;
  const icons = { controller: inputIcon('controller'), keyboard: inputIcon('keyboard'), mouse: inputIcon('mouse') };
  const name = el('span', { className: 'guest-name' });
  const ping = el('span', { className: 'guest-ping' });
  const kick = el('button', { className: 'danger', textContent: 'Kick' });
  kick.addEventListener('click', () => busy(kick, 'Kicking…', async () => {
    await host.disconnectClient(g.uuid);
    toast(`Kicked ${name.textContent}.`);
    pollGuests();
  }));
  // Switches for what this guest may use. Apollo applies them to the running stream at once.
  const node = { icons, ping, name, perm: null, avatar, photo: '' };
  const toggles = GUEST_INPUTS.map(([kind, bit, label]) => {
    const button = el('button', { className: 'perm-toggle', type: 'button' }, inputIcon(kind), el('span', { textContent: label }));
    button.addEventListener('click', async () => {
      if (node.perm === null) return;
      const perm = (node.perm ^ bit) >>> 0;
      button.disabled = true;
      try {
        await host.updateClient(g.uuid, { perm }, true);
        node.perm = perm;
        const who = name.textContent;
        toast(perm & bit ? `${who} can use ${label.toLowerCase()} again for this stream.` : `${who} can’t use ${label.toLowerCase()} for this stream.`);
      } catch (err) {
        toast(errorText(err));
      } finally {
        button.disabled = false;
        showPerm();
      }
    });
    return [bit, label, button];
  });
  const permRow = el('div', { className: 'guest-perms hidden' }, ...toggles.map(([, , b]) => b));
  const showPerm = () => {
    permRow.classList.toggle('hidden', node.perm === null);
    // The side icons: crossed out and grey while that input is blocked, whiter once it is allowed
    for (const [kind, bit] of GUEST_INPUTS) {
      icons[kind].classList.toggle('allowed', node.perm !== null && Boolean(node.perm & bit));
      icons[kind].classList.toggle('blocked', node.perm !== null && !(node.perm & bit));
    }
    for (const [bit, label, b] of toggles) {
      const on = Boolean(node.perm & bit);
      b.classList.toggle('on', on);
      b.title = on ? `Allowed. Click to block their ${label.toLowerCase()}.` : `Blocked. Click to allow their ${label.toLowerCase()}.`;
    }
  };
  // Read the guest's permissions fresh each time the card opens (they can change in the Devices list too)
  const refreshPerm = async () => {
    const c = (await host.clients().catch(() => [])).find((x) => x.uuid === g.uuid);
    node.perm = c ? c.perm >>> 0 : null;
    showPerm();
  };
  // Player number(s) of this guest's controllers, and moving them earlier or later
  const player = el('span', { className: 'player-badge hidden' });
  const playerRow = el('div', { className: 'guest-pads hidden' });
  Object.assign(node, { player, playerRow });

  // Files for this guest: drop them on their card, or pick them with Send file (friends and party members only)
  const sendPaths = (paths) => window.moonshine.files.sendToGuest(node.user, name.textContent, paths).catch((err) => toast(errorText(err)));
  const pick = el('input', { type: 'file', multiple: true, className: 'hidden' });
  pick.addEventListener('change', () => {
    const paths = window.moonshine.files.pathsOf(pick.files);
    pick.value = '';
    if (paths.length) sendPaths(paths);
  });
  const send = el('button', { className: 'secondary hidden', textContent: 'Send file', title: 'Send them a file. They get to say yes or no first.' });
  send.addEventListener('click', () => pick.click());
  node.send = send;
  const card = el('div', { className: 'guest-card' },
    el('div', { className: 'guest-head' }, el('div', { className: 'guest-title' }, name, ping), send, pick, kick), playerRow, permRow);
  const avatarWrap = el('div', { className: 'avatar-wrap' }, avatar, player);
  const root = el('div', { className: 'guest', tabIndex: 0 }, avatarWrap,
    el('div', { className: 'guest-inputs' }, icons.controller, icons.keyboard, icons.mouse), card);
  root.addEventListener('mouseenter', refreshPerm);
  root.addEventListener('focusin', (e) => { if (e.target === root) refreshPerm(); });
  refreshPerm();
  node.root = root;
  acceptDrops(root, () => (node.user ? { name: name.textContent, sendPaths } : null));
  // A device with no Moonshine account can't be sent files: say why instead of showing the system’s “Copy”
  root.addEventListener('dragover', (e) => {
    if (node.user || ![...(e.dataTransfer?.types || [])].includes('Files')) return;
    e.dataTransfer.dropEffect = 'none';
    toastOnce(`${name.textContent} isn’t tied to a Moonshine account, so files can’t be sent to them. In the Friends tab, open the gear on your card and choose who this device belongs to.`);
  });
  return node;
}

let playerOrder = []; // every controller of every guest, player 1 first: [{uuid, index, type}]
let lastGuests = [];

const PAD_TYPES = { 1: 'Xbox controller', 2: 'PlayStation controller', 3: 'Nintendo controller' };

/** Swap one controller with the one before or after it (they can belong to different guests). Controllers reconnect for a moment. */
async function movePad(uuid, index, step) {
  const order = [...playerOrder];
  const i = order.findIndex((p) => p.uuid === uuid && p.index === index);
  const j = i + step;
  if (i < 0 || j < 0 || j >= order.length) return;
  [order[i], order[j]] = [order[j], order[i]];
  try {
    await host.setPadOrder(order.map((p) => ({ uuid: p.uuid, index: p.index })));
    toast('Swapped players. The controllers reconnect for a moment.');
    setTimeout(pollGuests, 900);
  } catch (err) {
    toast(errorText(err));
  }
}

const PRESETS = {
  full: { on: (1 << 8) | (1 << 9) | (1 << 10) | (1 << 11) | (1 << 12), text: 'Everyone has full control for this stream.' },
  controllers: { on: 1 << 8, text: 'Everyone has controllers only for this stream.' },
  watch: { on: 0, text: 'Everyone can only watch for this stream.' },
};
const INPUT_BITS = (1 << 8) | (1 << 9) | (1 << 10) | (1 << 11) | (1 << 12);

document.querySelectorAll('#guest-presets [data-preset]').forEach((button) => {
  button.addEventListener('click', () => busy(button, 'Applying…', async () => {
    const preset = PRESETS[button.dataset.preset];
    const clients = await host.clients();
    for (const g of lastGuests) {
      const c = clients.find((x) => x.uuid === g.uuid);
      if (!c) continue;
      const perm = ((c.perm & ~INPUT_BITS) | preset.on) >>> 0;
      if (perm !== c.perm >>> 0) await host.updateClient(c.uuid, { perm }, true);
    }
    toast(preset.text);
  }));
});

function renderGuests(list) {
  const box = $('#guests');
  const seen = new Set();
  lastGuests = list;
  // Player numbers: all controllers in the order they were plugged in (lowest number first)
  playerOrder = list.flatMap((g) => (g.controllers || []).map((c) => ({ ...c, uuid: g.uuid })))
    .sort((a, b) => a.id - b.id);
  $('#guest-presets').classList.toggle('hidden', !list.length);
  $('#guests-panel').classList.toggle('hidden', !list.length); // the card only exists while someone is streaming
  for (const g of list) {
    seen.add(g.uuid);
    let node = guestNodes.get(g.uuid);
    if (!node) {
      node = guestNode(g);
      guestNodes.set(g.uuid, node);
      box.append(node.root);
    }
    node.name.textContent = g.name || 'Unnamed device';
    node.user = g.user || '';
    node.send.classList.toggle('hidden', !node.user);
    // Their profile picture replaces the letter once it has loaded (and again if they change it)
    const photoKey = g.user && g.avatar ? `${g.user}|${g.avatar}` : '';
    if (photoKey && node.photo !== photoKey) {
      node.photo = photoKey;
      window.moonshine.friends.avatar(g.user, g.avatar).then((url) => {
        if (url && node.photo === photoKey) {
          node.avatar.textContent = '';
          node.avatar.style.background = `center / cover no-repeat url(${url})`;
        } else if (!url && node.photo === photoKey) {
          node.photo = ''; // not available yet: the next refresh asks again (the main process rate-limits retries)
        }
      }).catch(() => { node.photo = ''; /* the letter stays; tried again on the next refresh */ });
    }
    const mbps = g.bitrate > 0 ? `${(g.bitrate / 1000).toFixed(g.bitrate < 10000 ? 1 : 0)} Mbps` : '';
    node.ping.textContent = [g.ping ? `${g.ping} ms` : '', mbps].filter(Boolean).join(' · ');
    node.ping.className = `guest-ping ${pingClass(g.ping)}`;
    // One row per controller of this guest, with its player number and buttons to move it
    const mine = playerOrder.map((p, at) => ({ ...p, at })).filter((p) => p.uuid === g.uuid);
    const players = mine.map((p) => p.at + 1);
    node.player.textContent = players.map((p) => `P${p}`).join(' ');
    node.player.classList.toggle('hidden', !players.length);
    node.playerRow.classList.toggle('hidden', !players.length);
    const signature = JSON.stringify([mine.map((p) => [p.index, p.type, p.at]), playerOrder.length]);
    if (node.padSignature !== signature) {
      node.padSignature = signature;
      node.playerRow.replaceChildren(...mine.map((p) => {
        const earlier = el('button', { className: 'secondary player-move', type: 'button', textContent: '‹', title: 'Earlier player number', disabled: p.at <= 0 });
        const later = el('button', { className: 'secondary player-move', type: 'button', textContent: '›', title: 'Later player number', disabled: p.at >= playerOrder.length - 1 });
        earlier.addEventListener('click', () => movePad(g.uuid, p.index, -1));
        later.addEventListener('click', () => movePad(g.uuid, p.index, 1));
        return el('div', { className: 'guest-player' + (playerOrder.length < 2 ? ' solo' : '') },
          el('span', { className: 'player-text' }, `Player ${p.at + 1}`, el('span', { className: 'player-kind' }, ` · ${PAD_TYPES[p.type] || 'Controller'}`)),
          el('span', { className: 'player-moves' }, earlier, later));
      }));
    }
    for (const kind of ['controller', 'keyboard', 'mouse']) {
      const idle = g[kind];
      node.icons[kind].classList.toggle('active', idle >= 0 && idle < ACTIVE_INPUT_MS);
      node.icons[kind].classList.toggle('used', idle >= 0);
    }
  }
  for (const [uuid, node] of guestNodes) {
    if (!seen.has(uuid)) {
      node.root.remove();
      guestNodes.delete(uuid);
    }
  }
  box.classList.toggle('empty-guests', !list.length);
  showBandwidthNote(list);
}

// ---- Host: upload limit shared by everyone watching --------------------------------------------

let bandwidthMbps = 0;

function showBandwidthNote(list = lastGuests || []) {
  const note = $('#bandwidth-note');
  if (!bandwidthMbps) {
    note.textContent = 'Shared by everyone watching. Empty means no limit.';
  } else if (list.length > 1) {
    note.textContent = `${bandwidthMbps} Mbps shared by ${list.length} watching: up to ${+(bandwidthMbps / list.length).toFixed(1)} Mbps each.`;
  } else {
    note.textContent = `Everyone watching shares ${bandwidthMbps} Mbps, split evenly.`;
  }
}

async function loadMinFps() {
  if (document.activeElement === $('#minfps-value')) return;
  const fps = await host.getMinFps().catch(() => 0);
  $('#minfps-value').value = fps ? String(fps) : '';
}

async function loadBandwidth() {
  if (document.activeElement === $('#bandwidth-limit')) return; // don't overwrite typing
  bandwidthMbps = await host.getBandwidth().catch(() => bandwidthMbps);
  $('#bandwidth-limit').value = bandwidthMbps ? String(bandwidthMbps) : '';
  showBandwidthNote();
  loadMinFps();
}

// ---- Speed test: suggests a bitrate (Settings) or an upload limit (Host), with Apply / Dismiss ----

const SPEED_TEXT = {
  download: {
    result: (mbps, rec) => `Download: ${mbps} Mbps. Recommended bitrate: ${rec} Mbps.`,
    note: 'The other PC’s upload matters too: a slow upload there limits what you get.',
  },
  upload: {
    result: (mbps, rec) => `Upload: ${mbps} Mbps. Recommended limit: ${rec} Mbps.`,
    note: 'Shared by everyone watching this PC.',
  },
};
/** A plain word and tip for a download speed, as a connection check before streaming. */
function connectionRating(mbps) {
  if (mbps >= 60) return 'Good. This connection can take high quality.';
  if (mbps >= 20) return 'OK. Fine for most games; use a cable instead of Wi-Fi if it stutters.';
  return 'Poor. Close downloads and other streams, move closer to the router or use a cable, and pick a lower bitrate.';
}
const roundMbps = (mbps) => (mbps >= 100 ? Math.round(mbps) : Math.round(mbps * 10) / 10);

async function applySpeed(kind, recommended) {
  if (kind === 'upload') {
    await host.setBandwidth(recommended);
    bandwidthMbps = recommended;
    $('#bandwidth-limit').value = String(recommended);
    toast(`Upload limit set to ${recommended} Mbps.`);
  } else {
    settingsForm.bitrateMbps.value = String(recommended);
    settingsForm.dispatchEvent(new Event('input'));
    settingsForm.dispatchEvent(new Event('change')); // saves, as moving the slider does
    toast(`Bitrate set to ${recommended} Mbps.`);
  }
}

document.querySelectorAll('.speed-test').forEach((box) => {
  const { kind } = box.dataset;
  const run = box.querySelector('.speed-run');
  const result = box.querySelector('.speed-result');
  const label = run.textContent;
  run.addEventListener('click', async (e) => {
    e.preventDefault();
    run.disabled = true;
    run.textContent = 'Testing…';
    result.classList.add('hidden');
    try {
      const { mbps, recommended } = await window.moonshine.speed.test(kind);
      const apply = el('button', { type: 'button', className: 'small-button', textContent: 'Apply' });
      const dismiss = el('button', { type: 'button', className: 'link-button neutral', textContent: 'Dismiss' });
      apply.addEventListener('click', (ev) => {
        ev.preventDefault();
        busy(apply, 'Applying…', async () => {
          await applySpeed(kind, recommended);
          result.classList.add('hidden');
        });
      });
      dismiss.addEventListener('click', (ev) => {
        ev.preventDefault();
        result.classList.add('hidden');
      });
      result.replaceChildren(
        el('div', { className: 'speed-text' },
          el('strong', { textContent: SPEED_TEXT[kind].result(roundMbps(mbps), recommended) }),
          ...(kind === 'download' ? [el('span', { textContent: connectionRating(mbps) })] : []),
          el('span', { className: 'hint', textContent: SPEED_TEXT[kind].note })),
        el('div', { className: 'speed-actions' }, apply, dismiss));
      result.classList.remove('hidden');
    } catch (err) {
      toast(errorText(err));
    } finally {
      run.disabled = false;
      run.textContent = label;
    }
  });
});
window.moonshine.speed.onProgress(({ kind, mbps }) => {
  const run = document.querySelector(`.speed-test[data-kind="${kind}"] .speed-run`);
  if (run && run.disabled && mbps > 0) run.textContent = `Testing… ${roundMbps(mbps)} Mbps`;
});

$('#bandwidth-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const value = Number($('#bandwidth-limit').value || 0);
  if (!Number.isFinite(value) || value < 0) {
    toast('Enter the limit in Mbps, or leave it empty for no limit.');
    return;
  }
  busy(e.submitter, 'Saving…', async () => {
    bandwidthMbps = await host.setBandwidth(value);
    $('#bandwidth-limit').value = bandwidthMbps ? String(bandwidthMbps) : '';
    $('#bandwidth-limit').blur();
    showBandwidthNote();
    toast(bandwidthMbps ? `Everyone watching now shares ${bandwidthMbps} Mbps.` : 'No upload limit now.');
  });
});

$('#minfps-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const value = Math.round(Number($('#minfps-value').value || 0));
  if (!Number.isFinite(value) || value < 0 || value > 1000) {
    toast('Enter a frame rate from 1 to 1000, or leave it empty.');
    return;
  }
  busy(e.submitter, 'Saving…', async () => {
    await host.setMinFps(value);
    toast(value ? `The stream won’t drop below ${value} fps.` : 'Lowest frame rate is automatic now.');
  });
});

let guestTimer = null;
/** "Sharing one app" card: friends who join see only that window, until you go back to sharing the whole PC. */
let shareView = '';
async function refreshShare() {
  const share = await window.moonshine.share.state().catch(() => null);
  const view = JSON.stringify(share);
  if (view === shareView) return;
  shareView = view;
  $('#share-panel').classList.toggle('hidden', !share);
  if (share) $('#share-title').textContent = `Anyone who joins sees only “${share.title}”${share.party ? ' (your Arcade party)' : ''}, filling their screen. It keeps playing even behind your other windows (not while it’s minimised); their mouse and keyboard only work while it’s in front.`;
}
$('#share-whole').addEventListener('click', (e) => busy(e.target, 'Switching…', async () => {
  await window.moonshine.share.wholePc();
  shareView = '';
  await refreshShare();
  toast('Back to sharing your whole PC. Invited friends get their usual permissions back.');
}));

async function pollGuests() {
  clearTimeout(guestTimer);
  const onScreen = $('#tab-friends').classList.contains('active') && document.visibilityState === 'visible';
  let list = [];
  if (onScreen && serviceRunning) {
    list = await host.guests().catch(() => []);
    renderGuests(list);
    refreshShare();
  }
  // Fast while someone is streaming, so the input icons feel live; slow otherwise.
  guestTimer = setTimeout(pollGuests, list.length ? 200 : 2000);
}
pollGuests();

// Keep the hosting status current while it's on screen: hosting can change outside Moonshine.
const hostingOnScreen = () => $('#tab-friends').classList.contains('active') || ($('#tab-settings').classList.contains('active') && settingsPane === 'hosting');
setInterval(() => {
  if ((hostingOnScreen() || clientsOpen()) && document.visibilityState === 'visible') {
    loadHost(true).then(() => { if (serviceRunning && clientsOpen()) refreshClientsIfChanged(); }).catch(() => {});
  }
}, 3000);
host.onChanged(() => { if (hostingOnScreen() || clientsOpen()) loadHost(); });
window.moonshine.onToast(toast);

// ---- Updates ----------------------------------------------------------------------------

const updates = window.moonshine.updates;
let checkingByHand = false;

function mb(bytes) { return `${(bytes / 1048576).toFixed(0)} MB`; }
/** How far along, 0 to 100 (0 when the total isn't known yet). */
function percent(done, total) { return total ? Math.max(0, Math.min(100, Math.round((100 * (done || 0)) / total))) : 0; }

function showUpdate(s) {
  if (!s) return;
  $('#app-version').textContent = `Moonshine v${s.current}`;
  showUpdatesPanel(s);
  showUpdateBanner(s);
  if (checkingByHand && s.status !== 'checking') {
    checkingByHand = false;
    if (s.status === 'current') toast(`You have the latest version (${s.current}).`);
    else if (s.status === 'error') toast(s.message);
  }
}

// The banner: hidden with its ✕ until a newer version than the one dismissed comes out
let bannerState = null;
function bannerDismissed() {
  try { return localStorage.getItem('updateBannerDismissed') || ''; } catch { return ''; }
}
// One bar for the whole update: the download is the first 40%, the installer's own steps the rest
let updateRunning = false; // the person pressed Install: the moment between download and install isn't "ready"
const updateBusy = (s) => s.status === 'downloading' || s.status === 'installing' || (updateRunning && s.status === 'ready');
function updateProgress(s) {
  if (s.status === 'downloading') return Math.round(percent(s.received, s.total) * 0.4);
  if (s.status === 'installing') return 40 + Math.round(percent(s.percent, 100) * 0.6);
  return updateRunning && s.status === 'ready' ? 40 : 0;
}
/** "Installing the host… 65%": what Moonshine is doing now (it stays open until the files are swapped in). */
function updateStepText(s) {
  const step = s.status === 'installing' ? s.step || 'Installing' : 'Downloading';
  return `${step}… ${updateProgress(s)}%`;
}

function showUpdateBanner(s) {
  bannerState = s;
  const banner = $('#update-banner');
  const active = ['available', 'downloading', 'ready', 'installing'].includes(s.status);
  const working = updateBusy(s);
  // Once you've started updating, it stays up even if dismissed earlier
  const dismissed = s.status === 'available' && !s.error && bannerDismissed() === s.version;
  banner.classList.toggle('hidden', !active || dismissed);
  if (!active || dismissed) return;
  $('#update-banner-title').textContent = working
    ? (s.repair ? 'Repairing Moonshine…' : `Updating to Moonshine ${s.version}…`)
    : `Moonshine ${s.version} is available`;
  let detail = `You have ${s.current}. Moonshine stays open while it updates, then restarts by itself.`;
  if (working) detail = updateStepText(s);
  else if (s.error) detail = s.error;
  else if (s.status === 'ready') detail = 'Downloaded and checked. Install it when you’re ready.';
  $('#update-banner-detail').textContent = detail;
  const button = $('#update-banner-now');
  button.classList.toggle('hidden', working);
  button.textContent = s.status === 'ready' ? 'Install now' : 'Update now';
  $('#update-banner-close').classList.toggle('hidden', s.status !== 'available');
}
$('#update-banner-now').addEventListener('click', () => askToUpdate());
$('#update-banner-close').addEventListener('click', () => {
  if (bannerState && bannerState.version) {
    try { localStorage.setItem('updateBannerDismissed', bannerState.version); } catch { /* shown again next start */ }
  }
  $('#update-banner').classList.add('hidden');
});

updates.onState(showUpdate);
updates.get().then(showUpdate);
function checkForUpdates() {
  checkingByHand = true;
  updates.check().then(showUpdate).catch((err) => { checkingByHand = false; toast(err.message); });
}

// Settings > Updates: the version, what the last check found, a button to check now, and how often
let panelState = null;
function agoText(at) {
  const minutes = Math.floor((Date.now() - at) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}
function showUpdatesPanel(s = panelState) {
  if (!s) return;
  panelState = s;
  $('#upd-version').textContent = `Moonshine v${s.current}`;
  const working = updateBusy(s);
  const busyNow = working || s.status === 'checking';
  let text = 'Not checked yet.';
  if (s.status === 'checking') text = 'Checking…';
  else if (s.status === 'current') text = `You have the latest version. Checked ${s.checkedAt ? agoText(s.checkedAt) : 'just now'}.`;
  else if (working) text = `${s.repair ? 'Repairing Moonshine' : `Updating to Moonshine ${s.version}`}: ${updateStepText(s)}`;
  else if (s.status === 'available') text = s.error || `Moonshine ${s.version} is available${s.size ? ` (${mb(s.size)})` : ''}.`;
  else if (s.status === 'ready') text = s.error || `Moonshine ${s.version} is downloaded and checked. Install it when you’re ready.`;
  else if (s.status === 'error') text = s.message;
  $('#upd-status').textContent = text;
  const bar = $('#upd-bar');
  bar.classList.toggle('hidden', !working);
  if (working) bar.firstElementChild.style.width = `${updateProgress(s)}%`;
  const check = $('#upd-check');
  check.disabled = busyNow;
  check.textContent = s.status === 'checking' ? 'Checking…' : 'Check for updates';
  const install = $('#upd-install');
  install.classList.toggle('hidden', working || !['available', 'ready'].includes(s.status));
  install.textContent = s.status === 'ready' ? 'Install now' : 'Update now';
}
// Join notifications: on/off, sound on/off, which sound
(() => {
  const sounds = window.MoonshineSounds.list;
  $('#join-sound').replaceChildren(...sounds.map((s) => el('option', { value: s.id, textContent: s.name })));
  const show = (n) => {
    $('#join-notice').checked = n.notice;
    $('#join-sound-on').checked = n.soundOn;
    $('#join-sound').value = n.sound;
    if ($('#join-sound').value !== n.sound) $('#join-sound').value = sounds[0].id;
    const off = !n.notice || !n.soundOn;
    $('#join-sound').disabled = $('#join-sound-play').disabled = !n.soundOn;
    $('#join-sound-on').disabled = !n.notice;
    $('#join-sound-desc').textContent = !n.notice ? 'No popup and no sound when someone joins.' : off ? 'A popup shows, with no sound.' : (sounds.find((s) => s.id === $('#join-sound').value) || {}).desc || '';
  };
  const load = () => window.moonshine.notifications.get().then(show);
  load();
  const save = (c) => window.moonshine.notifications.set(c).then(load);
  $('#join-notice').addEventListener('change', (e) => save({ notice: e.target.checked }));
  $('#join-sound-on').addEventListener('change', (e) => save({ soundOn: e.target.checked }));
  $('#join-sound').addEventListener('change', (e) => { save({ sound: e.target.value }); window.MoonshineSounds.play(e.target.value); });
  $('#join-sound-play').addEventListener('click', () => window.MoonshineSounds.play($('#join-sound').value));
})();
$('#upd-check').addEventListener('click', checkForUpdates);
$('#upd-install').addEventListener('click', () => askToUpdate());
$('#upd-every').addEventListener('change', (e) => updates.setEvery(e.target.value));
updates.getEvery().then((v) => { $('#upd-every').value = v; });
setInterval(() => showUpdatesPanel(), 30000); // "checked 5 minutes ago" keeps counting
// Update now: ask in Moonshine's own dialog first, then one progress bar covers download, install and restart
let updateAsking = false;
async function askToUpdate() {
  if (updateAsking) return;
  updateAsking = true;
  try {
    const { version, warnings } = await updates.prepare();
    $('#update-dialog-title').textContent = `Install Moonshine ${version}?`;
    $('#update-dialog-warnings').replaceChildren(...warnings.map((w) => el('li', { textContent: w })));
    $('#update-dialog-warnings').classList.toggle('hidden', !warnings.length);
    $('#update-dialog').classList.remove('hidden');
    $('#update-install').focus();
  } catch (err) {
    toast(errorText(err));
  } finally {
    updateAsking = false;
  }
}
$('#requests-btn').addEventListener('click', () => $('#requests-dialog').classList.remove('hidden'));
$('#requests-close').addEventListener('click', () => $('#requests-dialog').classList.add('hidden'));
$('#requests-dialog').addEventListener('click', (e) => { if (e.target.id === 'requests-dialog') $('#requests-dialog').classList.add('hidden'); });
function closeUpdateDialog() {
  $('#update-dialog').classList.add('hidden');
}
updates.onAsk(askToUpdate);
$('#update-later').addEventListener('click', closeUpdateDialog);
$('#update-dialog').addEventListener('click', (e) => { if (e.target.id === 'update-dialog') closeUpdateDialog(); });
$('#update-install').addEventListener('click', async () => {
  closeUpdateDialog();
  updateRunning = true;
  if (bannerState) showUpdate(bannerState);
  try {
    await updates.install(); // downloads, installs, and closes Moonshine only for the last step
  } catch (err) {
    toast(errorText(err));
  } finally {
    updateRunning = false;
    if (bannerState) showUpdate(bannerState);
  }
});

async function repairMoonshine() {
  const button = $('#repair-moonshine');
  button.disabled = true;
  toast('Downloading Moonshine to repair it…');
  try {
    await updates.repair();
  } catch (err) {
    toast(errorText(err));
  } finally {
    button.disabled = false;
  }
}
$('#repair-moonshine').addEventListener('click', repairMoonshine);

loadHosts();
// ---- Sign-in gate: nothing but this shows until the person has signed in -------------------------

var gateKnown = false;
function showGate(service, hasGuest = false) {
  const gate = $('#gate');
  const needed = Boolean(service && service.configured && !service.signedIn && !hasGuest);
  gateKnown = true;
  gate.classList.toggle('hidden', !needed);
  $('#gate-actions').classList.toggle('hidden', !needed);
}

$('#gate-signin').addEventListener('click', async (e) => {
  const button = e.currentTarget;
  button.disabled = true;
  button.textContent = 'Waiting for Discord…';
  $('#gate-note').textContent = 'Finish signing in in your browser, then come back here.';
  $('#gate-cancel').classList.remove('hidden');
  try {
    const res = await window.moonshine.account.signIn();
    toast(res.username ? `Signed in as ${res.username}.` : 'Signed in. Now pick a username.');
    friendsFullAt = 0;
    await loadFriends();
  } catch (err) {
    toast(errorText(err));
  } finally {
    button.disabled = false;
    button.textContent = 'Sign in with Discord';
    $('#gate-note').textContent = 'Moonshine uses your Discord account only to know it’s you.';
    $('#gate-cancel').classList.add('hidden');
  }
});
$('#gate-cancel').addEventListener('click', () => window.moonshine.account.cancelSignIn());

loadFriends(true);
// Already signed in: open at once, don't wait for the first answer from the network
window.moonshine.account.signedIn().then((yes) => { if (yes && !gateKnown) $('#gate').classList.add('hidden'); }).catch(() => {});
host.status().then((s) => { $('#start-at-login').checked = s.startAtLogin; });
window.moonshine.startTab().then((tab) => { $('#start-tab').value = tab; if (tab !== 'friends') selectTab(tab); });

// ---- What's new (once, after an update) ------------------------------------------------------------
window.moonshine.whatsNew().then((note) => {
  if (!note) return;
  $('#whats-new-title').textContent = `Moonshine ${note.version}`;
  const section = (title, items) => (items && items.length
    ? [el('h3', { textContent: title }), el('ul', {}, ...items.map((t) => el('li', { textContent: t })))] : []);
  $('#whats-new-list').replaceChildren(...note.versions.flatMap((v) => [
    ...(note.versions.length > 1 ? [el('div', { className: 'whats-new-version', textContent: v.version })] : []),
    ...section('New', v.new), ...section('Fixes', v.fixes),
  ]));
  $('#whats-new').classList.remove('hidden');
}).catch(() => {});
$('#whats-new-ok').addEventListener('click', () => {
  $('#whats-new').classList.add('hidden');
  window.moonshine.whatsNewSeen();
});

// The stars behind the window drift a few pixels against the cursor (still when the system asks for less motion)
(() => {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const REACH = 12; // furthest the stars move, in pixels
  const root = document.documentElement.style;
  let goal = { x: 0, y: 0 };
  let at = { x: 0, y: 0 };
  let running = false;
  const step = () => {
    at = { x: at.x + (goal.x - at.x) * 0.08, y: at.y + (goal.y - at.y) * 0.08 };
    root.setProperty('--star-x', `${at.x.toFixed(2)}px`);
    root.setProperty('--star-y', `${at.y.toFixed(2)}px`);
    running = Math.abs(goal.x - at.x) > 0.02 || Math.abs(goal.y - at.y) > 0.02;
    if (running) requestAnimationFrame(step);
  };
  addEventListener('mousemove', (e) => {
    goal = { x: -(e.clientX / innerWidth - 0.5) * 2 * REACH, y: -(e.clientY / innerHeight - 0.5) * 2 * REACH };
    if (!running) { running = true; requestAnimationFrame(step); }
  }, { passive: true });
})();
