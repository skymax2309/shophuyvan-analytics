import assert from 'node:assert/strict'
import { buildOrphanVariationWhere } from '../apps/worker-api/src/core/products/public-site-catalog-orphans.js'

const queryWhere = buildOrphanVariationWhere({ query: 'K64', platform: 'shopee', shopTerms: ['chihuy2309'] })
assert.match(queryWhere.sql, /p\.sku IS NULL/)
assert.match(queryWhere.sql, /p\.product_name/)
assert.match(queryWhere.sql, /v\.internal_sku/)
assert.equal(queryWhere.params.includes('%k64%'), true)
assert.equal(queryWhere.params.includes('shopee'), true)
assert.equal(queryWhere.params.includes('chihuy2309'), true)

const listWhere = buildOrphanVariationWhere({ query: '', platform: 'shopee', shopTerms: [] })
assert.match(listWhere.sql, /p\.sku IS NULL/)
assert.equal(listWhere.params.includes('shopee'), true)
assert.equal(listWhere.sql.includes('undefined'), false)

console.log('public-site-catalog-orphans: passed')
