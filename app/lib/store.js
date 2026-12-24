// Persistent Moonshine settings in %APPDATA%\Moonshine\settings.json.
// Secrets are encrypted with Windows DPAPI through Electron's safeStorage.
const fs = require('fs');
const path = require('path');
const { app, safeStorage } = require('electron');

const defaults = {
  apolloUser: '',
  apolloPassword: '', // DPAPI-encrypted, base64
  // Host device UUID -> { user }: the Tailscale user a paired device belongs to, shown in the Devices list
  pairedDevices: {},
  recentHosts: [],
  // "network|PC" -> { mbps, at }: a lower stream bitrate that worked better on that network last time
  networkQuality: {},
  // Host uuid -> the name you gave that PC in Moonshine (shown instead of its own name)
  pcNames: {},
  pcNamesSynced: [],
  // Show a notification when a friend comes online or starts hosting
  joinNotice: true, // show a popup when someone joins a stream on this PC
  joinSoundOn: true, // and play a sound with it
  joinSound: 'aurora', // which one (renderer/sounds.js)
  // Voice calls: microphone and speaker ids ('' = the Windows default), noise suppression, the Ctrl+Shift+M mute key,
  // each person's volume (user id -> 0 to 2), and the Moonshine button over a stream
  callMic: '',
  callSpeaker: '',
  callNoise: true,
  callMuteKey: true,
  callVolumes: {},
  streamButtonOn: false,
  // Where the stream button was dragged to: its distance from the top-right corner of the stream window (null: the corner)
  streamButtonSpot: null,
  friendAlerts: true,
  // Tell friends what game you're playing or hosting
  shareGame: true,
  // Show what you're streaming on your Discord profile, with a Join button for friends
  discordStatus: true,
  // Quick messages with friends, kept on this PC only: username -> [{ mine, text, at }] (newest last)
  messages: {},
  // Unread quick messages: username -> count
  unread: {},
  // Moonshine account (friends service): this PC's sign-in token (DPAPI-encrypted) and username
  serviceToken: '',
  serviceUsername: '',
  // Friends' PCs reached by direct connection: host uuid -> { ip, offset, hostBase }. Keeps each one's
  // stand-in address (127.77.x.y:port) the same, so the player's saved PC stays valid.
  tunnelHosts: {},
  updateEvery: 'day', // how often to look for a new version besides at startup: day, 3days, week or launch
  updateNotified: '', // the newest version a "new version" balloon was shown for
  whatsNewSeen: '', // the version whose "What's new" note was last shown (none yet: a fresh install shows none)
  // What a newly paired device may do: 'controller' (start apps, controller only), 'full', 'watch'
  newDevicePerm: 'controller',
  // Host device uuids seen so far; any other device is new and gets newDevicePerm (null: not looked yet)
  accountGone: [], // paired devices (uuids) of an account that was deleted, for this PC to unpair once its host answers
  removedDevices: [], // names of your devices signed out of your account, for this PC to unpair once its host answers
  knownDevices: null,
  // Permissions changed for the length of one stream (uuid -> the saved permission to go back to once they disconnect)
  sessionPerm: {},
  inviteShareSaved: {}, // device uuid -> what it had before a one-window share limited it
  // This PC's host name and id as last seen running, so friends still see them while the host is starting or off
  lastHost: { name: '', uuid: '' },
  hostingOff: false, // hosting turned off by hand: the host keeps running but is closed to everyone
  launchApps: {}, // account name (lower case) -> true: that person may launch any app, not just join the whole PC (off by default)
  fileBypass: {}, // account name (lower case) -> true: that person's files need no asking and may be accepted by themselves
  // The devices that could stream without asking before hosting was turned off (uuid -> true), to let them again afterwards
  pauseSkipped: {},
  // Do not disturb: until when (ms; -1 until turned off; 0 off)
  dndUntil: 0,
  settingsSync: {}, // synced setting name -> the service's time for the value this PC last agreed with (lib/settings-sync.js)
  volumeSynced: [], // host uuids whose boost the friends service has (see syncVolumes)
  volumeBoost: {}, // host uuid (or address) -> how much louder its stream plays, 1 to 10
  invites: {}, // one-time invite links this PC made: id -> { id, url (until used), status, guestName, guestDevice, guestUuid, ... }
  guestInvite: null, // the invite this PC joined as a guest: { invite, host: { device, uuid, port, name, user } } (its login is a secret)
  friendPcsPaired: {}, // friends' host uuids this PC has paired with (to tell, while they're off)
  streamSettings: {},
  hostMacs: {}, // host uuid -> network (MAC) address, learned while the PC was on this network, to wake it later
  hostStreamSettings: {}, // host uuid (or address) -> { name, values: the stream settings that PC overrides }
  startAtLogin: false,
  startTab: 'friends', // the tab Moonshine opens on
};

let data = null;

function file() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function load() {
  if (data) return data;
  try {
    data = { ...defaults, ...JSON.parse(fs.readFileSync(file(), 'utf8')) };
  } catch {
    data = { ...defaults };
  }
  return data;
}

function save() {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(data, null, 2));
}

function get(key) {
  return load()[key];
}

const listeners = [];
const onSet = (fn) => listeners.push(fn);

function set(key, value) {
  load()[key] = value;
  save();
  for (const fn of listeners) fn(key);
}

function getSecret(key) {
  const value = get(key);
  if (!value) return '';
  return safeStorage.decryptString(Buffer.from(value, 'base64'));
}

function setSecret(key, value) {
  set(key, safeStorage.encryptString(value).toString('base64'));
}

module.exports = { get, set, onSet, getSecret, setSecret };
