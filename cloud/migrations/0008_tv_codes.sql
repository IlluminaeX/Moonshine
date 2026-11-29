-- A TV shows a short code (and a QR code) to sign in with, since typing a Discord login on a TV is miserable.
ALTER TABLE logins ADD COLUMN code TEXT;
CREATE INDEX IF NOT EXISTS logins_code ON logins(code);
