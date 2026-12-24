const $ = (sel) => document.querySelector(sel);
let state = null;
let confirmLeave = false;
let seen = 0; // messages read before the bar was minimised
let sleepTimer = 0; // dims the bar a while after the last news

function paintLog(messages) {
  const log = $('#pb-log');
  const stick = log.scrollTop + log.clientHeight >= log.scrollHeight - 24;
  log.replaceChildren(...messages.map((m) => {
    const line = document.createElement('div');
    line.className = m.name ? 'pb-msg' : 'pb-note';
    if (m.name) {
      const who = document.createElement('b');
      who.textContent = m.name + (m.host ? ' (host)' : '') + ': ';
      line.append(who, document.createTextNode(m.text));
    } else {
      line.textContent = m.text;
    }
    return line;
  }));
  if (stick) log.scrollTop = log.scrollHeight;
}

function paintPeople() {
  const box = $('#pb-people-list');
  if (!state) return;
  box.replaceChildren(...state.members.map((m) => {
    const row = document.createElement('div');
    row.className = 'pb-person';
    const name = document.createElement('span');
    name.textContent = m.username + (m.muted ? ' (muted)' : '');
    row.append(name);
    const report = document.createElement('button');
    report.type = 'button';
    report.className = 'secondary pb-small';
    report.textContent = 'Report';
    report.addEventListener('click', async () => {
      report.disabled = true;
      await window.moonshineBar.report(m.user).catch(() => {});
      report.textContent = 'Reported';
    });
    row.append(report);
    return row;
  }));
}

const setMinimized = (on) => document.body.classList.toggle('pb-min', on);

function toggleMinimized() {
  const on = !document.body.classList.contains('pb-min');
  seen = state ? (state.messages || []).length : 0;
  setMinimized(on);
  window.moonshineBar.minimize(on).catch(() => {});
}

window.moonshineBar.onState((s) => {
  const wasMin = document.body.classList.contains('pb-min');
  if (s.minimized !== wasMin) { setMinimized(s.minimized); seen = (s.messages || []).length; }
  state = s;
  const unread = s.minimized ? Math.max(0, (s.messages || []).length - seen) : 0;
  $('#pb-title').textContent = s.title || 'Party';
  $('#pb-sub').textContent = ` · ${s.players}/${s.max}${s.role === 'host' ? ' · you host' : s.hostName ? ` · ${s.hostName}` : ''}`;
  $('#pb-badge').textContent = unread > 9 ? '9+' : String(unread);
  $('#pb-badge').classList.toggle('hidden', !unread);
  $('#pb-leave').textContent = s.role === 'host' ? 'Close' : 'Leave';
  paintLog(s.messages || []);
  if (!$('#pb-people-list').classList.contains('hidden')) paintPeople();
  document.body.classList.add('pb-awake');
  clearTimeout(sleepTimer);
  sleepTimer = setTimeout(() => document.body.classList.remove('pb-awake'), 8000);
});

$('#pb-people').addEventListener('click', () => {
  const box = $('#pb-people-list');
  box.classList.toggle('hidden');
  if (!box.classList.contains('hidden')) paintPeople();
});
$('#pb-min').addEventListener('click', toggleMinimized);
$('#pb-dot').addEventListener('click', toggleMinimized);
$('#pb-leave').addEventListener('click', async (e) => {
  if (!confirmLeave) {
    confirmLeave = true;
    e.target.textContent = 'Sure?';
    setTimeout(() => { confirmLeave = false; if (state) e.target.textContent = state.role === 'host' ? 'Close' : 'Leave'; }, 3000);
    return;
  }
  await window.moonshineBar.leave().catch(() => {});
});

const input = $('#pb-input');
input.addEventListener('focus', () => { document.body.classList.add('pb-awake'); });
$('#pb-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  await window.moonshineBar.say(text).catch(() => {});
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { input.blur(); }
});
document.addEventListener('mouseenter', () => document.body.classList.add('pb-awake'));
