import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const syncSource = await readFile(new URL('../apps/worker-api/src/routes/api-sync/shopee/products/sync.js', import.meta.url), 'utf8')
const knowledgeCallStart = syncSource.indexOf('knowledgeResult = await saveProductKnowledgeBatch')
assert.ok(knowledgeCallStart > 0)
const knowledgeCall = syncSource.slice(knowledgeCallStart, knowledgeCallStart + 420)
assert.match(knowledgeCall, /products\s*\n\s*\}/)
assert.doesNotMatch(knowledgeCall, /products:\s*syncProducts/)
assert.match(syncSource, /SHOPEE_PRODUCT_CATEGORY_PATH/)
assert.match(syncSource, /saved_shopee_categories/)

const knowledgeSource = await readFile(new URL('../apps/worker-api/src/core/products/product-knowledge-core.js', import.meta.url), 'utf8')
assert.match(knowledgeSource, /item_status TEXT DEFAULT 'NORMAL'/)
assert.match(knowledgeSource, /last_seen_at TEXT DEFAULT ''/)

console.log('shopee product knowledge completeness tests passed')
