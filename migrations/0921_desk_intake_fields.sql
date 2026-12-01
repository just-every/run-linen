ALTER TABLE work_custom_fields ADD COLUMN intake_enabled INTEGER NOT NULL DEFAULT 0
  CHECK (intake_enabled IN (0,1) AND (intake_enabled=0 OR field_type='dropdown'));
