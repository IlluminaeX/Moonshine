-- Arcade parties: a host opens a party for a game, people join (right away or after the host says yes), chat.
ALTER TABLE users ADD COLUMN banned INTEGER NOT NULL DEFAULT 0;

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
