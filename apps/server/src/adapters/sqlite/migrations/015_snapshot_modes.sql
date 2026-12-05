-- Confirmed snapshots remember each task's sync/async mode at that moment
-- (JSON array parallel to titles; null = a folder block). NULL column = an
-- older snapshot: Calendar → Priority falls back to its shared ranks.
ALTER TABLE priority_history ADD COLUMN modes TEXT;
