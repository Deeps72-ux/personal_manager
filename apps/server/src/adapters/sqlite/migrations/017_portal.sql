-- SERVER PORTAL users (separate from app accounts: they open the portal,
-- never the app), their sessions, and what each role may do. Not synced
-- to devices (no change_log).
CREATE TABLE portal_users (
  id                   TEXT PRIMARY KEY,
  username             TEXT NOT NULL UNIQUE,
  password_hash        TEXT NOT NULL,
  role                 TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'viewer')),
  must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0, 1)),
  created_at           INTEGER NOT NULL
) STRICT;

-- Only a hash of the token; expires_at slides with use (idle sign-out).
CREATE TABLE portal_sessions (
  token_hash     TEXT PRIMARY KEY,
  portal_user_id TEXT NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
  expires_at     INTEGER NOT NULL
) STRICT;

-- What ADMIN and VIEWER may do beyond looking. Owners can do everything (not stored).
CREATE TABLE portal_role_permissions (
  role       TEXT NOT NULL CHECK (role IN ('admin', 'viewer')),
  permission TEXT NOT NULL CHECK (permission IN ('thresholds', 'settings', 'backups', 'devices', 'users')),
  PRIMARY KEY (role, permission)
) STRICT;
INSERT INTO portal_role_permissions (role, permission) VALUES
  ('admin', 'thresholds'), ('admin', 'settings'), ('admin', 'backups'), ('admin', 'devices');
