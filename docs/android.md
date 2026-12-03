# Moonshine for Android

Stream games from your own PC, or a friend's, to your phone or tablet. The PC runs Moonshine too.

## Install
Download `Moonshine-Android.apk` from the [latest release](https://github.com/IlluminaeX/Moonshine/releases/latest) and open it. Android asks once whether your browser may install apps. Allow it, install, and you can switch that off again.

After that Moonshine updates itself: it checks when it opens and then on the schedule you pick in Settings, downloads and verifies the update, and Android asks you to confirm. Your PCs, pairings and settings are kept.

## Getting started
1. **Sign in with Discord.** It's only used to know who you are. Pick a username; friends add you by it.
2. **Your own PCs** show up on the Computers tab, already paired, as soon as Moonshine on the PC is signed in with the same account.
3. **Friends:** add them by username on the Friends tab. Any friend who's hosting gets a Connect button. Moonshine tries the quickest route (same network, Tailscale, a direct connection over the internet) and falls back to a relay, which adds a little delay.
4. The first time you connect to a friend's PC, they get a one-tap request to accept your phone. No PIN.

Tap a PC's **...** to rename it, wake it, send it files, change its stream settings, or run a speed test. The small badge says how you're connected and the delay.

## Files
- **Send:** "Send files" on a PC you're paired with, on one of your other phones or TVs, or on a friend's phone. Sending runs in the background: you keep using the app, and a notification shows the progress with a Cancel button.
- **Phone to phone or TV:** the file goes straight from your phone, so both devices need to be on the same Wi-Fi (or on Tailscale), and your phone has to stay on while it sends.
- **Receive:** a friend gets asked "Save / Decline" every time, your own devices just save. Files go to Downloads/Moonshine. Do not disturb and paused hosting turn friends away, never your own devices. Moonshine has to be open to receive.
- **Transfers:** the account sheet and the banner on Computers and Friends open the Transfers screen. It shows the percent for every file, who cancelled, and Open for finished ones. Both sides see the same.

## Android TV
The same app. On a TV you sign in by scanning a QR code with your phone (or typing the short code at the address shown), and everything works with the remote. A TV receives files but can't send them.

- **Home screen:** big tiles for your PCs and, after you pick one, big game tiles, all made for a remote or controller.
- **Stay available when idle:** on by default on a TV. A small notification keeps Moonshine reachable (also after the TV restarts), so files arrive while it's closed. Turn it off in the account menu.
- **Play on TV:** on your phone, open a PC's menu (or a game's) and choose "Play on TV". The TV counts down 5 seconds, then starts the stream. If Moonshine isn't on screen, the TV shows a notification to tap instead, because Android often blocks apps from opening themselves.
- The TV's screen stays on while you stream, so the screensaver doesn't start.

## Arcade
The Arcade tab lists open parties (and your friends' private ones). Tap Join, or type a six-letter code. If the host asks about everyone, wait for their yes; Moonshine then connects and starts the game by itself. In a party you get a controller only. The chat sits under the player list; on a TV there are quick phrases (gg, nice!, ready?, brb) because typing is slow. Report or Block a player from their row. Phones and TVs can't open parties. While you stream, the Quick Menu has "Party chat". A party link (https://moonshine.moonshine-streaming.workers.dev/p?c=CODE) opens Moonshine and asks whether to join. If the host shares just one window, you only see that window. If you try to join their stream by hand while they host a room, Moonshine tells you to join the room instead.

## Invite links
Someone without an account can send you an invite link. Open it, tap Join, and you're connected to their PC as a guest. It works once, and Leave ends it.

## Help
- **Report a problem:** in Settings, Help. It sends what you typed, the app version, your phone model and a short log (addresses removed) to Moonshine. **Export log** saves the same kind of file instead.
- **Watch only:** tap the ⋮ on a PC and choose Connect and watch only. No controller is used and nothing you do reaches the PC.
- **Profile:** in a friend's menu. It shows the games they play most and played lately (only games they share).
- **Quality memory:** after a long stream that kept stuttering, Moonshine starts the next one on the same network at a lower bitrate and tells you so. The speed test says Good, OK or Poor.
- **No PC shows up:** open Moonshine on the PC and check it's signed in with the same account. A friend's PC only shows while they're hosting.
- **"Isn't connected right now":** their Moonshine isn't running or signed in.
- **"Couldn't connect directly":** one of your networks blocks direct connections, which is common on mobile data. Try Wi-Fi, or install [Tailscale](https://tailscale.com) on both sides.
- **PC asleep:** use Wake on its row. It needs Wake-on-LAN turned on in the PC's BIOS and network adapter, and works on the same network.
- **Pairing waits:** your friend hasn't answered the request on their PC yet.
- **Stutter:** lower the resolution or bitrate, or use 5 GHz Wi-Fi.
- **Stream dropped:** Moonshine retries for about 30 seconds. "Stop reconnecting" gives up.

Still stuck? [Open an issue](https://github.com/IlluminaeX/Moonshine/issues).
