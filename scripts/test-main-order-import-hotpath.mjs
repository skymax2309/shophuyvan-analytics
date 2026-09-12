import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const root = new URL('../', import.meta.url)
const read = relative => readFile(new URL(relative, root), 'utf8')

const importSource = await read('apps/worker-api/src/routes/orders/import-orders-v2.js')
const costSource = await read('apps/worker-api/src/routes/orders/cost-resolution.js')
const publicCatalogHelpers = await read('apps/worker-api/src/core/products/public-site-catalog-helpers.js')

assert.match(importSource, /if \(!statusOnly && itemRows\.length\)/, 'status-only must bypass product cost resolution')
assert.match(importSource, /loadSkuResolutionMaps\(env, itemRows\)/, 'full import must scope variation mapping to incoming items')

const statusOnlyIndex = importSource.indexOf('if (!statusOnly && itemRows.length)')
const productScanIndex = importSource.indexOf('FROM products`')
const mapLoadIndex = importSource.indexOf('loadSkuResolutionMaps(env, itemRows)')
assert.ok(statusOnlyIndex >= 0 && productScanIndex > statusOnlyIndex && mapLoadIndex > statusOnlyIndex)

assert.match(costSource, /WHERE map_status = 'MAPPED'[\s\S]*AND platform = \?[\s\S]*AND shop = \?/, 'scoped variation lookup must constrain normalized platform/shop without wrapping indexed platform')
assert.doesNotMatch(costSource, /AND LOWER\(platform\) = \?/, 'scoped variation lookup must preserve direct indexed platform comparison')
assert.match(costSource, /platform_sku IN \(\$\{placeholders\}\)/, 'scoped variation lookup must constrain candidate SKU')
assert.match(costSource, /SELECT platform_sku, internal_sku FROM sku_alias WHERE platform_sku IN/, 'alias lookup must be scoped to incoming identities')
assert.match(publicCatalogHelpers, /LEFT JOIN marketplace_product_catalog_snapshots cms/, 'public catalog must use the current snapshot read model directly')
assert.match(publicCatalogHelpers, /cms\.platform = v\.platform[\s\S]*cms\.shop = v\.shop[\s\S]*cms\.platform_item_id = v\.platform_item_id/, 'catalog metrics join must preserve shop identity')
const catalogJoinBlock = publicCatalogHelpers.slice(publicCatalogHelpers.indexOf('export function catalogMetricsJoinSql'), publicCatalogHelpers.indexOf('export function reviewMetricsJoinSql'))
assert.doesNotMatch(catalogJoinBlock, /GROUP BY|MAX\(|LOWER\(COALESCE/, 'catalog read path must not aggregate the whole snapshot table')

console.log('MAIN order import hotpath regression passed')
