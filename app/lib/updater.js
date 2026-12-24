// In-app updates from Moonshine's GitHub releases.
//
// A release is tagged vX.Y.Z and carries the installer, Moonshine-Setup.exe, and its signature:
// JSON { version, sha256, signature }, an Ed25519 signature over
// "moonshine-update-v1:<version>:<sha256>" made by scripts/release.ps1 with a private key that never
// leaves the publisher's PC. The signature sits in the release notes as a hidden HTML comment,
// <!-- moonshine-update-sig: <base64 of the JSON> -->, which GitHub doesn't show on the page.
// A release can also attach it as Moonshine-Setup.exe.sig, which is used when the notes have none.
// Moonshine only installs a download whose hash and signature check out against the public key
// below and whose signed version is newer than its own, so a tampered or old installer is refused
// even if someone got hold of the GitHub account.
//
// Downloading: the installer is saved as <name>.part and continued from where it stopped after a dropped
// connection or a restart. A finished download that already checks out is not fetched again.
//
// Installing: a small hidden PowerShell helper (not elevated) runs the installer silently behind a
// Windows admin prompt while Moonshine stays open. The installer reports each step in a progress file,
// which Moonshine shows from 0 to 100. It does everything it can first (host, drivers, unpacking
// Moonshine's own files beside the old ones) and writes "100|close" last. Moonshine then quits at
// once, the installer only swaps the files in, and the helper starts Moonshine again the moment it is
// done. A declined prompt, or a failure before that point, leaves Moonshine open and unchanged.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { EventEmitter } = require('events');

const REPO = 'IlluminaeX/Moonshine';
const RELEASES_URL = process.env.MOONSHINE_UPDATE_URL || `https://api.github.com/repos/${REPO}/releases/latest`;
const ASSET = 'Moonshine-Setup.exe';
const PUBLIC_KEY = 'MCowBQYDK2VwAyEAKduWnNJU1yHWBfhZiGxcL8yCylYs3MOzvRszwPU85m4='; // Ed25519, SPKI DER in base64 (scripts/release.ps1 -NewKey)
const SIGNED_PREFIX = 'moonshine-update-v1';
const TICK_MS = 60 * 60 * 1000; // how often to see whether a check is due (also catches up after sleep)
const FIRST_CHECK_MS = 3 * 1000; // a check right as Moonshine starts
const SILENT_INSTALL_MS = 10 * 60 * 1000; // how long the Windows prompt may sit unanswered
const DOWNLOAD_TRIES = 4;
const RETRY_MS = 2000;

const events = new EventEmitter();
let fetchImpl = null; // electron's net.fetch (uses Windows' proxy settings); plain fetch in tests
let currentVersion = '0.0.0';
let state = { status: 'idle' }; // idle | checking | current | available | downloading | ready | installing | error
let checkTimer = null;
let downloading = null;
let lastChecked = 0; // when a check last got an answer from GitHub
let everyMs = () => 0; // how long between automatic checks (0: only at startup)

function setState(next) {
  state = { ...next, current: currentVersion };
  events.emit('state', state);
}

/** "1.2.10" > "1.2.9". Pre-release tags ("1.3.0-beta") count as older than the release. */
function compareVersions(a, b) {
  const parse = (v) => {
    const [main, pre] = String(v).replace(/^v/, '').split('-', 2);
    return { nums: main.split('.').map((n) => parseInt(n, 10) || 0), pre: pre || '' };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length, 3); i++) {
    const d = (x.nums[i] || 0) - (y.nums[i] || 0);
    if (d) return Math.sign(d);
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre < y.pre ? -1 : 1;
}

function verifySignature(sig, sha256) {
  try {
    const key = crypto.createPublicKey({ key: Buffer.from(PUBLIC_KEY, 'base64'), format: 'der', type: 'spki' });
    const message = Buffer.from(`${SIGNED_PREFIX}:${sig.version}:${sha256}`);
    return crypto.verify(null, message, key, Buffer.from(String(sig.signature || ''), 'base64'));
  } catch {
    return false;
  }
}

