-- Saved imports publish attachment bytes and native ticket metadata together.
CREATE TABLE work_attachment_bytes (
  attachment_id TEXT PRIMARY KEY REFERENCES work_attachments(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL,
  base64 TEXT NOT NULL
);
