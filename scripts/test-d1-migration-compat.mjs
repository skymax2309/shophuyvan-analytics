// Migration compatibility test (MUSE-SHV-D1-CONDITIONAL-CANARY-E2E-20261024).
// Proves migrations/20261023_change_only_sync.sql:
//  - FAILS in its pre-fix form on a legacy DB that already has the shops
//    diagnostics columns (negative control: duplicate column abort);
//  - APPLIES cleanly in its fixed form on that same legacy DB, on an
//    older DB without the columns, and when run twice (idempotent);
//  - LOSES NO DATA (shop rows and diagnostics values intact);
//  - and that the runtime ensure covers the columns on the older DB.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { ensureShopSyncDiagnosticsColumns } from '../apps/worker-api/src/modules/api-sync/sync-diagnostics.js'

const MIGRATION = fs.readFileSync(new URL('../apps/worker-api/migrations/20261023_change_only_sync.sql', import.meta.url), 'utf8')
const DIAG_COLS = ['last_order_sync_at', 'last_order_sync_status', 'last_order_sync_error', 'last_order_status_sync_at', 'last_order_status_sync_status', 'last_order_status_sync_error', 'last_webhook_event_at', 'last_webhook_event_status', 'last_webhook_event_error']
// The pre-fix migration body (verbatim statements that shipped in the
// original 20261023 file) — used only as the negative control.
const OLD_ALTERS = DIAG_COLS.map((c) => `ALTER TABLE shops ADD COLUMN ${c} TEXT DEFAULT '';`).join('\n')

function makeDb({ withDiagCols }) {
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE shops (id INTEGER PRIMARY KEY, platform TEXT, shop_name TEXT, user_name TEXT, api_shop_id TEXT${withDiagCols ? ', ' + DIAG_COLS.map((c) => `${c} TEXT DEFAULT ''`).join(', ') : ''});`)
  if (withDiagCols) {
    db.exec(`INSERT INTO shops (id, platform, shop_name, api_shop_id, last_order_sync_at, last_order_sync_status) VALUES (1, 'shopee', 'Legacy Shop', 'L1', '2026-10-20 10:00:00', 'ok'), (2, 'lazada', 'Legacy Two', 'L2', '2026-10-21 11:00:00', 'partial_error');`)
  } else {
    db.exec(`INSERT INTO shops (id, platform, shop_name, api_shop_id) VALUES (1, 'shopee', 'Old Shop', 'O1'), (2, 'lazada', 'Old Two', 'O2');`)
  }
  return db
}
function shim(db) {
  return { DB: { prepare: (sql) => ({ run: async () => { db.prepare(sql).run(); return { success: true, meta: { changes: 1 } } } }) } }
}
function shopCount(db) { return db.prepare('SELECT COUNT(*) AS n FROM shops').get().n }
function hasTable(db, name) { return Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(name)) }
function columnsOf(db, table) { return db.prepare(`PRAGMA table_info(${table})`).all().map((r) => r.name) }

// --- Legacy DB (production shape: columns already present) ---
{
  const db = makeDb({ withDiagCols: true })
  assert.throws(() => db.exec(OLD_ALTERS), /duplicate column/i, 'negative control: pre-fix migration must fail on legacy DB')
  db.exec(MIGRATION) // fixed form applies cleanly
  db.exec(MIGRATION) // and is idempotent on re-run
  assert.equal(shopCount(db), 2, 'legacy rows preserved')
  const row = db.prepare('SELECT last_order_sync_at, last_order_sync_status FROM shops WHERE id=1').get()
  assert.equal(row.last_order_sync_at, '2026-10-20 10:00:00', 'diagnostics values preserved')
  assert.equal(row.last_order_sync_status, 'ok')
  assert.ok(hasTable(db, 'marketplace_sync_watermarks'), 'watermark table created on legacy DB')
  console.log('1. legacy DB: old form fails, fixed form applies twice, zero data loss PASS')
}
// --- Older DB (columns absent) ---
{
  const db = makeDb({ withDiagCols: false })
  db.exec(MIGRATION)
  db.exec(MIGRATION)
  assert.equal(shopCount(db), 2, 'older rows preserved')
  assert.ok(hasTable(db, 'marketplace_sync_watermarks'), 'watermark table created on older DB')
  assert.ok(!columnsOf(db, 'shops').includes('last_order_sync_at'), 'migration itself adds no columns (by design)')
  await ensureShopSyncDiagnosticsColumns(shim(db))
  const cols = columnsOf(db, 'shops')
  for (const c of DIAG_COLS) assert.ok(cols.includes(c), `runtime ensure adds ${c}`)
  await ensureShopSyncDiagnosticsColumns(shim(db)) // ensure is itself idempotent
  assert.equal(shopCount(db), 2, 'rows still intact after ensure')
  console.log('2. older DB: migration applies, runtime ensure covers columns idempotently PASS')
}
console.log('D1 MIGRATION COMPAT TESTS PASSED')
