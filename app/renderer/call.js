// The voice engine: a hidden window that holds the microphone and one WebRTC connection to each other
// person in the call. lib/calls.js tells it who is there and passes the set-up messages between it and
// the call room; the voice itself goes straight between the devices (or through the relay).
// Echo cancellation, noise suppression and automatic gain come from the browser's own voice processing.
'use strict';

const api = window.moonshineCall;
const SPEAKING_LEVEL = 0.015; // loudness (RMS) above which someone counts as speaking
const SPEAKING_HOLD_MS = 350; // keep the ring lit a moment between words

let cfg = { iceServers: [], mic: '', speaker: '', noiseSuppression: true, muted: false, deafened: false, volumes: {} };
let ctx = null;
let output = null; // everyone's voices go through this (deafen = 0)
let mic = null; // { stream, track, analyser }
let micWanted = false; // in a call or testing
let micLoading = null;
let testing = false;
const peers = new Map(); // peer id -> { pc, user, initiator, pending: [candidates], audio, gain, analyser, heard }
let lastSpeaking = '';
let meHeard = 0;

function audio() {
  if (!ctx) {
    ctx = new AudioContext({ latencyHint: 'interactive' });
    output = ctx.createGain();
    output.connect(ctx.destination);
    applySpeaker();
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
}

function applySpeaker() {
  if (!ctx || typeof ctx.setSinkId !== 'function') return;
  ctx.setSinkId(cfg.speaker || '').catch(() => ctx.setSinkId('').catch(() => {}));
}

function rms(analyser) {
  const data = new Float32Array(analyser.fftSize);
  analyser.getFloatTimeDomainData(data);
  let sum = 0;
  for (const v of data) sum += v * v;
  return Math.sqrt(sum / data.length);
}

function analyserFor(source) {
  const analyser = audio().createAnalyser();
  analyser.fftSize = 512;
  source.connect(analyser);
  return analyser;
}

// ---- the microphone ---------------------------------------------------------------------------------

async function openMic() {
  const constraints = (deviceId) => ({
    audio: {
      deviceId: deviceId ? { exact: deviceId } : undefined,
      echoCancellation: true,
      noiseSuppression: cfg.noiseSuppression,
      autoGainControl: true,
      channelCount: 1,
      sampleRate: 48000,
      // Newer Chromium can isolate the voice from everything else (keyboard, fans, a TV); older ones ignore these
      voiceIsolation: cfg.noiseSuppression,
      advanced: cfg.noiseSuppression ? [{ googNoiseSuppression: true }, { googNoiseSuppression2: true }, { googHighpassFilter: true }] : [],
    },
  });
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia(constraints(cfg.mic));
  } catch (err) {
    if (!cfg.mic) throw err;
    stream = await navigator.mediaDevices.getUserMedia(constraints('')); // the chosen one was unplugged
  }
  const track = stream.getAudioTracks()[0];
  track.addEventListener('ended', () => { if (mic && mic.track === track) reopenMic(); });
  return { stream, track, analyser: analyserFor(audio().createMediaStreamSource(stream)) };
}

function micEnabled() {
  return !cfg.muted && !cfg.deafened;
}

async function ensureMic() {
  if (mic) return mic;
  if (!micLoading) {
    micLoading = openMic().then((m) => {
      micLoading = null;
      if (!micWanted) { m.track.stop(); return null; }
      mic = m;
      mic.track.enabled = micEnabled() || testing;
      for (const p of peers.values()) attachMic(p);
      sendDevices();
      return mic;
    }, (err) => {
      micLoading = null;
      api.send({ type: 'error', what: 'mic', message: micError(err) });
      return null;
    });
  }
  return micLoading;
}

function micError(err) {
  const name = err && err.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'Moonshine can’t use your microphone. In Windows Settings, open Privacy & security › Microphone and let desktop apps use it.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No microphone was found. Plug one in, or pick another in Settings › Voice.';
  if (name === 'NotReadableError') return 'Your microphone is busy or not working. Close other apps using it, or pick another in Settings › Voice.';
  return 'Moonshine couldn’t open your microphone.';
}

/** A new microphone (picked in Settings, or the old one unplugged): swap it in without redoing any connection. */
async function reopenMic() {
  const old = mic;
  mic = null;
  if (old) old.track.stop();
  if (!micWanted) return;
  const m = await ensureMic();
  if (m) for (const p of peers.values()) attachMic(p);
}

