ALTER TABLE work_assets ADD COLUMN device_type TEXT CHECK(device_type IN ('laptop','other'));
CREATE INDEX work_laptop_custody ON work_assets(workspace_id,person_id)
  WHERE device_type='laptop';
