CREATE TABLE IF NOT EXISTS public_catalog_overrides (
  id TEXT PRIMARY KEY,
  group_key TEXT NOT NULL UNIQUE,
  root_key TEXT NOT NULL,
  public_title TEXT DEFAULT '',
  public_slug TEXT DEFAULT '',
  status TEXT DEFAULT 'active',
  admin_note TEXT DEFAULT '',
  created_by TEXT DEFAULT '',
  updated_by TEXT DEFAULT '',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_public_catalog_overrides_status
ON public_catalog_overrides(status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_public_catalog_overrides_root
ON public_catalog_overrides(root_key, status);
