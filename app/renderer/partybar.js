const $ = (sel) => document.querySelector(sel);
let state = null;
let confirmLeave = false;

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

window.moonshineBar.onState((s) => {
  state = s;
  $('#pb-title').textContent = s.title || 'Party';
  $('#pb-sub').textContent = ` · ${s.players}/${s.max}${s.role === 'host' ? ' · you host' : s.hostName ? ` · ${s.hostName}` : ''}`;
  $('#pb-leave').textContent = s.role === 'host' ? 'Close' : 'Leave';
  paintLog(s.messages || []);
  if (!$('#pb-people-list').classList.contains('hidden')) paintPeople();
  document.body.classList.add('pb-awake');
  clearTimeout(window.pbSleep);
  window.pbSleep = setTimeout(() => document.body.classList.remove('pb-awake'), 8000);
});

$('#pb-people').addEventListener('click', () => {
  const box = $('#pb-people-list');
  box.classList.toggle('hidden');
  if (!box.classList.contains('hidden')) paintPeople();
});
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
input.addEventListener('mousedown', () => { window.moonshineBar.typing(true); });
input.addEventListener('blur', () => { window.moonshineBar.typing(false); });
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
