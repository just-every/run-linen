CREATE INDEX memberships_by_user ON memberships(user_id,workspace_id);
CREATE INDEX sessions_by_workspace_user ON sessions(workspace_id,user_id);

CREATE TABLE platform_scim_credentials (
 workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id),
 issuer_id TEXT NOT NULL,
 issuer_version INTEGER NOT NULL,
 secret_hash TEXT NOT NULL UNIQUE,
 allow_agents INTEGER NOT NULL CHECK(allow_agents IN (0,1))
);

CREATE TABLE platform_scim_users (
 workspace_id TEXT NOT NULL,
 user_id TEXT NOT NULL,
 external_id TEXT,
 PRIMARY KEY(workspace_id,user_id),
 UNIQUE(workspace_id,external_id),
 FOREIGN KEY(workspace_id,user_id) REFERENCES memberships(workspace_id,user_id) ON DELETE CASCADE
);

CREATE TRIGGER platform_scim_work_erasure AFTER INSERT ON work_erasure BEGIN
 DELETE FROM platform_scim_users WHERE workspace_id=NEW.workspace_id AND user_id=NEW.person_id;
END;
