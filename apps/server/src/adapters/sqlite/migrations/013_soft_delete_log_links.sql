-- SOFT DELETE and LOG → TASK links. All NULL by default, so every row
-- already stored keeps meaning what it meant:
--   tasks.deleted_at              soft-deleted then (epoch ms); NULL = live
--   folders.deleted_at            soft-deleted then (epoch ms); NULL = live
--   log_entries.task_ids          the task(s) the log was made for (JSON array); NULL = older log, not linked
--   log_entries.task_description  the task's description when logged (frozen copy)
--   users.orphans_cleaned_at      last monthly clean-up of deleted tasks no log links to
ALTER TABLE tasks ADD COLUMN deleted_at INTEGER;
ALTER TABLE folders ADD COLUMN deleted_at INTEGER;
ALTER TABLE log_entries ADD COLUMN task_ids TEXT;
ALTER TABLE log_entries ADD COLUMN task_description TEXT;
ALTER TABLE users ADD COLUMN orphans_cleaned_at INTEGER;
