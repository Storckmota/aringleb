-- Passkey sign-in, a reference index for media, and staged uploads.

-- One row per passkey (a user can have several devices).
CREATE TABLE credentials (
  id          TEXT PRIMARY KEY,            -- base64url credential id
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key  TEXT NOT NULL,               -- base64 SPKI
  algorithm   INTEGER NOT NULL,            -- COSE: -7 ES256, -257 RS256
  sign_count  INTEGER NOT NULL DEFAULT 0,
  rp_id       TEXT NOT NULL,
  label       TEXT,
  created_at  TEXT NOT NULL,
  last_used_at TEXT
);
CREATE INDEX credentials_user ON credentials(user_id);

-- One-time links to add a passkey (new account or new device).
-- Only a SHA-256 of the token is stored.
CREATE TABLE invites (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  used_at    INTEGER,
  created_at TEXT NOT NULL
);

-- WebAuthn challenges, single use, 5 minutes.
CREATE TABLE challenges (
  id         TEXT PRIMARY KEY,
  challenge  TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('register', 'login')),
  user_id    INTEGER,
  expires_at INTEGER NOT NULL
);

-- Which content references which uploaded file. Maintained on every write,
-- so "is this file still used?" is one indexed lookup instead of a scan of
-- the whole history.
CREATE TABLE media_refs (
  asset_id TEXT NOT NULL,
  ref      TEXT NOT NULL,                  -- draft:<doc> | release:<id> | revision:<id>
  PRIMARY KEY (asset_id, ref)
);
CREATE INDEX media_refs_ref ON media_refs(ref);

-- Uploads in progress: declared sizes and checksums, verified by R2 on write.
CREATE TABLE uploads (
  asset_id   TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL,
  manifest   TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

-- Passkey-only accounts have no password.
ALTER TABLE users ADD COLUMN password_disabled INTEGER NOT NULL DEFAULT 0;
