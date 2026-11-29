-- A task's FLOWCHART (its steps, JSON) and where the user is when following
-- it step by step (JSON). NULL = none / at the start.
ALTER TABLE tasks ADD COLUMN flow TEXT;
ALTER TABLE tasks ADD COLUMN flow_follow TEXT;
