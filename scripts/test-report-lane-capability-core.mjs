import assert from 'node:assert/strict'
import { buildReportLaneMatrixFromRows } from '../apps/worker-api/src/core/operations/report-lane-capability-core.js'

const matrix = buildReportLaneMatrixFromRows([
  {
    platform: 'shopee',
    shop_name: 'chihuy1984',
    capability_mode: 'api_active',
    capability_badge: 'Có API',
    operator_guide: 'Shopee API'
  },
  {
    platform: 'shopee',
    shop_name: 'khogiadungcona',
    capability_mode: 'manual_reference',
    capability_badge: 'Tham chiếu tay',
    operator_guide: 'Shopee browser'
  },
  {
    platform: 'lazada',
    shop_name: 'kinhdoanhonlinegiasoc@gmail.com',
    capability_mode: 'api_active',
    capability_badge: 'Có API',
    operator_guide: 'Lazada API'
  },
  {
    platform: 'tiktok',
    shop_name: '0909128999',
    capability_mode: 'manual_reference',
    capability_badge: 'Tham chiếu tay',
    operator_guide: 'TikTok browser'
  }
])

const shopee = matrix.find(item => item.platform === 'shopee')
assert.ok(shopee, 'Shopee platform missing')

const shopeeApiShop = shopee.shops.find(item => item.shop_name === 'chihuy1984')
assert.equal(shopeeApiShop.report_lanes.find(item => item.report_key === 'doanh_thu')?.lane, 'api')
assert.equal(shopeeApiShop.report_lanes.find(item => item.report_key === 'hoa_don')?.lane, 'browser_bot')
assert.equal(shopeeApiShop.report_lanes.find(item => item.report_key === 'hoa_don')?.data_api_supported, true)
assert.equal(shopeeApiShop.report_lanes.find(item => item.report_key === 'don_hang')?.lane, 'browser_bot')
assert.equal(shopeeApiShop.report_lanes.find(item => item.report_key === 'don_hang')?.data_api_supported, true)

const shopeeBrowserShop = shopee.shops.find(item => item.shop_name === 'khogiadungcona')
assert.equal(shopeeBrowserShop.report_lanes.find(item => item.report_key === 'doanh_thu')?.lane, 'browser_bot')

const lazada = matrix.find(item => item.platform === 'lazada')
assert.ok(lazada, 'Lazada platform missing')
assert.equal(lazada.shops[0].report_lanes.find(item => item.report_key === 'doanh_thu')?.lane, 'browser_bot')
assert.equal(lazada.shops[0].report_lanes.find(item => item.report_key === 'doanh_thu')?.data_api_supported, true)
assert.equal(lazada.shops[0].report_lanes.find(item => item.report_key === 'don_hang')?.data_api_supported, true)

const tiktok = matrix.find(item => item.platform === 'tiktok')
assert.ok(tiktok, 'TikTok platform missing')
assert.equal(tiktok.shops[0].report_lanes.find(item => item.report_key === 'don_hang')?.lane, 'browser_bot')
assert.equal(tiktok.shops[0].report_lanes.find(item => item.report_key === 'don_hang')?.data_api_supported, false)

process.stdout.write('test-report-lane-capability-core: ok\n')
