-- Only the native portal create route records this intake channel.
ALTER TABLE work_records ADD COLUMN portal_intake INTEGER NOT NULL DEFAULT 0 CHECK(portal_intake IN (0,1));

CREATE TABLE work_satisfaction_surveys (
 workspace_id TEXT NOT NULL,
 work_id TEXT NOT NULL REFERENCES work_records(id) ON DELETE CASCADE,
 group_id TEXT,
 agent_id TEXT,
 invited_at TEXT NOT NULL,
 rating TEXT CHECK(rating IN ('satisfied','dissatisfied')),
 comment TEXT CHECK(length(comment)<=2000),
 responded_at TEXT,
 PRIMARY KEY(workspace_id,work_id),
 CHECK((rating IS NULL AND responded_at IS NULL AND comment IS NULL) OR (rating IS NOT NULL AND responded_at IS NOT NULL))
);

CREATE TRIGGER work_satisfaction_erasure AFTER INSERT ON work_erasure BEGIN
 DELETE FROM work_satisfaction_surveys WHERE workspace_id=NEW.workspace_id AND work_id IN(
  SELECT id FROM work_records WHERE workspace_id=NEW.workspace_id AND NEW.person_id IN (requester_id,beneficiary_id)
 );
 UPDATE work_satisfaction_surveys SET agent_id=NULL WHERE workspace_id=NEW.workspace_id AND agent_id=NEW.person_id;
END;
