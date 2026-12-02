-- The first public help desk for a fresh installation, before an owner exists.
CREATE TABLE linen_first_desk (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  company_name TEXT NOT NULL,
  public_email TEXT,
  public_website TEXT,
  request_types TEXT NOT NULL CHECK(json_valid(request_types)),
  applied_at TEXT NOT NULL
);
