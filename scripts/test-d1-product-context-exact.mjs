import fs from 'node:fs'

const read = path => fs.readFileSync(path, 'utf8')
const assert = (condition, message) => { if (!condition) throw new Error(message) }

const core = read('apps/worker-api/src/core/products/core-product-read-core.js')
assert(core.includes('TABLE_METADATA_CACHE_TTL_MS = 5 * 60 * 1000'), 'metadata cache TTL missing')
assert(core.includes('appendProductExactQueryWhere'), 'exact query helper missing')
assert(core.includes("lowerCoreText(options.match || options.mode) === 'exact'"), 'exact mode contract missing')
assert(core.includes("if (!rows.length) rows = await searchVariationRows"), 'exact early fallback variation missing')
assert(core.includes("if (!rows.length) rows = await searchKnowledgeRows"), 'exact early fallback knowledge missing')
assert(core.includes("match_mode: exact ? 'exact' : 'fuzzy'"), 'match mode response missing')

const route = read('apps/worker-api/src/routes/core-data/index.js')
assert(route.includes("match: url.searchParams.get('match') || url.searchParams.get('mode')"), 'route exact mode passthrough missing')

const context = read('apps/fe/js/dashboard/chat/context.js')
assert(context.includes('PRODUCT_CONTEXT_CACHE_TTL_MS = 5 * 60 * 1000'), 'chat product cache TTL missing')
assert(context.includes("match: 'exact'"), 'automatic message product lookup must be exact')
assert(context.includes('readProductContextCache(cacheKey)'), 'chat product cache read missing')
assert(context.includes('writeProductContextCache(cacheKey, products)'), 'chat product cache write missing')
const manualStart = context.indexOf('export async function searchProducts(')
const manualEnd = context.indexOf('\n}', manualStart) + 2
const manual = context.slice(manualStart, manualEnd)
assert(!manual.includes("match: 'exact'"), 'manual product search must remain fuzzy')

console.log('D1 product context exact regression passed')