async function getJson(url) {
  const res = await fetchImpl(url, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Moonshine-updater' },
    cache: 'no-store',
  });
  if (res.status === 404) return null; // no release published yet
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  return res.json();
}

const SIG_COMMENT = /<!--\s*moonshine-update-sig:\s*([A-Za-z0-9+/=]+)\s*-->/;

/** The signature hidden in the release notes, or null. */
function sigFromNotes(body) {
  const m = SIG_COMMENT.exec(String(body || ''));
  if (!m) return null;
  try {
    const sig = JSON.parse(Buffer.from(m[1], 'base64').toString('utf8'));
    return sig && typeof sig === 'object' ? sig : null;
  } catch {
    return null;
  }
}

/** Look for a newer release. Quiet failures when `background`; otherwise the error is shown. */
async function check({ background = false, repair = false } = {}) {
  if (['downloading', 'ready', 'installing'].includes(state.status)) return state;
  const before = state;
  if (!background) setState({ status: 'checking' });
  try {
    const release = await getJson(RELEASES_URL);
    lastChecked = Date.now();
    if (!release || release.draft || release.prerelease) {
      setState({ status: 'current', checkedAt: Date.now() });
      return state;
    }
    const version = String(release.tag_name || '').replace(/^v/, '');
    const installer = (release.assets || []).find((a) => a.name === ASSET);
    const sigAsset = (release.assets || []).find((a) => a.name === `${ASSET}.sig`);
    const sig = sigFromNotes(release.body);
    if (!version || !installer || (!sig && !sigAsset) || (!repair && compareVersions(version, currentVersion) <= 0)) {
      setState({ status: 'current', checkedAt: Date.now() });
      return state;
    }
    setState({
      status: 'available',
      repair,
      checkedAt: lastChecked,
      version,
      notes: String(release.body || '').replace(SIG_COMMENT, '').trim().slice(0, 4000),
      size: installer.size || 0,
      url: installer.browser_download_url,
      sig,
      sigUrl: sig ? '' : sigAsset.browser_download_url,
      page: release.html_url || '',
    });
  } catch (err) {
    if (background) setState(before); // try again next time; nothing to show
    else setState({ status: 'error', message: `Couldn't check for updates: ${err.message}` });
  }
  return state;
}

async function hashInto(hash, file) {
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
}

/** Fetch `url` into `file`, continuing what is already there. Resolves the whole file's sha256. */
async function downloadTo(url, file, total, onProgress) {
  let have = 0;
  try { have = fs.statSync(file).size; } catch { /* nothing yet */ }
  const hash = crypto.createHash('sha256');
  if (total && have === total) {
    await hashInto(hash, file);
    return hash.digest('hex');
  }
  if (total && have > total) have = 0;
  const headers = { 'User-Agent': 'Moonshine-updater', ...(have ? { Range: `bytes=${have}-` } : {}) };
  const res = await fetchImpl(url, { headers, cache: 'no-store' });
  if (!res.ok || !res.body) throw new Error(`download failed (${res.status})`);
  if (res.status !== 206) have = 0; // the whole file again
  const size = total || have + (Number(res.headers.get('content-length')) || 0);
  if (have) await hashInto(hash, file);
  const out = fs.createWriteStream(file, { flags: have ? 'a' : 'w' });
  let got = have;
  try {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      hash.update(chunk);
      got += chunk.length;
      if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
      onProgress(got, size);
    }
  } finally {
    await new Promise((r) => out.end(r));
  }
  return hash.digest('hex');
}

