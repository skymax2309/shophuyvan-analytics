import assert from 'node:assert/strict'
import fs from 'node:fs'

const catalogPath = new URL('../apps/worker-api/src/core/products/public-site-catalog-core.js', import.meta.url)
const reviewsPath = new URL('../apps/worker-api/src/core/reviews/core.js', import.meta.url)

const catalog = fs.readFileSync(catalogPath, 'utf8')
const reviews = fs.readFileSync(reviewsPath, 'utf8')

const mergeStart = catalog.indexOf('async function mergeReviewMetrics')
const mergeEnd = catalog.indexOf('\nasync function tableColumnSet', mergeStart)
assert.ok(mergeStart >= 0 && mergeEnd > mergeStart, 'mergeReviewMetrics block missing')
const mergeBlock = catalog.slice(mergeStart, mergeEnd)
assert.match(mergeBlock, /WHERE platform = \?/) 
assert.match(mergeBlock, /GROUP BY platform, platform_item_id/)
assert.doesNotMatch(mergeBlock, /LOWER\(COALESCE\(platform/)
assert.match(reviews, /CREATE INDEX IF NOT EXISTS idx_marketplace_product_reviews_item_public[\s\S]*ON marketplace_product_reviews\(platform, platform_item_id, reviewed_at\)/)

for (const functionName of ['countReviewCatalogMappingGaps', 'listReviewCatalogGaps']) {
  const start = reviews.indexOf(`async function ${functionName}`)
  const end = reviews.indexOf('\nasync function ', start + 1)
  const block = reviews.slice(start, end > start ? end : reviews.length)
  assert.match(block, /platform = \?/)
  assert.doesNotMatch(block, /LOWER\(platform\) = \?/)
}

console.log('Review D1 hotpath direct-platform/index contract passed')
