// What the Discord status says, built from plain values so it can be tested without the app running.
const isDesktop = (name) => /^desktop$/i.test(String(name || '').trim());
const RELEASES_URL = 'https://github.com/IlluminaeX/Moonshine/releases/latest';

/** Buttons under the status, for friends: Join (on top), then Get Moonshine. Discord needs web links,
 *  so Join opens a page on the friends service that hands over to the Moonshine app. */
function buttons({ user, hostUuid, app, serviceUrl }) {
  const list = [];
  if (user && hostUuid) {
    const q = new URLSearchParams({ h: hostUuid, u: user, a: app || '' });
    list.push({ label: 'Join', url: `${serviceUrl}/play?${q}`.slice(0, 512) });
  }
  list.push({ label: 'Get Moonshine', url: RELEASES_URL });
  return list;
}

/** What is being played: a quoted game name, "a game" when its name is private, "Idling" for the Desktop. */
function playingLine(app, game, share) {
  if (isDesktop(app) && !game) return 'Idling';
  const shown = share ? (game || app) : '';
  if (isDesktop(shown)) return 'Idling';
  return shown ? `Playing "${shown}"` : 'Playing a game';
}

/**
 * s: { on, share, hostApp, hostGame, hostGuests, streamApp, streamHost, since, user, hostUuid, serviceUrl }.
 * Hosting shows only while someone other than your own devices is in the stream (hostGuests counts just them).
 */
function activity(s) {
  if (!s.on) return null;
  if (s.hostApp && s.hostGuests > 0) {
    return {
      details: playingLine(s.hostApp, s.hostGame, s.share),
      state: s.hostGuests === 1 ? '1 person connected' : `${s.hostGuests} people connected`,
      timestamps: { start: s.since },
      buttons: buttons({ user: s.user, hostUuid: s.hostUuid, app: s.hostApp, serviceUrl: s.serviceUrl }),
    };
  }
  if (s.streamApp) {
    return {
      details: playingLine(s.streamApp, s.streamApp, s.share),
      state: s.streamHost ? `On ${s.streamHost}` : 'On a friend’s PC',
      timestamps: { start: s.since },
    };
  }
  return null;
}

module.exports = { activity, buttons, isDesktop };
