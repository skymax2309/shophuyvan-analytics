import assert from 'node:assert/strict'
import {
  normalizeProductKnowledgeInput
} from '../apps/worker-api/src/core/products/product-knowledge-core.js'

const normalized = normalizeProductKnowledgeInput({
  platform: 'Shopee',
  shop: 'chihuy1984',
  product: {
    item_id: 123,
    item_name: 'San pham thu',
    item_status: 'UNLIST',
    item_sku: 'K123',
    variations: [{ sku: 'K123', stock: 0 }]
  }
})

assert.equal(normalized.platform, 'shopee')
assert.equal(normalized.platform_item_id, '123')
assert.equal(normalized.item_status, 'UNLIST')
assert.match(normalized.last_seen_at, /^\d{4}-\d{2}-\d{2}T/)

console.log('product knowledge listing status tests passed')
