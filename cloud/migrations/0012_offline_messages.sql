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
