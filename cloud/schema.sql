-- Moonshine friends service (Cloudflare D1).
-- Apply: npx wrangler d1 execute moonshine --remote --file=schema.sql

-- A person, with every way into their account in one row (Discord, Google, username and password); there is always at least one.
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  discord_id TEXT NOT NULL UNIQUE, -- 'discord:<id>', 'none:<random>' without Discord, 'guest:<random>' for an invite's guest
  username TEXT,
  username_lower TEXT UNIQUE,
  created INTEGER NOT NULL,
  guest INTEGER NOT NULL DEFAULT 0, -- a login made by an invite link: no friends, reaches one PC
  avatar TEXT NOT NULL DEFAULT '', -- hash of their Discord picture, from sign-in ('' = none)
  banned INTEGER NOT NULL DEFAULT 0, -- removed from Moonshine's service after reports
  -- 0013:
  discord_label TEXT NOT NULL DEFAULT '', -- their Discord name, shown only to them
  google_id TEXT, -- Google's id for them (not their email), NULL = not linked
  google_label TEXT NOT NULL DEFAULT '', -- their address with the middle hidden, shown only to them
  pass_hash TEXT, -- salted hash, NULL = no password
  recovery_hash TEXT -- hash of the code that resets a forgotten password
);
CREATE UNIQUE INDEX IF NOT EXISTS users_google ON users(google_id);

-- A PC signed in as that person. Authenticates with a random token (only its hash is kept here).
-- The rest is what it last reported: how friends can reach its host, and whether it's busy.
CREATE TABLE IF NOT EXISTS devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL DEFAULT '',
  host_uuid TEXT NOT NULL DEFAULT '',
  port INTEGER NOT NULL DEFAULT 47989,
  addrs TEXT NOT NULL DEFAULT '[]',
  public_ip TEXT NOT NULL DEFAULT '',
  hosting INTEGER NOT NULL DEFAULT 0,
  busy INTEGER NOT NULL DEFAULT 0,
  guests INTEGER NOT NULL DEFAULT 0,
  tunnel INTEGER NOT NULL DEFAULT 0, -- connected to the live link, so it can take direct connections
  version TEXT NOT NULL DEFAULT '', -- its Moonshine version ('' = older than 0.3.0)
  game TEXT NOT NULL DEFAULT '', -- what it's playing or hosting, if its owner shares that
  kind TEXT NOT NULL DEFAULT '', -- '' a PC, 'phone' a phone or tablet (Moonshine for Android), which only watches, 'tv', or 'web' a browser playing with the browser player
  dnd INTEGER NOT NULL DEFAULT 0, -- do not disturb is on
  last_seen INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS devices_user ON devices(user_id);

-- Friendships. `a` asked `b`; status is 'pending' until b accepts, then 'accepted'.
CREATE TABLE IF NOT EXISTS friends (
  a INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  b INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  created INTEGER NOT NULL,
  PRIMARY KEY (a, b)
);
CREATE INDEX IF NOT EXISTS friends_b ON friends(b);

-- A name you gave a friend; only you see it.
CREATE TABLE IF NOT EXISTS nicknames (
  owner INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  friend INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  nick TEXT NOT NULL,
  PRIMARY KEY (owner, friend)
);

