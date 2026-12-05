-- DEVICES: each login session is one device. The server now remembers what
-- it is and how its syncing goes, for the server portal. Sessions from
-- before this have NULLs ("unknown device") until their next request.
ALTER TABLE sessions ADD COLUMN created_at INTEGER;      -- first sign-in (unix ms)
ALTER TABLE sessions ADD COLUMN last_seen_at INTEGER;    -- last request of any kind
ALTER TABLE sessions ADD COLUMN last_sync_at INTEGER;    -- last successful push or pull
ALTER TABLE sessions ADD COLUMN user_agent TEXT;         -- browser / device, as it says
ALTER TABLE sessions ADD COLUMN app_version TEXT;        -- version of the app on that device
ALTER TABLE sessions ADD COLUMN nickname TEXT;           -- a name given in the portal
ALTER TABLE sessions ADD COLUMN last_pushed INTEGER;     -- changes it sent in its last push
ALTER TABLE sessions ADD COLUMN last_pulled INTEGER;     -- changes it received in its last pull
ALTER TABLE sessions ADD COLUMN last_error TEXT;         -- last failed request (cleared by a good sync)
ALTER TABLE sessions ADD COLUMN last_error_at INTEGER;
