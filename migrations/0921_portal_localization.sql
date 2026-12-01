CREATE TABLE work_portal_preferences (
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  locale TEXT NOT NULL CHECK(locale IN ('en-US', 'es-US')),
  PRIMARY KEY(workspace_id,user_id),
  FOREIGN KEY(workspace_id,user_id) REFERENCES memberships(workspace_id,user_id) ON DELETE CASCADE
);

CREATE TRIGGER work_portal_preferences_erased AFTER INSERT ON work_erasure BEGIN
  DELETE FROM work_portal_preferences WHERE workspace_id=NEW.workspace_id AND user_id=NEW.person_id;
END;

ALTER TABLE work_catalog ADD COLUMN name_es_us TEXT;
ALTER TABLE work_knowledge ADD COLUMN title_es_us TEXT;
ALTER TABLE work_knowledge ADD COLUMN body_es_us TEXT
  CHECK((title_es_us IS NULL AND body_es_us IS NULL) OR
        (title_es_us IS NOT NULL AND body_es_us IS NOT NULL AND length(trim(title_es_us))>0 AND length(trim(body_es_us))>0));
