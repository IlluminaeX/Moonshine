// Settings that follow your Moonshine account: change one here and your other PCs (and the browser player) get
// it. Only preferences that mean the same everywhere are shared; anything tied to this PC's screen, devices or
// folders is not. The service keeps { name: { v: value, t: time } } and the newest change to each name wins.
const store = require('./store');
const streamSettings = require('./stream-settings');
const service = require('./friends-service');

const TOP = ['joinNotice', 'joinSoundOn', 'joinSound', 'callNoise', 'callMuteKey', 'streamButtonOn', 'friendAlerts', 'shareGame', 'discordStatus'];
const STREAM = ['fps', 'bitrateMbps', 'overlayMode', 'overlayCorner', 'overlayOpacity', 'muteOnFocusLoss', 'immersive', 'autoReconnect'];
const NAMES = [...TOP, ...STREAM];
const EVERY_MS = 15 * 60 * 1000;
const PUSH_DELAY_MS = 1500;

const read = (name) => {
  const v = TOP.includes(name) ? store.get(name) : streamSettings.get()[name];
  return name === 'overlayOpacity' ? Number(v) : v;
};
const write = (name, value) => (TOP.includes(name) ? store.set(name, value) : streamSettings.set({ [name]: value }));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

let applying = false;
let snapshot = null; // what each name held when we last looked, to see which ones the person changed
let pushTimer = null;
const waiting = new Set();

const stamps = () => store.get('settingsSync') || {};
const remember = (name, t) => store.set('settingsSync', { ...stamps(), [name]: t });

async function push(names) {
  if (!names.length || !service.signedIn()) return;
  const changes = {};
  for (const n of names) changes[n] = read(n);
  const { settings } = await service.saveSettings(changes);
  for (const n of names) if (settings[n]) remember(n, settings[n].t);
}

/** Bring this PC and the account in line: newer remote values are applied here, local changes go up. */
async function sync() {
  if (!service.signedIn()) return;
  const { settings: remote } = await service.getSettings();
  const up = [];
  applying = true;
  try {
    for (const n of NAMES) {
      const r = remote[n];
      if (!r) up.push(n); // the account has nothing yet: this PC's value starts it
      else if (r.t > (stamps()[n] || 0)) { if (!same(read(n), r.v)) write(n, r.v); remember(n, r.t); }
      else if (!same(read(n), r.v)) up.push(n); // changed here since the last sync
    }
  } finally { applying = false; }
  snapshot = Object.fromEntries(NAMES.map((n) => [n, read(n)]));
  await push(up);
}

function changed() {
  if (applying || !snapshot) return;
  for (const n of NAMES) {
    const now = read(n);
    if (!same(now, snapshot[n])) { snapshot[n] = now; waiting.add(n); }
  }
  if (!waiting.size || pushTimer) return;
  pushTimer = setTimeout(() => {
    pushTimer = null;
    const names = [...waiting];
    waiting.clear();
    push(names).catch(() => names.forEach((n) => waiting.add(n)));
  }, PUSH_DELAY_MS);
}

function start() {
  store.onSet((key) => { if (key === 'streamSettings' || TOP.includes(key)) changed(); });
  const run = () => sync().catch(() => {});
  setTimeout(run, 8000);
  setInterval(run, EVERY_MS).unref();
  return run;
}

module.exports = { start, sync };
