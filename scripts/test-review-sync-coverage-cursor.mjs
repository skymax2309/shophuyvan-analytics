// Review cursor: canonical lowercase platform, original-case shop identity, indexed reads.
// Synthetic SQLite/D1 shim only. No production network or storage.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import {
  ensureReviewSyncCoverageTable,
  isReviewCoverageStale,
  loadReviewCoverageCandidates,
  markReviewCoverageItem,
  selectReviewCoverageCandidates
} from '../apps/worker-api/src/core/reviews/sync-coverage-cursor.js'

const now = Date.parse('2026-07-10T12:00:00+07:00')
const recent = '2026-07-10 11:30:00'
const old = '2026-07-09 11:00:00'
assert.equal(isReviewCoverageStale('', now, 24), true)
assert.equal(isReviewCoverageStale(old, now, 24), true)
assert.equal(isReviewCoverageStale(recent, now, 24), false)
const candidates = selectReviewCoverageCandidates([
  { platform_item_id: 'K148', last_checked_at: recent },
  { platform_item_id: 'K059', last_checked_at: old },
  { platform_item_id: 'K243', last_checked_at: '' }
], { limit: 2, now, interval_hours: 24 })
assert.deepEqual(candidates.map(row => row.platform_item_id), ['K059', 'K243'])

function bindable(db, sql, args = []) {
  return {
    bind(...values) { return bindable(db, sql, values) },
    async all() { return { results: db.prepare(sql).all(...args) } },
    async first() { return db.prepare(sql).get(...args) || null },
    async run() {
      const result = db.prepare(sql).run(...args)
      return { success: true, meta: { changes: Number(result.changes || 0) } }
    }
  }
}
const bridge = db => ({ prepare: sql => bindable(db, sql) })
const mainDb = new DatabaseSync(':memory:')
const reviewDb = new DatabaseSync(':memory:')
try {
  mainDb.exec(
    'CREATE TABLE marketplace_product_catalog_snapshots (' +
      'platform TEXT, shop TEXT, shop_id TEXT, platform_item_id TEXT, item_sku TEXT, ' +
      'product_name TEXT, comment_count INTEGER, rating_star REAL, updated_at TEXT)'
  )
  mainDb.exec(
    "INSERT INTO marketplace_product_catalog_snapshots VALUES " +
      "('shopee','ShopA','shop-1','P1','SKU1','Product 1',3,5,'2026-07-10')," +
      "('shopee','ShopA','shop-1','P2','SKU2','Product 2',2,5,'2026-07-10')"
  )
  const env = { DB: bridge(mainDb), REVIEW_DB: bridge(reviewDb), REVIEW_DB_REQUIRED: 'true' }
  await ensureReviewSyncCoverageTable(env)
  reviewDb.exec(
    "INSERT INTO review_sync_coverage_cursor (platform,shop,platform_item_id,last_checked_at) " +
      "VALUES ('shopee','ShopA','P1','2026-07-09 11:00:00')"
  )
  await markReviewCoverageItem(env, {
    platform: 'SHOPEE', shop: 'ShopA', platform_item_id: 'P1'
  }, { saved_count: 1 })
  const matchingRows = reviewDb.prepare(
    "SELECT platform, shop, platform_item_id, last_status FROM review_sync_coverage_cursor " +
      "WHERE platform_item_id='P1'"
  ).all()
  assert.equal(matchingRows.length, 1, 'upsert must not duplicate legacy ShopA row')
  assert.equal(matchingRows[0].platform, 'shopee')
  assert.equal(matchingRows[0].shop, 'ShopA')
  assert.equal(matchingRows[0].last_status, 'ok')
  const due = await loadReviewCoverageCandidates(env, {
    platform: 'SHOPEE', shop: 'shopa', item_limit: 2
  })
  assert.deepEqual(due.map(row => row.platform_item_id), ['P2'])
  const queryPlan = reviewDb.prepare(
    'EXPLAIN QUERY PLAN SELECT platform_item_id FROM review_sync_coverage_cursor WHERE platform = ?'
  ).all('shopee').map(row => row.detail).join(' | ')
  assert.match(queryPlan, /SEARCH .* USING (COVERING )?INDEX .*\(platform=\?\)/)
  process.stdout.write('review cursor SQLite/D1 identity, due rows and index plan: PASS\n')
} finally {
  mainDb.close()
  reviewDb.close()
}
