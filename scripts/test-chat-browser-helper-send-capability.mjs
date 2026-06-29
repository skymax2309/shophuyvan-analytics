import assert from 'node:assert/strict'

import { canSendLive, resolveChatCapability, unavailableSendState } from '../apps/chat-worker-api/src/core/capability-core.js'
import { writeLine } from './test-output.mjs'

const browserHelperState = unavailableSendState({
  shop_chat_mode: 'browser_helper',
  send_capability: 'browser_helper',
  sync_capability: 'browser_helper'
})

assert.equal(browserHelperState.status, 'queued_for_browser_helper')
assert.equal(browserHelperState.error_code, 'browser_helper_required')
assert.equal(canSendLive({
  shop_chat_mode: 'browser_helper',
  send_capability: 'browser_helper',
  sync_capability: 'browser_helper'
}), false)

const manualState = unavailableSendState({
  shop_chat_mode: 'manual',
  send_capability: 'manual_only',
  sync_capability: 'manual_import'
})

assert.equal(manualState.status, 'manual_pending')
assert.equal(manualState.error_code, 'manual_send_required')

const disabledState = unavailableSendState({
  shop_chat_mode: 'disabled',
  send_capability: 'none',
  sync_capability: 'none'
})

assert.equal(disabledState.status, 'failed')
assert.equal(disabledState.error_code, 'adapter_not_configured')

const legacyTiktokCapability = resolveChatCapability({}, {
  channel: 'tiktok',
  shop_id: '0909128999',
  shop_chat_mode: 'manual',
  send_capability: 'none',
  sync_capability: 'manual_import'
})

assert.deepEqual(legacyTiktokCapability, {
  shop_chat_mode: 'browser_helper',
  send_capability: 'browser_helper',
  sync_capability: 'browser_helper'
})

const legacyShopeeNoApiCapability = resolveChatCapability({}, {
  channel: 'shopee',
  shop_id: 'khogiadungcona',
  shop_chat_mode: 'manual',
  send_capability: 'manual_only',
  sync_capability: 'manual_import'
})

assert.deepEqual(legacyShopeeNoApiCapability, {
  shop_chat_mode: 'browser_helper',
  send_capability: 'browser_helper',
  sync_capability: 'browser_helper'
})

const bridgeCapabilityMustStayBridge = resolveChatCapability({
  SHOPEE_CHAT_BRIDGE_URL: 'https://example.com',
  SHOPEE_CHAT_BRIDGE_SECRET: 'secret'
}, {
  channel: 'shopee',
  shop_id: '170044686',
  shop_chat_mode: 'api',
  send_capability: 'bridge',
  sync_capability: 'polling_api'
})

assert.deepEqual(bridgeCapabilityMustStayBridge, {
  shop_chat_mode: 'api',
  send_capability: 'bridge',
  sync_capability: 'polling_api'
})

writeLine('chat browser helper send capability passed')
