import assert from 'node:assert/strict'
import fs from 'node:fs'
import { isReviewCoverageStale, markReviewCoverageItem, selectReviewCoverageCandidates } from '../apps/worker-api/src/core/reviews/sync-coverage-cursor.js'

const cursorSource = fs.readFileSync('apps/worker-api/src/core/reviews/sync-coverage-cursor.js', 'utf8')
assert.match(cursorSource, /c\.last_checked_at IS NULL OR c\.last_checked_at = ''/)
assert.match(cursorSource, /COALESCE\(c\.last_checked_at, ''\) ASC/)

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

const insertBinds = []
const fakeEnv = {
  DB: {
    prepare(sql) {
      if (sql.includes('INSERT INTO review_sync_coverage_cursor')) {
        return {
          bind(...args) {
            insertBinds.push(args)
            return { run: async () => ({}) }
          }
        }
      }
      return { run: async () => ({}) }
    }
  }
}
await markReviewCoverageItem(fakeEnv, {
  platform: 'lazada',
  shop: 'shop@example.com',
  platform_item_id: '3012723541'
}, { fetched_count: 0, saved_count: 2 })
assert.equal(insertBinds[0][3], 'ok')
console.log('review sync coverage cursor passed')
