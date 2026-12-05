-- ASYNC / SYNC tasks, PRIORITY rows and DEVIATION reasons. All NULL by
-- default, so every row already stored keeps meaning what it meant:
--   tasks.mode           'sync' | 'async'; NULL = sync
--   tasks.reason_log_id  the card is a REMINDER to give the reason of that log
--   placements.row_id    async cards next to each other with the same id share one row (rank)
--   log_entries.mode     the task's mode when it was LOGGED (frozen); NULL = sync
--   log_entries.reason   why that log deviated from the priority order
ALTER TABLE tasks ADD COLUMN mode TEXT CHECK (mode IS NULL OR mode IN ('sync', 'async'));
ALTER TABLE tasks ADD COLUMN reason_log_id TEXT;
ALTER TABLE placements ADD COLUMN row_id TEXT;
ALTER TABLE log_entries ADD COLUMN mode TEXT CHECK (mode IS NULL OR mode IN ('sync', 'async'));
ALTER TABLE log_entries ADD COLUMN reason TEXT;
