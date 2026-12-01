ALTER TABLE work_access_review_schedules ADD COLUMN active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1));
ALTER TABLE work_access_reviews ADD COLUMN inert INTEGER NOT NULL DEFAULT 0 CHECK (inert IN (0,1));
