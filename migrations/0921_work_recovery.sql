ALTER TABLE work_records ADD COLUMN recovery_json TEXT CHECK(recovery_json IS NULL OR json_valid(recovery_json));
