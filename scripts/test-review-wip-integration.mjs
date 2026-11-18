// Review D1 index + retention cutoff + repair query ownership.
// Real in-memory SQLite behind a D1-compatible async binding. No live service I/O.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { ensureReviewCoreTables } from '../apps/worker-api/src/core/reviews/core.js'
import { createReviewWorkspaceCore } from '../apps/worker-api/src/core/reviews/workspace-core.js'
import { compactHistoricalReviewRawData } from '../apps/worker-api/src/core/operations/d1-retention-review-core.js'

function binding(db, sql, args = []) {
  return {
    bind(...values) { return binding(db, sql, values) },
    async all() { return { results: db.prepare(sql).all(...args) } },
    async first() { return db.prepare(sql).get(...args) || null },
    async run() {
      const result = db.prepare(sql).run(...args)
      return { meta: { changes: Number(result.changes || 0) } }
    }
  }
}
const db = new DatabaseSync(':memory:')
try {
  const env = { REVIEW_DB: { prepare: sql => binding(db, sql) }, REVIEW_DB_REQUIRED: 'true' }
  await ensureReviewCoreTables(env)
  const indexes = db.prepare("PRAGMA index_list(marketplace_product_reviews)").all()
  assert.equal(indexes.some(row => row.name === 'idx_marketplace_product_reviews_updated_at'), true)
  const insert = db.prepare(
    'INSERT INTO marketplace_product_reviews(platform,shop,review_id,reviewed_at,updated_at,raw_data) ' +
      'VALUES (?,?,?,?,?,?)'
  )
  insert.run('shopee', 'ShopA', 'R1', '2026-11-10', '2026-11-10 10:00:00', '{"raw":"old"}')
  insert.run('shopee', 'ShopA', 'R2', '2026-11-16', '2026-11-16 00:00:00', '{"raw":"boundary"}')
  insert.run('shopee', 'ShopA', 'R3', '2026-11-18', '2026-11-18 10:00:00', '{"raw":"new"}')
  const cutoff = '2026-11-16'
  const before = db.prepare(
    "SELECT review_id FROM marketplace_product_reviews WHERE date(updated_at) < date(?)"
  ).all(cutoff).map(row => row.review_id)
  const after = db.prepare(
    "SELECT review_id FROM marketplace_product_reviews WHERE updated_at < ?"
  ).all(cutoff).map(row => row.review_id)
  assert.deepEqual(after, before)
  assert.deepEqual(after, ['R1'])
  const plan = db.prepare(
    'EXPLAIN QUERY PLAN SELECT review_id FROM marketplace_product_reviews WHERE updated_at < ?'
  ).all(cutoff).map(row => row.detail).join(' | ')
  assert.match(plan, /USING INDEX idx_marketplace_product_reviews_updated_at/)
  const preview = await compactHistoricalReviewRawData(env, new Date('2026-11-19T00:00:00Z'), {
    retention_days: 3, batch_size: 20, dry_run: true
  })
  assert.equal(preview.cutoff_date, cutoff)
  assert.equal(preview.rows_compacted, 1)
  assert.equal(preview.archive_objects, 0)
  assert.equal(preview.verified_archive_objects, 0)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM marketplace_product_reviews').get().n, 3)
} finally {
  db.close()
}

const queries = []
const reviewRow = {
  id: 7, platform: 'shopee', shop: 'ShopA',
  platform_item_id: 'P1', item_sku: '', product_name: ''
}
const ctx = {
  ensureReviewCoreTables: async () => {},
  cleanText: value => String(value || '').trim(),
  lowerText: value => String(value || '').trim().toLowerCase(),
  safeAll: async (_db, sql, params = []) => {
    queries.push({ sql: String(sql), params })
    return String(sql).includes('FROM marketplace_product_reviews') ? [reviewRow] : []
  },
  buildReviewCatalogMaps: () => ({}),
  buildReviewKnowledgeMaps: () => ({}),
  pickReviewCatalogMatch: () => ({ match: null, match_mode: '' }),
  pickReviewKnowledgeMatch: () => ({ match: null, match_mode: '' }),
  isUnknownReviewProductName: () => false,
  numberValue: Number,
  listReviewCatalogGaps: async () => [],
  countReviewCatalogMappingGaps: async () => 0
}
const fakeEnv = {
  REVIEW_DB: { prepare: () => {}, batch: async () => [] },
  DB: { prepare: () => {} }
}
const result = await createReviewWorkspaceCore(ctx).repairReviewCatalogMapping(
  fakeEnv, { platform: 'SHOPEE', shop: 'ShopA', limit: 10 }
)
assert.equal(result.status, 'ok')
assert.equal(result.scanned, 1)
assert.equal(result.matched, 0)
assert.equal(result.updated, 0)
assert.equal(queries.length, 3)
assert.match(queries[0].sql, /AND platform = \?/)
assert.match(queries[1].sql, /FROM marketplace_product_catalog_snapshots/)
assert.match(queries[1].sql, /platform = \?/)
assert.match(queries[2].sql, /FROM marketplace_product_knowledge/)
assert.match(queries[2].sql, /LOWER\(platform\) = \?/)
for (const query of queries) {
  assert.equal(query.params[0], 'shopee')
  assert.equal(query.params[1], 'ShopA')
}
process.stdout.write('Review SQLite retention/index parity and repair query binding: PASS\n')
