import assert from 'node:assert/strict'

import { resolveChatCapability } from '../apps/chat-worker-api/src/core/capability-core.js'
import {
  planConversationCapabilityRepair,
  repairStoredConversationCapabilities
} from '../apps/chat-worker-api/src/core/conversation-repair-core.js'
import { writeLine } from './test-output.mjs'

const bridgeEnv = {
  SHOPEE_CHAT_BRIDGE_URL: 'https://example.com/chat-bridge',
  SHOPEE_CHAT_BRIDGE_SECRET: 'test-secret'
}

const noApiCapability = resolveChatCapability(bridgeEnv, {
  channel: 'shopee',
  shop_id: 'khogiadungcona'
})

assert.deepEqual(noApiCapability, {
  shop_chat_mode: 'browser_helper',
  send_capability: 'browser_helper',
  sync_capability: 'browser_helper'
})

const pilotScope = {
  scope: 'pilot',
  allowlist: ['conv_api']
}

const eligiblePlan = planConversationCapabilityRepair(bridgeEnv, {
  id: 'conv_api',
  channel: 'shopee',
  shop_id: '170044686',
  status: 'open',
  shop_chat_mode: 'api',
  send_capability: 'none',
  sync_capability: 'polling_api'
}, pilotScope)

assert.equal(eligiblePlan.eligible, true)
assert.equal(eligiblePlan.next.send_capability, 'bridge')

const unlistedPlan = planConversationCapabilityRepair(bridgeEnv, {
  id: 'conv_other',
  channel: 'shopee',
  shop_id: '170044686',
  status: 'open',
  shop_chat_mode: 'api',
  send_capability: '',
  sync_capability: 'polling_api'
}, pilotScope)

assert.equal(unlistedPlan.eligible, false)
assert.equal(unlistedPlan.reason, 'scope_not_allowed')

const noEvidencePlan = planConversationCapabilityRepair(bridgeEnv, {
  id: 'conv_api',
  channel: 'shopee',
  shop_id: '170044686',
  status: 'open',
  shop_chat_mode: 'disabled',
  send_capability: 'none',
  sync_capability: 'none'
}, pilotScope)

assert.equal(noEvidencePlan.eligible, false)
assert.equal(noEvidencePlan.reason, 'api_evidence_missing')

const prepared = []
const updates = []
const db = {
  prepare(sql) {
    prepared.push(sql)
    return {
      bind(...bindings) {
        return {
          async all() {
            assert.equal(bindings.length, 1)
            return {
              results: [
                {
                  id: 'conv_api',
                  channel: 'shopee',
                  shop_id: '170044686',
                  status: 'open',
                  shop_chat_mode: 'api',
                  send_capability: 'none',
                  sync_capability: 'polling_api'
                },
                {
                  id: 'conv_other',
                  channel: 'shopee',
                  shop_id: '170044686',
                  status: 'open',
                  shop_chat_mode: 'api',
                  send_capability: '',
                  sync_capability: 'polling_api'
                }
              ]
            }
          },
          async run() {
            updates.push(bindings)
            return { meta: { changes: 1 } }
          }
        }
      }
    }
  }
}

const repairResult = await repairStoredConversationCapabilities({
  ...bridgeEnv,
  DB: db
}, {
  dry_run: false,
  limit: 20,
  scope: pilotScope
})

assert.equal(repairResult.scanned, 2)
assert.equal(repairResult.eligible, 1)
assert.equal(repairResult.repaired, 1)
assert.equal(repairResult.skipped.scope_not_allowed, 1)
assert.equal(updates.length, 1)
assert.deepEqual(updates[0].slice(0, 3), ['api', 'bridge', 'polling_api'])
assert.match(prepared[0], /send_capability/i)

writeLine('chat capability repair passed')
