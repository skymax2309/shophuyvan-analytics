import assert from 'node:assert/strict'

import { unavailableSendState } from '../apps/chat-worker-api/src/core/capability-core.js'
import { writeLine } from './test-output.mjs'

const browserHelperState = unavailableSendState({
  shop_chat_mode: 'browser_helper',
  send_capability: 'manual_only',
  sync_capability: 'browser_helper'
})

assert.equal(browserHelperState.status, 'queued_for_browser_helper')
assert.equal(browserHelperState.error_code, 'browser_helper_required')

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

writeLine('chat browser helper send capability passed')