-- When each quick message was sent (not what it said), to limit how many a person sends.
CREATE TABLE IF NOT EXISTS message_log (
  sender INTEGER NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS message_log_sender ON message_log(sender, at);

-- Sign-ins in progress: the app opens the browser with a random session and polls for its token.
CREATE TABLE IF NOT EXISTS logins (
  session TEXT PRIMARY KEY,
  created INTEGER NOT NULL,
  token TEXT,
  error TEXT,
  code TEXT, -- a TV's short sign-in code, until it is used
  link_user INTEGER, -- 0013: linking Discord or Google to this account, not a sign-in
  linked INTEGER NOT NULL DEFAULT 0 -- 0013: that link is done
);

-- One-time passes for a PC to open its live link (a WebSocket can't carry the sign-in header).
CREATE TABLE IF NOT EXISTS hub_tickets (
  ticket TEXT PRIMARY KEY,
  device_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  created INTEGER NOT NULL
);

-- Relay logins handed out (to limit how many a PC can ask for), kept for an hour.
CREATE TABLE IF NOT EXISTS turn_log (
  device_id INTEGER NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS turn_log_device ON turn_log(device_id, at);

-- One-time invite links. Only a hash of the link's secret is kept. 'open' until used, 'claimed' while the
-- guest is in, then 'ended'.
CREATE TABLE IF NOT EXISTS invites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash TEXT NOT NULL UNIQUE,
  host_user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  host_device INTEGER NOT NULL,
  created INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  status TEXT NOT NULL,
  claimed INTEGER,
  guest_user INTEGER,
  guest_device INTEGER
);
CREATE INDEX IF NOT EXISTS invites_host ON invites(host_user, status);
CREATE INDEX IF NOT EXISTS invites_guest ON invites(guest_user);

-- 0007: do not disturb per device, and each person's own names for PCs (shared across their devices)
CREATE TABLE IF NOT EXISTS pc_names (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  host_uuid TEXT NOT NULL,
  name TEXT NOT NULL,
  PRIMARY KEY (user_id, host_uuid)
);

-- 0010: each person's volume boost per PC (shared across their devices)
CREATE TABLE IF NOT EXISTS pc_volumes (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  host_uuid TEXT NOT NULL,
  boost REAL NOT NULL,
  PRIMARY KEY (user_id, host_uuid)
);

-- Arcade parties (see migrations/0009_parties.sql)

CREATE TABLE IF NOT EXISTS parties (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  host_user INTEGER NOT NULL,
  host_device INTEGER NOT NULL,
  title TEXT NOT NULL,
  game TEXT NOT NULL DEFAULT '',
  max_players INTEGER NOT NULL DEFAULT 4, -- players besides the host
  visibility TEXT NOT NULL DEFAULT 'public', -- 'public' (listed) or 'private' (code, or the host's friends)
  ask_first INTEGER NOT NULL DEFAULT 0, -- everyone waits for the host's yes
  code TEXT NOT NULL,
  created INTEGER NOT NULL,
  beat INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS parties_host ON parties(host_user);
CREATE UNIQUE INDEX IF NOT EXISTS parties_code ON parties(code);
CREATE INDEX IF NOT EXISTS parties_beat ON parties(beat);

CREATE TABLE IF NOT EXISTS party_members (
  party INTEGER NOT NULL,
  user INTEGER NOT NULL,
  status TEXT NOT NULL, -- 'pending' (asked) or 'in'
  joined INTEGER NOT NULL,
  muted INTEGER NOT NULL DEFAULT 0, -- the host muted them in the party chat
  PRIMARY KEY (party, user)
);
CREATE INDEX IF NOT EXISTS party_members_user ON party_members(user);

CREATE TABLE IF NOT EXISTS blocks (
  owner INTEGER NOT NULL,
  blocked INTEGER NOT NULL,
  PRIMARY KEY (owner, blocked)
);
CREATE INDEX IF NOT EXISTS blocks_blocked ON blocks(blocked);

-- Reports are read by hand (a D1 query); `log` holds the party chat at the time.
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  party INTEGER NOT NULL,
  reporter INTEGER NOT NULL,
  target INTEGER NOT NULL,
  reason TEXT NOT NULL,
  log TEXT NOT NULL DEFAULT '',
  created INTEGER NOT NULL
);

-- Indexes so the daily cleanup doesn't scan whole tables
CREATE INDEX IF NOT EXISTS logins_created ON logins(created);
CREATE INDEX IF NOT EXISTS hub_tickets_created ON hub_tickets(created);
CREATE INDEX IF NOT EXISTS message_log_at ON message_log(at);
CREATE INDEX IF NOT EXISTS turn_log_at ON turn_log(at);


-- Problem reports sent from inside the app, and what people play (for profiles)
CREATE TABLE IF NOT EXISTS problem_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  platform TEXT NOT NULL,
  version TEXT NOT NULL,
  note TEXT NOT NULL,
  log TEXT NOT NULL DEFAULT '',
  created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS problem_reports_created ON problem_reports(created);

CREATE TABLE IF NOT EXISTS user_games (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game TEXT NOT NULL,
  plays INTEGER NOT NULL DEFAULT 1,
  last INTEGER NOT NULL,
  PRIMARY KEY (user_id, game)
);

-- Quick messages for friends who are offline: kept until their next Moonshine connects, then deleted.
CREATE TABLE IF NOT EXISTS pending_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  recipient INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sender TEXT NOT NULL,
  text TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS pending_messages_recipient ON pending_messages(recipient, at);
CREATE INDEX IF NOT EXISTS pending_messages_at ON pending_messages(at);
