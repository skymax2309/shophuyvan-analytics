import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  calculateOffMarketTax,
  normalizeOffMarketTaxPolicy
} from '../apps/worker-api/src/core/orders/off-market-order-core.js'
import { calculateMarketplaceReportRevenue } from '../apps/worker-api/src/core/finance/annual-summary-core.js'

assert.equal(normalizeOffMarketTaxPolicy('revenue_1_5'), 'revenue_1_5')
assert.equal(normalizeOffMarketTaxPolicy('anything_else'), 'none')

assert.deepEqual(calculateOffMarketTax(5951600, 'revenue_1_5'), {
  policy: 'revenue_1_5',
  vatRate: 0.01,
  vatAmount: 59516,
  pitRate: 0.005,
  pitAmount: 29758,
  totalAmount: 89274
})

assert.deepEqual(calculateOffMarketTax(5951600, 'none'), {
  policy: 'none',
  vatRate: null,
  vatAmount: null,
  pitRate: null,
  pitAmount: null,
  totalAmount: null
})

assert.equal(calculateMarketplaceReportRevenue({ platform: 'shopee', grossRevenue: 100000, refundAmount: 25000 }), 75000)
assert.equal(calculateMarketplaceReportRevenue({ platform: 'tiktok', grossRevenue: 34140400, refundAmount: 1993000 }), 34140400)
assert.equal(calculateMarketplaceReportRevenue({ platform: 'lazada', grossRevenue: 65316964, refundAmount: 0 }), 65316964)
assert.equal(calculateMarketplaceReportRevenue({ platform: 'shopee', grossRevenue: null, refundAmount: 100 }), null)

const [annualSource, orderCoreSource, routeSource, monthlySource] = await Promise.all([
  readFile(new URL('../apps/worker-api/src/core/finance/annual-summary-core.js', import.meta.url), 'utf8'),
  readFile(new URL('../apps/worker-api/src/core/orders/off-market-order-core.js', import.meta.url), 'utf8'),
  readFile(new URL('../apps/worker-api/src/routes/orders/off-market-orders.js', import.meta.url), 'utf8'),
  readFile(new URL('../apps/fe/js/dashboard/monthly.js', import.meta.url), 'utf8')
])
assert.match(annualSource, /finance_off_market_entries/)
assert.match(orderCoreSource, /filter\(value => value !== null\)/)
assert.doesNotMatch(orderCoreSource, /value !== null && value > 0/)
assert.match(routeSource, /\/api\/orders\/off-market\/preview/)
assert.match(routeSource, /\/api\/orders\/off-market\/confirm/)
assert.match(monthlySource, /\/api\/finance\/annual-summary/)
assert.doesNotMatch(monthlySource, /totalRevenue \* 0\.015/)

console.log('off-market finance core contract passed')
