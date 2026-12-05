-- A task's DIARY entries (its Notes view), JSON array oldest first; NULL = none.
ALTER TABLE tasks ADD COLUMN notes TEXT;
