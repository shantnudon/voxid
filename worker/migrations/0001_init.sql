-- Users are keyed by an internal uid so the public ID stays renameable.
CREATE TABLE IF NOT EXISTS users (
  uid           TEXT PRIMARY KEY,
  id            TEXT NOT NULL UNIQUE,
  sign_pub      TEXT NOT NULL,
  box_pub       TEXT NOT NULL,
  bind_sig      TEXT NOT NULL,
  host          TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  id_changed_at INTEGER,
  status        TEXT NOT NULL DEFAULT 'active'
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_id ON users(id);
CREATE INDEX IF NOT EXISTS idx_users_sign_pub ON users(sign_pub);

-- Old IDs keep resolving for 90 days after a rename.
CREATE TABLE IF NOT EXISTS aliases (
  id         TEXT PRIMARY KEY,
  uid        TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_aliases_uid ON aliases(uid);

CREATE TABLE IF NOT EXISTS blocks (
  owner_uid  TEXT NOT NULL,
  blocked_uid TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (owner_uid, blocked_uid)
);
