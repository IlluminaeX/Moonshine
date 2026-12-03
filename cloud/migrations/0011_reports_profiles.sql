-- Problem reports sent from inside the app (read by hand with a D1 query), and the games people play (for profiles; only what they already share as "playing").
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
