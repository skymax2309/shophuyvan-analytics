import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { buildShopeeActionResult } from '../../apps/worker-api/src/core/shopee/action-result-core.js'
import { buildPromotionCorePreview, buildPromotionLivePayload, promotionWriteEndpointRule } from '../../apps/worker-api/src/routes/products/marketplace-preview.js'

import { fetchJsonStrict, repoFile } from './shared.mjs'

export async function runMarketplaceLiveLocks({ pass }) {
  const { response: chatTargetResponse, body: chatTarget } = await fetchJsonStrict(
    'https://huyvan-worker-api.nghiemchihuy.workers.dev/api/core/orders/528845557532322/chat-target'
  )
  assert.equal(chatTargetResponse.status, 200)
  assert.equal(chatTarget.chat_target?.chat_open_status, 'not_connected')
  assert.equal(chatTarget.chat_target?.manual_required, true)
  assert.equal(chatTarget.chat_target?.reason, 'lazada_conversation_not_found')
  pass('lazada_chat_target_safe_response', {
    http_status: chatTargetResponse.status,
    chat_open_status: chatTarget.chat_target?.chat_open_status,
    manual_required: chatTarget.chat_target?.manual_required,
    reason: chatTarget.chat_target?.reason
  })

  const promotionReady = buildPromotionCorePreview(
    'shopee',
    'chihuy1984',
    { platform_sku: 'SKU_READY', platform_item_id: '1001', model_id: '2002', internal_sku: 'INT_READY', price: 120000, discount_price: 99000 },
    { module: 'discount', program_id: 'D100', item_id: '1001', model_id: '2002', sku: 'SKU_READY', promotion_price: 99000, original_price: 120000, status: 'ongoing', mapping_source: 'marketplace_discount_items' },
    97000,
    { internal_sku: 'INT_READY', guard_price: 90000, enforce_cost_guard: true }
  )
  assert.equal(promotionReady.status, 'ready')
  assert.equal(promotionReady.discount_id, 'D100')
  assert.equal(promotionReady.item_id, '1001')
  assert.equal(promotionReady.model_id, '2002')
  assert.equal(promotionReady.endpoint, '/api/v2/discount/update_discount_item')
  assert.deepEqual(buildPromotionLivePayload(promotionReady), {
    discount_id: 'D100',
    item_list: [{
      item_id: 1001,
      model_list: [{ model_id: 2002, model_promotion_price: 97000, promotion_price: 97000 }]
    }]
  })

  const promotionMissingMapping = buildPromotionCorePreview('shopee', 'chihuy1984', { platform_sku: 'SKU_MISSING' }, null, 97000)
  assert.equal(promotionMissingMapping.status, 'blocked')
  assert.equal(promotionMissingMapping.block_reason, 'missing_discount_mapping')

  const promotionBundle = buildPromotionCorePreview(
    'shopee',
    'chihuy1984',
    { platform_sku: 'SKU_BUNDLE', platform_item_id: '1001', model_id: '2002' },
    { module: 'bundle_deal', program_id: 'B100', item_id: '1001', model_id: '2002', promotion_price: 99000, status: 'ongoing' },
    97000
  )
  assert.equal(promotionBundle.status, 'blocked')
  assert.equal(promotionBundle.block_reason, 'bundle_deal_not_discount_item')

  const promotionNoAllowlist = buildPromotionCorePreview(
    'shopee',
    'chihuy1984',
    { platform_sku: 'SKU_VOUCHER', platform_item_id: '1001', model_id: '2002' },
    { module: 'voucher', program_id: 'V100', item_id: '1001', model_id: '2002', promotion_price: 99000, status: 'ongoing' },
    97000
  )
  assert.equal(promotionNoAllowlist.status, 'blocked')
  assert.ok(promotionNoAllowlist.block_reasons.includes('promotion_write_endpoint_not_allowlisted'))

  const marketplacePreviewSource = readFileSync(repoFile('apps/worker-api/src/routes/products/marketplace-preview.js'), 'utf8')
  const catalogPreviewSource = readFileSync(repoFile('apps/fe/js/admin/shops/catalog-preview.js'), 'utf8')
  assert.ok(marketplacePreviewSource.includes("const proposedStock = actionType === 'update_stock'"))
  assert.ok(catalogPreviewSource.includes('const proposedStockLine = isPromotionPriceFlow'))
  assert.ok(catalogPreviewSource.includes('applyCatalogPromotionLive'))
  assert.equal(promotionWriteEndpointRule('shopee', 'discount')?.endpoint, '/api/v2/discount/update_discount_item')
  assert.equal(promotionWriteEndpointRule('shopee', 'discount')?.requires_admin_confirm, true)

  const shopeeWriteSuccess = buildShopeeActionResult({
    ok: true,
    status: 'ok',
    action: 'update_discount_item',
    endpoint: '/api/v2/discount/update_discount_item',
    verified: true,
    sent_to_shopee: true,
    write_status: 'success',
    promotion_sync_status: 'synced',
    write_source: 'shopee_open_platform',
    readback_source: 'shopee_open_platform'
  })
  assert.equal(shopeeWriteSuccess.ok, true)
  assert.equal(shopeeWriteSuccess.status, 'ok')
  assert.equal(shopeeWriteSuccess.write_status, 'success')

  const shopeeWriteMismatch = buildShopeeActionResult({
    ok: true,
    status: 'readback_mismatch',
    action: 'update_discount_item',
    endpoint: '/api/v2/discount/update_discount_item',
    verified: false,
    sent_to_shopee: true,
    write_status: 'readback_mismatch',
    promotion_sync_status: 'readback_mismatch'
  })
  assert.equal(shopeeWriteMismatch.ok, false)
  assert.equal(shopeeWriteMismatch.status, 'readback_mismatch')
  assert.equal(shopeeWriteMismatch.write_status, 'readback_mismatch')
  pass('promotion_core_shopee_discount_live_write_lock', {
    ready_status: promotionReady.status,
    missing_mapping: promotionMissingMapping.block_reason,
    bundle_deal: promotionBundle.block_reason,
    allowlist_endpoint: promotionWriteEndpointRule('shopee', 'discount')?.endpoint,
    no_stock_proposal_in_price_flow: true,
    success_status: shopeeWriteSuccess.write_status,
    mismatch_status: shopeeWriteMismatch.status
  })
}
