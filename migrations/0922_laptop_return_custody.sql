ALTER TABLE work_obligations ADD COLUMN return_after_custody_id TEXT;
CREATE INDEX work_custody_by_asset ON work_custody(workspace_id,asset_id,created_at);
