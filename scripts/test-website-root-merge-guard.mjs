import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const core = await readFile(new URL('../apps/worker-api/src/core/products/website-publication/root-merge-core.js', import.meta.url), 'utf8')
const planner = await readFile(new URL('../apps/worker-api/src/core/products/website-publication/root-merge-planner.js', import.meta.url), 'utf8')
const schema = await readFile(new URL('../apps/worker-api/src/core/products/website-publication/schema.js', import.meta.url), 'utf8')
const drawer = await readFile(new URL('../apps/fe/js/admin/website-publication/drawer.js', import.meta.url), 'utf8')

assert.match(schema, /CREATE TABLE IF NOT EXISTS product_root_merge_locks/)
assert.match(core, /INSERT INTO product_root_merge_locks/)
assert.match(core, /EXISTS \(SELECT 1 FROM product_root_merge_events/)
assert.match(core, /WEBSITE_ROOT_MERGE_PREVIEW_STALE/)
assert.match(core, /DELETE FROM product_root_merge_locks WHERE merge_id = \?/)
assert.match(core, /if \(!changeCount\(results\?\.\[eventStatementIndex\]\)\) throw new Error\('WEBSITE_ROOT_MERGE_PREVIEW_STALE'\)/)
assert.match(planner, /membership_id.*member\.sku/)
assert.doesNotMatch(planner, /normalizeWebsiteSku|toUpperCase\(/)
assert.match(schema, /const ensuredDatabases = new WeakSet\(\)/)
assert.match(schema, /ensuredDatabases\.has\(database\)/)
assert.doesNotMatch(core, /publication_status\s*=\s*CASE[\s\S]{0,180}ELSE 'published'/)
assert.doesNotMatch(core, /UPDATE website_product_source_links[\s\S]{0,180}WHERE root_id IN/)
assert.match(drawer, /Sẽ giữ lại/)
assert.match(drawer, /Sẽ gộp vào/)
assert.match(drawer, /không tự đăng bài/i)

console.log('website root merge guard tests passed')
