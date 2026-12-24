// Voice calls in the main window: the call bar (who is in it, mute, deafen, add a friend, hang up), the ring
// list for calls you haven't answered yet, the Call button for friend cards, and Settings > Voice.
// The calling itself happens in lib/calls.js and the hidden voice window; this only shows it.
'use strict';

(() => {
  const calls = window.moonshine.calls;
  let call = null; // lib/calls.js view(), or null
  let ringing = []; // [{ call, from }]
  let tick = null;
  let open = ''; // peer whose volume slider is showing

  const mmss = (ms) => {
    const s = Math.max(0, Math.floor(ms / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };

  const button = (text, title, fn, cls = 'secondary small') => {
    const b = el('button', { className: cls, textContent: text, title });
    b.addEventListener('click', () => fn(b));
    return b;
  };

  function personRow(p, isYou) {
    const face = avatarFor(p.name, p.name, p.photo || (p.avatar ? { user: p.name, version: p.avatar } : null));
    face.classList.toggle('speaking', p.speaking);
    const row = el('div', { className: 'call-person' },
      face,
      el('div', { className: 'call-name', textContent: p.name }),
      el('div', { className: 'call-flags', textContent: p.deafened ? 'deafened' : p.muted ? 'muted' : '' }));
    const wrap = el('div', {}, row);
    if (isYou) return wrap;
    row.classList.add('clickable');
    row.addEventListener('click', () => { open = open === p.peer ? '' : p.peer; paint(); });
    if (open === p.peer) {
      const slider = el('input', { type: 'range', min: 0, max: 2, step: 0.05, value: p.volume, title: 'How loud this person is for you' });
      slider.addEventListener('input', () => calls.volume(p.user, Number(slider.value)));
      wrap.append(el('label', { className: 'call-volume' }, el('span', { textContent: 'Their volume' }), slider));
    }
    return wrap;
  }

  /** Friends you could add to the call right now. */
  function addable() {
    const inCall = new Set(((call && call.people) || []).map((p) => p.name).concat((call && call.ringing) || []));
    return ((lastFriendsService && lastFriendsService.friends) || []).filter((f) => f.online && f.canCall && !inCall.has(f.username));
  }

  function paint() {
    const bar = $('#call-bar');
    clearInterval(tick);
    if (!call && !ringing.length) { bar.classList.add('hidden'); return; }
    bar.classList.remove('hidden');
    const children = [];
    for (const r of ringing) {
      children.push(el('div', { className: 'call-ring' },
        el('div', { className: 'call-name', textContent: `${r.from} is calling…` }),
        button('Answer', 'Join the call', () => calls.answer(r.call, true), 'small'),
        button('Decline', 'Say no', () => calls.answer(r.call, false))));
    }
    if (call) {
      const title = el('div', { className: 'call-title' });
      const setTitle = () => {
        const group = call.people.length + call.ringing.length > 1;
        const base = call.kind === 'party' ? `Voice · ${call.title || 'party'}` : group ? 'Group call' : 'Call';
        title.textContent = call.status === 'live' && call.since ? `${base} · ${mmss(Date.now() - call.since)}`
          : call.status === 'reconnecting' ? 'Reconnecting…' : call.status === 'connecting' ? 'Connecting…' : base;
      };
      setTitle();
      tick = setInterval(setTitle, 1000);
      children.push(title);
      if (call.micError) children.push(el('p', { className: 'hint warn', textContent: call.micError }));
      const me = lastFriendsService; // your own picture, from the friends list
      const photo = me && me.username && me.avatar ? { user: me.username, version: me.avatar } : null;
      children.push(personRow({ peer: '', user: 0, name: 'You', photo, muted: call.muted, deafened: call.deafened, speaking: call.speaking, volume: 1 }, true),
        ...call.people.map((p) => personRow(p, false)));
      for (const name of call.ringing) children.push(el('div', { className: 'call-person dim' }, el('div', { className: 'call-name', textContent: `Calling ${name}…` })));
      const controls = el('div', { className: 'call-controls' },
        button(call.muted ? 'Unmute' : 'Mute', calls.muteHint ?? 'Ctrl+Shift+M', () => calls.mute(!call.muted), call.muted ? 'small' : 'secondary small'),
        button(call.deafened ? 'Undeafen' : 'Deafen', 'Stop hearing everyone (this also mutes you)', () => calls.deafen(!call.deafened), call.deafened ? 'small' : 'secondary small'));
      if (call.kind === 'friend' && call.people.length + call.ringing.length < 9) {
        const friends = addable();
        if (friends.length) {
          const pick = el('select', { title: 'Add a friend to this call' }, el('option', { value: '', textContent: 'Add a friend…' }),
            ...friends.map((f) => el('option', { value: f.username, textContent: f.nickname || f.username })));
          pick.addEventListener('change', async () => {
            if (!pick.value) return;
            const res = await calls.invite(pick.value);
            if (!res.ok) toast(res.message);
          });
          controls.append(pick);
        }
      }
      controls.append(button(call.kind === 'party' ? 'Leave voice' : 'Hang up', '', () => calls.leave(), 'danger small'));
      children.push(controls);
    }
    bar.replaceChildren(...children);
  }

  calls.onState((v) => { call = v; if (!v) open = ''; paint(); updatePartyVoice(); });
  calls.onRinging((list) => { ringing = list; paint(); });
  calls.state().then((s) => { call = s.call; ringing = s.ringing; paint(); });

  const partyVoice = (party) => {
    const mine = call && call.kind === 'party';
    const b = button(mine ? 'Leave voice' : 'Join voice', mine ? 'Leave the party’s voice chat' : 'Talk to everyone in the party. Your microphone is on once you join.',
      () => (mine ? calls.leave() : calls.joinParty().then((r) => { if (!r.ok) toast(r.message); })), mine ? 'secondary' : '');
    b.dataset.voice = '1';
    return b;
  };
  /** The Join voice button follows the call, without redrawing the whole party. */
  function updatePartyVoice() {
    const old = document.querySelector('[data-voice]');
    if (old) old.replaceWith(partyVoice());
  }

  window.callUi = {
    /** The Call button for a friend's card (or "Add to call" while you are in one). */
    friendButton(account, title) {
      if (!account.online || !account.canCall) return null;
      const adding = call && call.kind === 'friend';
      const label = adding ? `Add ${title} to the call` : `Start a voice call with ${title}`;
      const b = iconButton('call', label, async () => {
        if (adding) {
          const res = await calls.invite(account.username);
          if (!res.ok) toast(res.message);
        } else {
          b.disabled = true;
          const res = await calls.start([account.username]);
          b.disabled = false;
          if (!res.ok) toast(res.message);
        }
      });
      return b;
    },
    partyButton(party) {
      return party.role !== 'host' && party.status !== 'in' ? null : partyVoice(party);
    },
  };

  // ---- Settings > Voice -------------------------------------------------------------------------------

  const fill = (select, list, current, fallback) => {
    select.replaceChildren(el('option', { value: '', textContent: fallback }), ...list.map((d) => el('option', { value: d.id, textContent: d.name })));
    select.value = list.some((d) => d.id === current) ? current : '';
  };
  const save = (c) => calls.setSettings(c);
  let testing = false;
  const stopTest = () => {
    if (!testing) return;
    testing = false;
    calls.test(false);
    $('#voice-test').textContent = 'Test microphone';
    $('#voice-meter-fill').style.width = '0';
  };

  async function loadVoice() {
    const [s, d] = await Promise.all([calls.getSettings(), calls.devices()]);
    fill($('#voice-mic'), d.inputs, s.mic, calls.defaultName || 'Windows default');
    fill($('#voice-speaker'), d.outputs, s.speaker, calls.defaultName || 'Windows default');
    $('#voice-noise').checked = s.noise;
    if (!$('#voice-mutekey')) return; // the browser page has neither
    $('#voice-mutekey').checked = s.muteKey;
    $('#voice-streambutton').checked = s.streamButton;
  }
  window.callUi.loadVoice = () => loadVoice().catch(() => {});
  $('#voice-mic').addEventListener('change', (e) => save({ mic: e.target.value }));
  $('#voice-speaker').addEventListener('change', (e) => save({ speaker: e.target.value }));
  $('#voice-noise').addEventListener('change', (e) => save({ noise: e.target.checked }));
  $('#voice-mutekey')?.addEventListener('change', (e) => save({ muteKey: e.target.checked }));
  $('#voice-streambutton')?.addEventListener('change', (e) => save({ streamButton: e.target.checked }));
  $('#voice-test').addEventListener('click', async () => {
    if (testing) { stopTest(); return; }
    testing = true;
    $('#voice-test').textContent = 'Stop test';
    await calls.test(true);
  });
  calls.onLevel((level) => { $('#voice-meter-fill').style.width = `${Math.round(level * 100)}%`; });
  for (const tab of document.querySelectorAll('.tab')) {
    tab.addEventListener('click', () => { if (tab.dataset.tab === 'settings') loadVoice().catch(() => {}); else stopTest(); });
  }
})();
