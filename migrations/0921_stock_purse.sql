CREATE TABLE work_stock_purse_connection (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id),
  generation TEXT NOT NULL,
  origin TEXT NOT NULL,
  config_json TEXT NOT NULL,
  secret_ciphertext TEXT NOT NULL
);

ALTER TABLE work_stock_purchases ADD COLUMN purse_generation TEXT;
ALTER TABLE work_stock_purchases ADD COLUMN purse_body TEXT;
ALTER TABLE work_stock_purchases ADD COLUMN purse_reference TEXT;
ALTER TABLE work_stock_purchases ADD COLUMN purse_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE work_stock_purchases ADD COLUMN purse_rejected INTEGER NOT NULL DEFAULT 0;
