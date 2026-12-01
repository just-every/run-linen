ALTER TABLE work_catalog ADD COLUMN desk_pickup_swap INTEGER NOT NULL DEFAULT 0 CHECK (desk_pickup_swap IN (0,1));
ALTER TABLE work_obligations ADD COLUMN custody_event_id TEXT;
CREATE INDEX work_open_swap_returns ON work_obligations(workspace_id,target)
  WHERE kind='device.swap_return' AND state IN ('pending','blocked');
