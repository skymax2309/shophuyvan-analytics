import assert from 'node:assert/strict'
import fs from 'node:fs'

const source = fs.readFileSync('apps/worker-api/src/core/reviews/core.js', 'utf8')
const saveStart = source.indexOf('export async function saveReviewRows')
const saveEnd = source.indexOf('async function safeFirst', saveStart)
assert.ok(saveStart >= 0 && saveEnd > saveStart)
const saveBlock = source.slice(saveStart, saveEnd)
assert.doesNotMatch(saveBlock, /UPDATE marketplace_product_catalog_snapshots/)
assert.doesNotMatch(saveBlock, /comment_count\s*=/)
assert.doesNotMatch(saveBlock, /rating_star\s*=/)
assert.match(saveBlock, /marketplace_product_reviews/)

console.log('review core aggregate separation passed')
