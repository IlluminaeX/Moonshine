-- 0013: more ways to sign in. Apply by hand BEFORE deploying the Worker (local D1 too).
-- One row per person holds every way in, so "never remove the last one" is a single guarded UPDATE.
-- users.discord_id stays as it is ('discord:<id>'); someone without Discord has 'none:<random>' there.
ALTER TABLE users ADD COLUMN discord_label TEXT NOT NULL DEFAULT ''; -- their Discord name, shown only to them
ALTER TABLE users ADD COLUMN google_id TEXT; -- Google's id for them (not their email), NULL = not linked
ALTER TABLE users ADD COLUMN google_label TEXT NOT NULL DEFAULT ''; -- their address with the middle hidden, shown only to them
ALTER TABLE users ADD COLUMN pass_hash TEXT; -- salted hash, NULL = no password
ALTER TABLE users ADD COLUMN recovery_hash TEXT; -- hash of the code that resets a forgotten password
CREATE UNIQUE INDEX IF NOT EXISTS users_google ON users(google_id);
-- A "link this to my account" in progress: the account it is for, and whether it is finished
ALTER TABLE logins ADD COLUMN link_user INTEGER;
ALTER TABLE logins ADD COLUMN linked INTEGER NOT NULL DEFAULT 0;