/** Put the microphone on this connection's audio (swapping tracks needs no new set-up). */
function attachMic(p) {
  if (!mic || !p.sender) return;
  p.sender.replaceTrack(mic.track).then(() => {
    const params = p.sender.getParameters();
    if (!params.encodings || !params.encodings.length) params.encodings = [{}];
    params.encodings[0].maxBitrate = VOICE_BITRATE;
    return p.sender.setParameters(params);
  }).catch(() => {});
}

// Chromium's default voice is thin (about 32 kbps): ask for clear speech at 64 kbps, mono, with loss repair on
const VOICE_BITRATE = 64000;
function clearVoice(desc) {
  const sdp = desc.sdp.replace(/(a=fmtp:\d+ [^\r\n]*useinbandfec=1)(?![^\r\n]*maxaveragebitrate)/g, `$1;maxaveragebitrate=${VOICE_BITRATE};stereo=0;sprop-stereo=0;usedtx=0`);
  return { type: desc.type, sdp };
}

function stopMicIfIdle() {
  micWanted = peers.size > 0 || testing || cfg.inCall;
  if (micWanted || !mic) return;
  mic.track.stop();
  mic = null;
}

// ---- the people in the call ---------------------------------------------------------------------------

async function addPeer({ peer, user, initiator }) {
  if (peers.has(peer)) dropPeer(peer);
  const pc = new RTCPeerConnection({ iceServers: cfg.iceServers, bundlePolicy: 'max-bundle' });
  const p = { pc, user, initiator, pending: [], audio: null, gain: null, analyser: null, heard: 0, sender: null };
  peers.set(peer, p);
  // One two-way audio line, set up once by whoever starts the connection (even before the mic is open);
  // the other side takes the same line when the offer comes in
  if (initiator) p.sender = pc.addTransceiver('audio', { direction: 'sendrecv' }).sender;
  pc.addEventListener('icecandidate', (e) => {
    if (e.candidate) api.send({ type: 'signal', to: peer, data: { candidate: e.candidate.toJSON() } });
  });
  pc.addEventListener('track', (e) => listen(p, e.streams[0] || new MediaStream([e.track])));
  pc.addEventListener('connectionstatechange', () => {
    api.send({ type: 'peer-state', peer, state: pc.connectionState });
    // A network change: whoever started the connection restarts it
    if (pc.connectionState === 'failed' && p.initiator) offer(peer, p, true);
  });
  micWanted = true;
  const m = await ensureMic();
  if (m && peers.get(peer) === p) attachMic(p);
  if (initiator && peers.get(peer) === p) offer(peer, p, false);
}

async function offer(peer, p, iceRestart) {
  try {
    const desc = await p.pc.createOffer({ iceRestart });
    await p.pc.setLocalDescription(clearVoice(desc));
    api.send({ type: 'signal', to: peer, data: { sdp: p.pc.localDescription.toJSON() } });
  } catch { /* the call ended meanwhile */ }
}

/** Play someone's voice: through the shared output (deafen, speaker choice), at their own volume. */
function listen(p, stream) {
  if (p.audio) return;
  // Chromium only pulls a remote voice into Web Audio while a media element is also playing it
  p.audio = new Audio();
  p.audio.muted = true;
  p.audio.srcObject = stream;
  p.audio.play().catch(() => {});
  const source = audio().createMediaStreamSource(stream);
  p.gain = ctx.createGain();
  p.gain.gain.value = volumeOf(p.user);
  source.connect(p.gain);
  p.gain.connect(output);
  p.analyser = analyserFor(source);
}

function volumeOf(user) {
  const v = Number(cfg.volumes[String(user)]);
  return Number.isFinite(v) ? Math.min(2, Math.max(0, v)) : 1;
}

async function onSignal({ from, data }) {
  const p = peers.get(from);
  if (!p || !data) return;
  try {
    if (data.sdp) {
      await p.pc.setRemoteDescription(data.sdp);
      if (data.sdp.type === 'offer') {
        if (!p.sender) {
          const line = p.pc.getTransceivers().find((t) => t.receiver.track.kind === 'audio');
          if (line) { line.direction = 'sendrecv'; p.sender = line.sender; attachMic(p); }
        }
        await p.pc.setLocalDescription(clearVoice(await p.pc.createAnswer()));
        api.send({ type: 'signal', to: from, data: { sdp: p.pc.localDescription.toJSON() } });
      }
      for (const c of p.pending.splice(0)) await p.pc.addIceCandidate(c).catch(() => {});
    } else if (data.candidate) {
      if (p.pc.remoteDescription) await p.pc.addIceCandidate(data.candidate).catch(() => {});
      else p.pending.push(data.candidate);
    }
  } catch { /* a stale message from a connection that was replaced */ }
}

