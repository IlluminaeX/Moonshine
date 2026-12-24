// Beta features: new things that work but haven't had much real-world use yet. Each one is off until
// turned on in the Beta tab, and the app behaves as it always did while it is off.
const store = require('./store');

const features = [
  {
    id: 'fullColor',
    name: 'Full color',
    description: 'Sends every bit of color, so small colored text and thin lines look as sharp as on the PC itself. Good for desktop work; in games you’ll hardly notice. It needs more bandwidth, and a graphics card that supports it on both PCs (mostly newer NVIDIA and Intel ones). If either can’t do it, the stream uses normal color. Only for streams you watch on this PC.',
  },
];

const state = () => store.get('beta') || {};
const isOn = (id) => state()[id] === true;

/** Every beta feature with whether it is on. */
function list() {
  return features.map((f) => ({ ...f, on: isOn(f.id) }));
}

function set(id, on) {
  if (!features.some((f) => f.id === id)) throw new Error('Unknown beta feature.');
  store.set('beta', { ...state(), [id]: Boolean(on) });
}

module.exports = { list, set, isOn };
