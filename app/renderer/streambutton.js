// The Moonshine button over a stream: a round button that fades when idle, opening a panel with the call and the stream's controls.
const $ = (sel) => document.querySelector(sel);
const api = window.moonshineButton;
const IDLE_MS = 3000;

let state = null;
let idle = null;
let height = 0; // the panel's height the window was last asked for
let picking = false; // the list of friends to call is open

function awake() {
  document.body.classList.add('sb-awake');
  clearTimeout(idle);
  idle = setTimeout(() => { if (!state || !state.expanded) document.body.classList.remove('sb-awake'); }, IDLE_MS);
}
document.addEventListener('mousemove', awake);
document.addEventListener('mouseenter', awake);

function button(text, title, fn, cls = 'secondary sb-small') {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = cls;
  b.textContent = text;
  b.title = title;
  b.addEventListener('click', fn);
  return b;
}

function paintCall() {
  const box = $('#sb-call');
  const call = state.call;
  const rows = [];
  if (call) {
    const title = document.createElement('div');
    title.className = 'sb-callhead';
    title.textContent = call.kind === 'party' ? `Voice · ${call.title || 'party'}` : call.status === 'live' ? 'In a call' : call.status === 'reconnecting' ? 'Reconnecting…' : 'Calling…';
    rows.push(title);
    const people = [{ name: 'You', speaking: call.speaking, muted: call.muted, deafened: call.deafened }, ...call.people];
    for (const p of people) {
      const row = document.createElement('div');
      row.className = `sb-person${p.speaking ? ' speaking' : ''}`;
      const dot = document.createElement('span');
      dot.className = 'sb-talk';
      const name = document.createElement('span');
      name.className = 'sb-pname';
      name.textContent = p.name;
      const flag = document.createElement('span');
      flag.className = 'sb-flag';
      flag.textContent = p.deafened ? 'deafened' : p.muted ? 'muted' : '';
      row.append(dot, name, flag);
      rows.push(row);
    }
    for (const name of call.ringing) {
      const row = document.createElement('div');
      row.className = 'sb-person dim';
      row.textContent = `Calling ${name}…`;
      rows.push(row);
    }
    const controls = document.createElement('div');
    controls.className = 'sb-controls';
    controls.append(
      button(call.muted ? 'Unmute' : 'Mute', 'Ctrl+Shift+M', () => api.mute(!call.muted), call.muted ? 'sb-small' : 'secondary sb-small'),
      button(call.deafened ? 'Undeafen' : 'Deafen', 'Stop hearing everyone', () => api.deafen(!call.deafened), call.deafened ? 'sb-small' : 'secondary sb-small'),
      button(call.kind === 'party' ? 'Leave voice' : 'Hang up', '', () => api.hangup(), 'danger sb-small'));
    rows.push(controls);
  }
  if (state.friends.length && (!call || call.kind === 'friend')) {
    // A list in the panel, not a drop-down: this window never takes focus, so a native menu can't open
    rows.push(button(call ? 'Add a friend…' : 'Call a friend…', 'Call a friend', () => { picking = !picking; paint(); }));
    if (picking) {
      const list = document.createElement('div');
      list.className = 'sb-friends';
      list.append(...state.friends.map((f) => button(f.nickname || f.username, '', () => { picking = false; api.call(f.username); })));
      rows.push(list);
    }
  }
  box.replaceChildren(...rows);
}

function paint() {
  document.body.classList.toggle('sb-open', state.expanded);
  $('#sb-panel').classList.toggle('hidden', !state.expanded);
  $('#sb-dot').classList.toggle('hidden', !state.call);
  $('#sb-dot').classList.toggle('talking', Boolean(state.call && state.call.speaking));
  if (!state.expanded) return;
  $('#sb-title').textContent = !state.streaming ? 'Voice call' : state.app ? `${state.app} on ${state.host}` : 'Streaming';
  $('#sb-boost').parentElement.classList.toggle('hidden', !state.streaming);
  $('#sb-end').classList.toggle('hidden', !state.streaming);
  for (const id of ['immersive']) {
    $(`#sb-${id}-row`).classList.toggle('hidden', !state.streaming);
    if (document.activeElement !== $(`#sb-${id}`)) $(`#sb-${id}`).checked = Boolean(state.immersive);
  }
  const slider = $('#sb-boost');
  if (document.activeElement !== slider) slider.value = state.boost || 1;
  paintCall();
  // The window grows to fit its panel
  requestAnimationFrame(() => {
    const want = document.body.scrollHeight + 4;
    if (Math.abs(want - height) > 2) { height = want; api.expand(true, want); }
  });
}

api.onState((s) => { state = s; paint(); });
$('#sb-orb').addEventListener('click', () => { awake(); height = 0; picking = false; api.expand(!state.expanded, 200); });
$('#sb-close').addEventListener('click', () => { picking = false; api.expand(false); });
$('#sb-boost').addEventListener('input', (e) => api.boost(Number(e.target.value)));
$('#sb-immersive').addEventListener('change', (e) => api.control('immersive', e.target.checked));
$('#sb-open').addEventListener('click', () => api.open());
$('#sb-end').addEventListener('click', () => api.end());
awake();
