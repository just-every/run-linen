CREATE TABLE work_access_review_schedules (
  workspace_id TEXT NOT NULL,
  application_id TEXT NOT NULL,
  first_on TEXT NOT NULL,
  next_on TEXT NOT NULL,
  PRIMARY KEY (workspace_id, application_id)
);
CREATE INDEX work_access_review_due ON work_access_review_schedules(workspace_id,next_on);

CREATE TABLE work_access_reviews (
  workspace_id TEXT NOT NULL,
  id TEXT NOT NULL,
  application_id TEXT NOT NULL,
  application_name TEXT NOT NULL,
  application_revision INTEGER NOT NULL,
  reviewer_id TEXT NOT NULL,
  scheduled_on TEXT NOT NULL,
  opened_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id,id),
  UNIQUE (workspace_id,application_id,scheduled_on)
);
CREATE INDEX work_access_reviews_reviewer ON work_access_reviews(workspace_id,reviewer_id,scheduled_on);

CREATE TABLE work_access_review_items (
  workspace_id TEXT NOT NULL,
  id TEXT NOT NULL,
  review_id TEXT NOT NULL,
  source_operation_id TEXT NOT NULL,
  entitlement_id TEXT NOT NULL,
  entitlement_name TEXT NOT NULL,
  beneficiary_id TEXT NOT NULL,
  decision TEXT CHECK (decision IN ('certify','remove')),
  decided_at TEXT,
  PRIMARY KEY (workspace_id,id),
  FOREIGN KEY (workspace_id,review_id) REFERENCES work_access_reviews(workspace_id,id)
);
CREATE INDEX work_access_review_items_review ON work_access_review_items(workspace_id,review_id);
CREATE INDEX execution_operations_access_resource ON execution_operations(workspace_id,resource,state);
CREATE INDEX execution_verifications_operation_state ON execution_verifications(workspace_id,operation_id,state,observed_at);
