// The Moonshine button over a stream: a round button that fades when idle, opening a panel with the call and the stream's controls.
const $ = (sel) => document.querySelector(sel);
const api = window.moonshineButton;
const IDLE_MS = 3000;

let state = null;
let idle = null;
let height = 0; // the panel's height the window was last asked for
let picking = false; // the list of friends to call is open

// The window covers a big empty area, so clicks pass through it except over the moon and the panel
let over = false;
let holding = false;
document.addEventListener('mousemove', (e) => {
  const t = document.elementFromPoint(e.clientX, e.clientY);
  const now = holding || Boolean(t && t.closest('#sb-orb, #sb-panel'));
  if (now !== over) { over = now; api.interactive(now); }
});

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
  document.body.classList.toggle('sb-up', state.flip.up);
  document.body.classList.toggle('sb-left', state.flip.left);
  $('#sb-panel').classList.toggle('hidden', !state.expanded);
  $('#sb-dot').classList.toggle('hidden', !state.call);
  $('#sb-dot').classList.toggle('talking', Boolean(state.call && state.call.speaking));
  if (!state.expanded) return;
  $('#sb-title').textContent = !state.streaming ? 'Voice call' : state.app ? `${state.app} on ${state.host}` : 'Streaming';
  for (const id of ['sb-boost-row', 'sb-end', 'sb-options', 'sb-hide']) $(`#${id}`).classList.toggle('hidden', !state.streaming);
  for (const chip of document.querySelectorAll('.sb-chip')) {
    const on = state[chip.dataset.control];
    chip.classList.toggle('on', on === true);
    chip.setAttribute('aria-pressed', String(on === true));
    chip.disabled = on === null; // the player hasn't said how this stands yet
  }
  const slider = $('#sb-boost');
  if (document.activeElement !== slider) slider.value = state.boost || 1;
  paintCall();
  // The window grows to fit its panel
  requestAnimationFrame(() => {
    const want = $('#sb-panel').offsetHeight + 56 + 4; // the moon's row above or below it
    if (Math.abs(want - height) > 2) { height = want; api.expand(true, want); }
  });
}

api.onState((s) => { state = s; paint(); });
// The moon opens the panel on a click and moves when dragged (a few pixels of wobble still count as a click)
let press = null;
$('#sb-orb').addEventListener('pointerdown', (e) => {
  press = { x: e.screenX, y: e.screenY, moved: false };
  holding = true;
  $('#sb-orb').setPointerCapture(e.pointerId);
});
$('#sb-orb').addEventListener('pointermove', (e) => {
  if (!press) return;
  const dx = e.screenX - press.x;
  const dy = e.screenY - press.y;
  if (!press.moved && Math.hypot(dx, dy) < 5) return;
  press.moved = true;
  api.drag(dx, dy);
});
$('#sb-orb').addEventListener('pointerup', () => {
  const dragged = press && press.moved;
  press = null;
  holding = false;
  if (dragged) { api.dragEnd(); return; }
  awake(); height = 0; picking = false; api.expand(!state.expanded, 200);
});
$('#sb-orb').addEventListener('dblclick', () => api.resetSpot());
for (const chip of document.querySelectorAll('.sb-chip')) chip.addEventListener('click', () => api.control(chip.dataset.control, !state[chip.dataset.control]));
$('#sb-hide').addEventListener('click', () => api.hide());
$('#sb-close').addEventListener('click', () => { picking = false; api.expand(false); });
$('#sb-boost').addEventListener('input', (e) => api.boost(Number(e.target.value)));
$('#sb-open').addEventListener('click', () => api.open());
$('#sb-end').addEventListener('click', () => api.end());
awake();
