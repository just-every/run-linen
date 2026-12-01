CREATE TABLE work_ticket_workflow_versions (
  workspace_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK(version > 0),
  category TEXT NOT NULL,
  priority TEXT NOT NULL CHECK(priority IN ('P1','P2','P3','P4')),
  group_id TEXT NOT NULL,
  lead_id TEXT,
  published_by TEXT,
  published_at TEXT NOT NULL,
  PRIMARY KEY(workspace_id,version)
);

-- A notice is also the receipt for the committed placement.
CREATE TABLE work_ticket_workflow_notices (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  work_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  recipient_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(workspace_id,work_id)
);
CREATE INDEX work_ticket_workflow_inbox ON work_ticket_workflow_notices(workspace_id,recipient_id,created_at);

CREATE TRIGGER work_ticket_workflow_work_deleted AFTER DELETE ON work_records BEGIN
  DELETE FROM work_ticket_workflow_notices WHERE workspace_id=OLD.workspace_id AND work_id=OLD.id;
END;
CREATE TRIGGER work_ticket_workflow_identity_erased AFTER INSERT ON work_erasure BEGIN
  UPDATE work_ticket_workflow_versions SET lead_id=NULL
    WHERE workspace_id=NEW.workspace_id AND lead_id=NEW.person_id;
  UPDATE work_ticket_workflow_versions SET published_by=NULL
    WHERE workspace_id=NEW.workspace_id AND published_by=NEW.person_id;
  DELETE FROM work_ticket_workflow_notices WHERE workspace_id=NEW.workspace_id
    AND (recipient_id=NEW.person_id OR work_id IN (
      SELECT id FROM work_records WHERE workspace_id=NEW.workspace_id
        AND (requester_id=NEW.person_id OR beneficiary_id=NEW.person_id)
    ));
END;
