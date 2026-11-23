-- Aringleb CMS — initial schema (Cloudflare D1 / SQLite).

-- People who can sign in. Passwords are PBKDF2-SHA256 hashes, never stored
-- or logged in clear. Accounts are created with `npm run user` (cms/scripts).
CREATE TABLE users (
  id            INTEGER PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name          TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('admin', 'editor')),
  password_hash TEXT NOT NULL,
  disabled      INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL,
  last_login_at TEXT
);

-- Server-side sessions. Only a SHA-256 hash of the cookie token is stored,
-- so a copy of the database cannot be replayed as a login.
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf       TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_seen  INTEGER NOT NULL,
  ip         TEXT,
  user_agent TEXT
);
CREATE INDEX sessions_user ON sessions(user_id);

-- Failed sign-in counters per e-mail and per IP (brute-force protection).
CREATE TABLE login_attempts (
  key          TEXT PRIMARY KEY,
  count        INTEGER NOT NULL,
  window_start INTEGER NOT NULL
);

-- Working copy (draft) of each content document: home, press, insights,
-- opportunities, contact, site, tracking. `rev` increases on every save and
-- is checked on write, so two open tabs can never silently overwrite each other.
CREATE TABLE documents (
  id         TEXT PRIMARY KEY,
  data       TEXT NOT NULL,
  rev        INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by INTEGER REFERENCES users(id)
);

-- Earlier versions of each document, for "restore this version".
CREATE TABLE revisions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_id     TEXT NOT NULL,
  rev        INTEGER NOT NULL,
  data       TEXT NOT NULL,
  created_at TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id),
  kind       TEXT NOT NULL CHECK (kind IN ('save', 'restore', 'publish', 'seed'))
);
CREATE INDEX revisions_doc ON revisions(doc_id, id DESC);

-- Every publication: a complete, immutable snapshot of all documents. The
-- public site always builds from the newest one; restoring an older one
-- copies it back into the drafts.
CREATE TABLE releases (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  data          TEXT NOT NULL,
  revs          TEXT NOT NULL,
  note          TEXT,
  created_at    TEXT NOT NULL,
  created_by    INTEGER REFERENCES users(id),
  deploy_status TEXT NOT NULL CHECK (deploy_status IN ('seed', 'requested', 'failed', 'skipped')),
  deploy_detail TEXT
);

-- Uploaded images and videos. Files live in R2: public/<id>-w<width>.webp
-- (served at /media/…) and private/<id>.<ext> (the original, never served).
CREATE TABLE assets (
  id           TEXT PRIMARY KEY,
  kind         TEXT NOT NULL CHECK (kind IN ('image', 'video')),
  mime         TEXT NOT NULL,
  filename     TEXT,
  alt          TEXT NOT NULL DEFAULT '',
  width        INTEGER,
  height       INTEGER,
  bytes        INTEGER NOT NULL,
  variants     TEXT NOT NULL,
  original_key TEXT,
  created_at   TEXT NOT NULL,
  created_by   INTEGER REFERENCES users(id)
);

-- Who did what, when. Never contains passwords or tokens.
CREATE TABLE audit (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  at      TEXT NOT NULL,
  user_id INTEGER,
  action  TEXT NOT NULL,
  detail  TEXT
);