function dropPeer(peer) {
  const p = peers.get(peer);
  if (!p) return;
  peers.delete(peer);
  try { p.pc.close(); } catch { /* closed */ }
  if (p.audio) { p.audio.srcObject = null; }
  if (p.gain) { try { p.gain.disconnect(); } catch { /* gone */ } }
  stopMicIfIdle();
}

function endAll() {
  for (const peer of [...peers.keys()]) dropPeer(peer);
  cfg.inCall = false;
  stopMicIfIdle();
  lastSpeaking = '';
}

// ---- settings and devices -----------------------------------------------------------------------------

function configure(next) {
  const micChanged = ('mic' in next && next.mic !== cfg.mic) || ('noiseSuppression' in next && next.noiseSuppression !== cfg.noiseSuppression);
  const speakerChanged = 'speaker' in next && next.speaker !== cfg.speaker;
  cfg = { ...cfg, ...next, volumes: next.volumes || cfg.volumes };
  if (cfg.inCall) micWanted = true;
  if (output) output.gain.value = cfg.deafened ? 0 : 1;
  for (const p of peers.values()) if (p.gain) p.gain.gain.value = volumeOf(p.user);
  if (speakerChanged) applySpeaker();
  if (micChanged && mic) reopenMic();
  else if (mic) mic.track.enabled = micEnabled() || testing;
  if (cfg.inCall && !mic) ensureMic();
}

async function sendDevices() {
  try {
    let list = await navigator.mediaDevices.enumerateDevices();
    // Names show only once the microphone has been opened at least once
    if (!list.some((d) => d.kind === 'audioinput' && d.label) && !mic) {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true }).catch(() => null);
      if (s) { list = await navigator.mediaDevices.enumerateDevices(); s.getTracks().forEach((t) => t.stop()); }
    }
    const pick = (kind) => list.filter((d) => d.kind === kind && d.deviceId !== 'default' && d.deviceId !== 'communications')
      .map((d) => ({ id: d.deviceId, name: d.label || 'Unnamed device' }));
    api.send({ type: 'devices', inputs: pick('audioinput'), outputs: pick('audiooutput') });
  } catch {
    api.send({ type: 'devices', inputs: [], outputs: [] });
  }
}
navigator.mediaDevices.addEventListener('devicechange', sendDevices);

async function setTesting(on) {
  testing = Boolean(on);
  micWanted = testing || peers.size > 0 || cfg.inCall;
  if (testing) {
    const m = await ensureMic();
    if (m) m.track.enabled = true;
  } else {
    if (mic) mic.track.enabled = micEnabled();
    stopMicIfIdle();
  }
}

// ---- who is speaking ----------------------------------------------------------------------------------

setInterval(() => {
  const now = Date.now();
  const speaking = [];
  for (const [peer, p] of peers) {
    if (p.analyser && rms(p.analyser) > SPEAKING_LEVEL) p.heard = now;
    if (now - p.heard < SPEAKING_HOLD_MS) speaking.push(peer);
  }
  let level = 0;
  if (mic && mic.track.enabled) {
    level = rms(mic.analyser);
    if (level > SPEAKING_LEVEL) meHeard = now;
  }
  const me = now - meHeard < SPEAKING_HOLD_MS && Boolean(mic && mic.track.enabled);
  const key = `${me}|${speaking.join(',')}`;
  if (key !== lastSpeaking) {
    lastSpeaking = key;
    api.send({ type: 'speaking', me, peers: speaking });
  }
  if (testing) api.send({ type: 'level', level: Math.min(1, level * 6) });
}, 100);

api.onCommand((cmd) => {
  if (cmd.type === 'config') configure(cmd.config || {});
  else if (cmd.type === 'peer') addPeer(cmd);
  else if (cmd.type === 'signal') onSignal(cmd);
  else if (cmd.type === 'drop') dropPeer(cmd.peer);
  else if (cmd.type === 'reset') { for (const peer of [...peers.keys()]) dropPeer(peer); }
  else if (cmd.type === 'end') endAll();
  else if (cmd.type === 'devices') sendDevices();
  else if (cmd.type === 'test') setTesting(cmd.on);
});
api.send({ type: 'ready' });
