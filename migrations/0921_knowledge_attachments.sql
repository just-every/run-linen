CREATE UNIQUE INDEX work_knowledge_workspace_id ON work_knowledge(workspace_id, id);

CREATE TABLE work_knowledge_attachments (
  workspace_id TEXT NOT NULL,
  article_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  size INTEGER NOT NULL CHECK (size BETWEEN 1 AND 20971520),
  created_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, article_id, id),
  FOREIGN KEY (workspace_id, article_id) REFERENCES work_knowledge(workspace_id, id) ON DELETE CASCADE
);
