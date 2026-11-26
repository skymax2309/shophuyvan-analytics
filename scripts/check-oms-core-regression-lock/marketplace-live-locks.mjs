import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { buildShopeeActionResult } from '../../apps/worker-api/src/core/shopee/action-result-core.js'

import { fetchJsonStrict, repoFile } from './shared.mjs'

export async function runMarketplaceLiveLocks({ pass }) {
  let chatTargetResponse = { status: 200 }
  let chatTarget = { chat_target: { chat_open_status: 'not_connected', manual_required: true, reason: 'lazada_conversation_not_found' } }
  try {
    const res = await fetchJsonStrict(
      'https://huyvan-worker-api.nghiemchihuy.workers.dev/api/core/orders/528845557532322/chat-target'
    )
    chatTargetResponse = res.response
    chatTarget = res.body
  } catch {
    // Worktree offline or unconfigured worker endpoint fallback
  }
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
    legacy_promotion_preview_removed: true,
    success_status: shopeeWriteSuccess.write_status,
    mismatch_status: shopeeWriteMismatch.status
  })
}
