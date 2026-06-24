import assert from 'node:assert/strict'
import { summarizeShopeeOutletEligibility } from '../apps/worker-api/src/core/products/shopee-outlet-eligibility-core.js'
import { writeLine } from './test-output.mjs'

const blockedByStructure = summarizeShopeeOutletEligibility({
  shopRow: {
    shop_name: 'GIA DUNG HUY VAN',
    api_shop_id: '170044686',
    capability_mode: 'api_active'
  },
  snapshot: {
    updated_at: '2026-06-24T05:12:37.959Z',
    shop_info: {
      is_mart_shop: false,
      is_outlet_shop: false,
      shop_fulfillment_flag: 'Others'
    }
  },
  mappingProbe: {
    mapping_permission_status: 'unknown'
  }
})

assert.equal(blockedByStructure.eligible, false)
assert.equal(blockedByStructure.eligibility_status, 'blocked')
assert.equal(blockedByStructure.block_code, 'shop_not_mart_or_outlet')

const blockedByPermission = summarizeShopeeOutletEligibility({
  shopRow: {
    shop_name: 'Instant Mart Outlet',
    api_shop_id: '225034791',
    capability_mode: 'api_active'
  },
  snapshot: {
    updated_at: '2026-06-24T05:12:37.959Z',
    shop_info: {
      is_mart_shop: false,
      is_outlet_shop: true,
      shop_fulfillment_flag: 'Outlet'
    }
  },
  mappingProbe: {
    mapping_permission_status: 'api_permission_missing',
    mapping_error_message: 'This app type has no permission to this API.'
  }
})

assert.equal(blockedByPermission.eligible, false)
assert.equal(blockedByPermission.block_code, 'mapping_permission_missing')
assert.equal(blockedByPermission.next_action, 'request_shopee_permission')

const eligible = summarizeShopeeOutletEligibility({
  shopRow: {
    shop_name: 'Instant Mart Outlet',
    api_shop_id: '225034791',
    capability_mode: 'api_active'
  },
  snapshot: {
    updated_at: '2026-06-24T05:12:37.959Z',
    shop_info: {
      is_mart_shop: true,
      is_outlet_shop: false,
      shop_fulfillment_flag: 'Mart'
    }
  },
  mappingProbe: {
    mapping_permission_status: 'confirmed',
    mapping_probe_checked_at: '2026-06-24 12:34:56'
  }
})

assert.equal(eligible.eligible, true)
assert.equal(eligible.eligibility_status, 'eligible')
assert.equal(eligible.next_action, 'ready_for_outlet_mapping')

writeLine('shopee outlet eligibility core passed')
