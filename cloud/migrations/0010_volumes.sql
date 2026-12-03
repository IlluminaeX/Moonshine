-- Volume boost per PC, kept for the person so every device they are signed in on plays it the same.
CREATE TABLE IF NOT EXISTS pc_volumes (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  host_uuid TEXT NOT NULL,
  boost REAL NOT NULL,
  PRIMARY KEY (user_id, host_uuid)
);