/** Download and check the update found by check(). Resolves to the checked installer's path. */
function download() {
  if (downloading) return downloading;
  if (state.status === 'ready') return Promise.resolve(state.file);
  if (state.status !== 'available') return Promise.reject(new Error('No update to download.'));
  const offer = state;
  downloading = (async () => {
    const dir = path.join(os.tmpdir(), 'moonshine-update');
    const name = `Moonshine-Setup-${offer.version}.exe`;
    const file = path.join(dir, name);
    const part = `${file}.part`;
    fs.mkdirSync(dir, { recursive: true });
    for (const old of fs.readdirSync(dir)) {
      if (old !== name && old !== `${name}.part`) fs.rmSync(path.join(dir, old), { force: true });
    }
    try {
      setState({ ...offer, status: 'downloading', received: 0, total: offer.size });
      let sig = offer.sig;
      if (!sig) {
        const sigRes = await fetchImpl(offer.sigUrl, { headers: { 'User-Agent': 'Moonshine-updater' }, cache: 'no-store' });
        if (!sigRes.ok) throw new Error(`signature download failed (${sigRes.status})`);
        sig = JSON.parse(await sigRes.text());
      }
      let last = 0;
      const progress = (received, total) => {
        if (Date.now() - last < 150 && received < total) return;
        last = Date.now();
        setState({ ...offer, status: 'downloading', received, total });
      };
      if (fs.existsSync(file)) fs.renameSync(file, part); // already downloaded: only checked again
      let sha256 = '';
      for (let tries = 1; !sha256; tries++) {
        try {
          sha256 = await downloadTo(offer.url, part, offer.size, progress);
          if (offer.size && fs.statSync(part).size < offer.size) { sha256 = ''; throw new Error('the connection ended early'); }
        } catch (err) {
          if (tries >= DOWNLOAD_TRIES) throw err;
          await new Promise((r) => setTimeout(r, RETRY_MS));
        }
      }
      let bad = '';
      if (String(sig.sha256).toLowerCase() !== sha256) bad = 'the download is damaged (its checksum doesn\'t match)';
      else if (String(sig.version) !== offer.version) bad = 'the signature is for a different version';
      else if (!verifySignature(sig, sha256)) bad = 'its signature is not Moonshine\'s';
      if (bad) {
        fs.rmSync(part, { force: true }); // never continued from: it is wrong
        throw new Error(bad);
      }
      fs.renameSync(part, file);
      setState({ ...offer, status: 'ready', file });
      return file;
    } catch (err) {
      setState({ ...offer, status: 'available', error: `The update couldn't be downloaded: ${err.message}. Try again later.` });
      throw err;
    } finally {
      downloading = null;
    }
  })();
  return downloading;
}

// Runs hidden and not elevated. Waits for Moonshine to close, installs behind a UAC prompt, and
// opens Moonshine again either way.
const HELPER = String.raw`
param([string]$Installer, [string]$App, [int]$AppPid, [string]$Log, [string]$Progress)
function Say($t) { Add-Content -Path $Log -Value "$(Get-Date -Format s) $t" }
function Tell($t) { try { Set-Content -Path $Progress -Value $t -NoNewline } catch {} }
$code = -1
try {
  $p = Start-Process -FilePath $Installer -ArgumentList ('/S /PROGRESS="' + $Progress + '"') -Verb RunAs -PassThru -Wait
  $code = $p.ExitCode
  Say "installer finished with $code"
} catch {
  Say "install not started: $($_.Exception.Message)"
  Tell 'declined'
  exit
}
# Moonshine still open: the install stopped before it had to close (Moonshine shows why)
if (Get-Process -Id $AppPid -ErrorAction SilentlyContinue) { Tell "exit|$code"; exit }
$result = if ($code -eq 0) { 'done' } else { 'failed' }
Start-Process -FilePath $App -ArgumentList "--updated=$result"
`;

// Windows closes every process Moonshine starts when Moonshine quits (Electron keeps its child
// processes in a job that ends with it), so the helper is started by Windows itself instead (WMI's
// Win32_Process.Create): same user and desktop session, but not tied to Moonshine. ShowWindow 0 makes
// its console hidden from the start (-WindowStyle Hidden alone lets a PowerShell window flash up).
const LAUNCH = '$si = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }; '
  + '$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $env:MOONSHINE_HELPER; ProcessStartupInformation = $si }; '
  + 'if ($r.ReturnValue -ne 0) { Write-Error "Win32_Process.Create failed: $($r.ReturnValue)"; exit 1 }; $r.ProcessId';

