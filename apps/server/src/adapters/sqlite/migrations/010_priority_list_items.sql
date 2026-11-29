-- The PRIORITY list holds what the user added: task cards (placements) and
-- FOLDER blocks (folders.list_rank, in the same key space as placements.rank;
-- folders.list_user_rank = a rank typed on the block). A task with no
-- placement is simply not on the list. Folder ranks from the TASKS tab
-- (folders.priority) are dropped. Confirmed snapshots say what each title
-- was: a task (task_ids) or a folder block (folder_ids), JSON arrays
-- parallel to titles.
ALTER TABLE folders ADD COLUMN list_rank TEXT;
ALTER TABLE folders ADD COLUMN list_user_rank INTEGER CHECK (list_user_rank IS NULL OR list_user_rank >= 1);
UPDATE folders SET priority = NULL;
ALTER TABLE priority_history ADD COLUMN task_ids TEXT;
ALTER TABLE priority_history ADD COLUMN folder_ids TEXT;
