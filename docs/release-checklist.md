# Before a release: check on real devices

Automated tests can't cover these. Tick each on real hardware, and write down anything you didn't get to.

## Calls and voice
- [ ] PC to PC call, one-on-one: both hear each other, mute and deafen work.
- [ ] Group call with a PC, a phone and a TV; add a friend of a friend.
- [ ] Phone call while the screen is locked; ringing and answering on phone and TV.
- [ ] Close Moonshine on the PC during a call: the small call button floats over the screen and hangs up.
- [ ] Arcade party: Join voice, microphone on, host hears the guests.

## Streaming
- [ ] Stream from a PC to the PC app, phone and TV. The Moonshine button in the stream shows and fades.
- [ ] Join and choose watch only: no controller appears on the host, keyboard and mouse do nothing.
- [ ] A long stream on a poor network: the next one starts lower and says so.
- [ ] Two real networks (phone on mobile data to a PC elsewhere): direct or relay connects.
- [ ] Window share in a party: only that window is seen, the host still hears their PC.

## Phone and TV screens
- [ ] TV: games screen and PC cards move with the remote, Back works, no button is stuck.
- [ ] TV: no file sending is offered; party chat quick phrases work.
- [ ] Phone: Report a problem, Profile, Connect and watch only, speed test verdict.

## Updates and installs
- [ ] Install the new installer over the old version: What's new shows once, app reopens by itself.
- [ ] Android in-app update from the previous version.
- [ ] Invite page on a phone shows the download buttons.

## Reports and profiles
- [ ] Send a problem report from PC and phone; check it reached the database (`problem_reports`).
- [ ] A friend's Profile lists games after they play; nothing shows for a PC that doesn't share its game.
