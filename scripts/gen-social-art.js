// Draws the link-preview pictures (what Discord and other sites show when the Moonshine address is pasted):
// cloud/src/og-home.png and cloud/src/og-web.png, 1200x630. The moon is the master icon (app/assets/moonshine.svg).
//   app\node_modules\electron\dist\electron.exe scripts\gen-social-art.js
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const moon = fs.readFileSync(path.join(root, 'app', 'assets', 'moonshine.svg'), 'utf8').replace(/ width="256" height="256"/, ' width="100%" height="100%"');

// Fixed star positions so the picture is the same every time it is drawn
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const stars = Array.from({ length: 70 }, () => `<i style="left:${(rnd() * 100).toFixed(1)}%;top:${(rnd() * 100).toFixed(1)}%;width:${(1 + rnd() * 2).toFixed(1)}px;height:${(1 + rnd() * 2).toFixed(1)}px;opacity:${(0.25 + rnd() * 0.6).toFixed(2)}"></i>`).join('');

const page = (headline, sub, chips) => `<!doctype html><meta charset="utf-8"><style>
  * { box-sizing: border-box; margin: 0; }
  body { width: 1200px; height: 630px; overflow: hidden; position: relative; color: #f7f1f3;
    font-family: "Segoe UI Variable Display", "Segoe UI", system-ui, sans-serif;
    background: radial-gradient(900px 600px at 82% 48%, #4a1530 0%, rgba(74,21,48,0) 70%), radial-gradient(700px 500px at 0% 0%, #2a1a3a 0%, rgba(42,26,58,0) 70%), #0e0a14; }
  i { position: absolute; background: #fff; border-radius: 50%; }
  .moon { position: absolute; right: -40px; top: 25px; width: 580px; height: 580px; }
  .copy { position: absolute; left: 80px; top: 0; bottom: 0; width: 600px; display: flex; flex-direction: column; justify-content: center; }
  .brand { font-size: 30px; font-weight: 700; letter-spacing: .5px; color: #f0708c; margin-bottom: 18px; }
  h1 { font-size: 78px; line-height: 1.04; font-weight: 800; letter-spacing: -1.5px; margin-bottom: 22px; }
  h1 em { font-style: normal; background: linear-gradient(90deg, #ff8fa8, #d6405f); -webkit-background-clip: text; color: transparent; }
  p { font-size: 29px; line-height: 1.4; color: #cdbfd3; margin-bottom: 30px; max-width: 560px; }
  .chips { display: flex; gap: 12px; flex-wrap: wrap; }
  .chips span { padding: 9px 18px; border-radius: 999px; font-size: 22px; font-weight: 600; background: rgba(255,255,255,.07); border: 1px solid rgba(240,112,140,.45); color: #f7f1f3; }
</style>${stars}<div class="moon">${moon}</div>
<div class="copy"><div class="brand">MOONSHINE</div><h1>${headline}</h1><p>${sub}</p><div class="chips">${chips.map((c) => `<span>${c}</span>`).join('')}</div></div>`;

const jobs = [
  ['og-home.png', page('Play games on <em>your friends’ PCs</em>', 'Stream a game from one PC to another over the internet. No port forwarding.', ['Windows', 'Android', 'Android TV', 'Browser'])],
  ['og-web.png', page('Play in <em>your browser</em>', 'Join a friend’s PC from a Chrome or Edge tab. Nothing to install.', ['Sign in with Discord', 'Free', 'No setup'])],
];

app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1200, height: 630, show: false, useContentSize: true, webPreferences: { offscreen: true } });
  for (const [file, html] of jobs) {
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    await new Promise((r) => setTimeout(r, 500));
    const img = await win.webContents.capturePage();
    fs.writeFileSync(path.join(root, 'cloud', 'src', file), img.toPNG());
    console.log(file, img.getSize());
  }
  app.exit(0);
});