function startOutsideMoonshine(commandLine) {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', LAUNCH], {
      windowsHide: true, timeout: 30000, env: { ...process.env, MOONSHINE_HELPER: commandLine },
    }, (err, stdout, stderr) => {
      const pid = parseInt(String(stdout).trim(), 10);
      if (err || !pid) reject(new Error(`the installer helper didn't start (${String(stderr || (err && err.message) || '').trim().slice(0, 200)})`));
      else resolve(pid);
    });
  });
}

/** Follow the installer's progress file until it says to close (then `quit`), or stops. */
function followProgress(file, offer, quit) {
  let last = '';
  const started = Date.now();
  const timer = setInterval(() => {
    let text = '';
    try { text = fs.readFileSync(file, 'utf8').trim(); } catch { /* not written yet */ }
    if (!text && Date.now() - started > SILENT_INSTALL_MS) {
      // Never a word: the Windows prompt was ignored, or the installer couldn't write here
      clearInterval(timer);
      setState({ ...offer, status: 'ready', error: 'The installer never answered. Nothing was changed; try again.' });
      return;
    }
    if (!text || text === last) return;
    last = text;
    if (text === 'declined') {
      clearInterval(timer);
      setState({ ...offer, status: 'ready', error: 'The update was cancelled at the Windows prompt. Nothing was changed.' });
      return;
    }
    if (text.startsWith('exit|')) {
      clearInterval(timer);
      setState({ ...offer, status: 'ready', error: `The update couldn't be installed (code ${text.slice(5)}). Moonshine wasn't changed; try again.` });
      return;
    }
    const [pct, step] = text.split('|');
    if (step === 'close') {
      clearInterval(timer);
      setState({ ...offer, status: 'installing', percent: 100, step: 'Restarting Moonshine' });
      setTimeout(quit, 150); // just long enough for the window to show 100%
      return;
    }
    setState({ ...offer, status: 'installing', percent: Number(pct) || 0, step: step || 'Installing' });
  }, 300);
}

/**
 * Install the downloaded update. Moonshine stays open showing the installer's progress; `quit` is
 * called when the installer is ready to replace Moonshine's own files (it must quit the app). If the
 * helper can't be started, nothing happens and this throws.
 */
async function install(quit, { appPath = process.execPath } = {}) {
  if (state.status !== 'ready' || !state.file || !fs.existsSync(state.file)) {
    throw new Error('The update isn\'t downloaded yet.');
  }
  const dir = path.dirname(state.file);
  const script = path.join(dir, 'install-update.ps1');
  const log = path.join(dir, 'update.log');
  const progress = path.join(dir, 'progress.txt');
  fs.writeFileSync(script, HELPER);
  fs.rmSync(log, { force: true });
  fs.rmSync(progress, { force: true });
  const q = (s) => `"${s}"`; // none of these paths can contain a double quote
  await startOutsideMoonshine([
    'powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
    '-File', q(script), '-Installer', q(state.file), '-App', q(appPath), '-AppPid', String(process.pid), '-Log', q(log), '-Progress', q(progress),
  ].join(' '));
  const offer = { ...state };
  setState({ ...offer, status: 'installing', percent: 0, step: 'Waiting for you to allow it in the Windows prompt' });
  followProgress(progress, offer, quit);
}

/**
 * Check right after startup, then again whenever `every()` milliseconds have passed since the last
 * answer (0: never again until the next startup). It looks hourly whether that time is up.
 */
function init({ version, fetch, every }) {
  currentVersion = version;
  fetchImpl = fetch;
  if (every) everyMs = every;
  lastChecked = 0;
  state = { status: 'idle', current: version };
  clearInterval(checkTimer);
  setTimeout(() => check({ background: true }), FIRST_CHECK_MS).unref();
  checkTimer = setInterval(() => {
    const wait = Number(everyMs()) || 0;
    if (wait > 0 && Date.now() - lastChecked >= wait) check({ background: true });
  }, TICK_MS).unref();
}

module.exports = {
  init,
  check,
  download,
  install,
  getState: () => state,
  events,
  compareVersions,
  verifySignature,
  sigFromNotes,
  RELEASES_URL,
};
