import assert from 'node:assert/strict'
import fs from 'node:fs'
import { reviewSyncBounds } from '../apps/worker-api/src/core/reviews/sync-coverage-cursor.js'

const raw = reviewSyncBounds({
  shop_limit: 100,
  item_limit: 1000,
  max_pages: 100,
  max_windows: 100,
  subrequest_budget: 1000
})

assert.equal(raw.shop_limit, 5)
assert.equal(raw.item_limit, 30)
assert.equal(raw.max_pages, 3)
assert.equal(raw.max_windows, 8)
assert.equal(raw.subrequest_budget, 45)

const scheduler = fs.readFileSync('apps/worker-api/src/cron/worker-scheduled-jobs.js', 'utf8')
const reviewsRoute = fs.readFileSync('apps/worker-api/src/routes/reviews/index.js', 'utf8')
assert.match(scheduler, /item_limit:\s*3/)
assert.match(scheduler, /subrequest_budget:\s*18/)
assert.match(scheduler, /max_pages:\s*2/)
assert.match(scheduler, /page_size:\s*100/)
assert.match(scheduler, /coverage_interval_hours:\s*6/)
assert.match(scheduler, /runReviewCoverageJobs/)
assert.match(scheduler, /event\.cron === '\*\/5 \* \* \* \*'/)
assert.match(scheduler, /await runReviewCoverageJobs\(event, env\)/)
assert.match(scheduler, /reviewSlot/)
assert.match(scheduler, /selectReviewShop/)
assert.match(scheduler, /reviewTargets/)
assert.match(scheduler, /for \(const reviewShop of reviewTargets\)/)
assert.match(scheduler, /shop_limit:\s*1/)
assert.match(reviewsRoute, /response\.item_comment_list/)

console.log('review sync bounds passed')
