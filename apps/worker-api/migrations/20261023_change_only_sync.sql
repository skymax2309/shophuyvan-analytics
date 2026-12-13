-- 20261023 change-only sync (MUSE-SHV-D1-CHANGE-ONLY-SYNC-20261023;
-- canary revision MUSE-SHV-D1-CONDITIONAL-CANARY-E2E-20261024)
--
-- 1) Durable per-shop/per-flow sync watermarks. CREATE TABLE IF NOT
--    EXISTS is idempotent: safe on every database, safe to re-run.
CREATE TABLE IF NOT EXISTS marketplace_sync_watermarks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform TEXT NOT NULL,
  shop_key TEXT NOT NULL,
  flow TEXT NOT NULL DEFAULT 'orders',
  watermark_epoch INTEGER NOT NULL DEFAULT 0,
  last_status TEXT DEFAULT '',
  last_error TEXT DEFAULT '',
  last_fetched INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now', '+7 hours')),
  updated_at TEXT DEFAULT (datetime('now', '+7 hours')),
  UNIQUE(platform, shop_key, flow)
);

-- 2) Shop sync diagnostics columns (last_order_sync_at, ...,
--    last_webhook_event_error): intentionally NOT bare ALTER TABLE
--    statements in this file. Databases that already carry any of these
--    columns (production does — they were added by historical runtime
--    ALTERs) abort the WHOLE migration file on the first duplicate
--    column, which is the defect this revision removes. The columns are
--    instead ensured idempotently at runtime by
--    ensureShopSyncDiagnosticsColumns() in
--    src/modules/api-sync/sync-diagnostics.js (duplicate-tolerant
--    addColumnIfMissing), which runs as a self-heal on the first
--    diagnostics write that needs them. Fresh databases get the columns
--    from the bootstrap schema plus the same runtime ensure.
--
-- Data safety: this migration creates one new table and modifies no
-- existing table and no existing row. Applying it (once or repeatedly)
-- cannot lose data.
