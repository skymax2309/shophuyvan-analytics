import assert from 'node:assert/strict'
import { buildAgentEvidence } from '../apps/chat-worker-api/src/core/ai-agent-evidence-core.js'
import { buildAiReplyContext } from '../apps/chat-worker-api/src/core/ai-context-core.js'
import { productContextControlledReply, resolveProductContext } from '../apps/chat-worker-api/src/core/product-context-core.js'
import { writeLine } from './test-output.mjs'

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' }
  })
}

const conversation = {
  id: 'conv-shopee-1',
  channel: 'shopee',
  shop_id: '170044686',
  customer_id: 'cust-1'
}

const messages = [
  {
    id: 'msg-1',
    sender_type: 'customer',
    text: 'Sp này còn hàng không ạ?',
    product_ids: ['24066761868'],
    attachments: []
  }
]

const env = {
  CORE_FETCH: async (url) => {
    const href = String(url)
    if (href.includes('/api/core/orders/by-conversation/')) {
      return jsonResponse({
        ok: false,
        error_code: 'core_context_fetch_failed',
        error_message: 'bridge read timeout'
      }, 503)
    }
    if (href.includes('/api/core/products/search?')) {
      return jsonResponse({
        ok: true,
        products: [{
          sku: 'HV999K241300S',
          platform_item_id: '24066761868',
          product_name: 'Đèn pin mini',
          variation_name: 'Màu đen',
          platform: 'shopee',
          shop_id: '170044686',
          source: 'product_core',
          confidence: 'verified'
        }]
      })
    }
    if (href.includes('/api/product-core/products/HV999K241300S/visual-dna')) {
      return jsonResponse({ ok: true, visual_dna: { id: 7 } })
    }
    if (href.includes('/api/product-core/products/HV999K241300S/knowledge')) {
      return jsonResponse({
        ok: true,
        knowledge: []
      })
    }
    throw new Error(`Unexpected URL ${href}`)
  }
}

const envWithoutVisualDna = {
  CORE_FETCH: async (url) => {
    const href = String(url)
    if (href.includes('/api/product-core/products/HV999K241300S/visual-dna')) {
      return jsonResponse({ ok: true, visual_dna: null })
    }
    return env.CORE_FETCH(url)
  }
}

const envNoOrderMatch = {
  CORE_FETCH: async (url) => {
    const href = String(url)
    if (href.includes('/api/core/orders/by-conversation/')) {
      return jsonResponse({ ok: true, orders: [], note: 'no_order_match' })
    }
    return env.CORE_FETCH(url)
  }
}

const aiContext = await buildAiReplyContext(env, { conversation, messages, input: {} })
assert.equal(aiContext.products.length > 0, true)
assert.equal(aiContext.simple_intent.intent, 'product_info_simple')
assert.equal(aiContext.warnings.some(item => /order core|mã đơn/i.test(item)), false)

const evidence = buildAgentEvidence({
  settings: {
    chat_ai_agent_config: {
      mode: 'auto_send_guarded',
      evidence_required: true,
      sources: {
        product_data: true,
        order_data: true,
        shop_policy: true,
        approved_replies: true
      }
    }
  },
  conversation,
  messages,
  aiContext
})
assert.equal(evidence.agent_handoff_required, false)

const noOrderMatchContext = await buildAiReplyContext(envNoOrderMatch, { conversation, messages, input: {} })
assert.equal(noOrderMatchContext.warnings.includes('no_order_match'), false)
assert.equal(noOrderMatchContext.simple_intent.intent, 'product_info_simple')

const colloquialProductContext = await buildAiReplyContext(envNoOrderMatch, {
  conversation,
  messages: [{
    id: 'msg-3',
    sender_type: 'customer',
    text: 'Vít mập ko shop',
    product_ids: ['24066761868'],
    attachments: []
  }],
  input: {}
})
assert.equal(colloquialProductContext.simple_intent.intent, 'product_info_simple')
assert.equal(colloquialProductContext.simple_intent.reason, 'matched_product_followup')

const productContext = await resolveProductContext(env, {
  conversation,
  messages
})
assert.equal(productContext.match.matched, true)
assert.equal(productContext.match.sku, 'HV999K241300S')
assert.equal(productContext.match.confidence >= productContext.match.threshold, true)
assert.equal(productContext.answer_mode, 'product_core_fact')
assert.equal(productContext.risk_flags.includes('approved_knowledge_missing'), false)
assert.equal(productContext.risk_flags.includes('approved_visual_dna_missing'), false)
assert.match(productContextControlledReply(productContext), /hàng|mẫu/i)

const imageProductContext = await resolveProductContext(envWithoutVisualDna, {
  conversation,
  messages: [{
    id: 'msg-2',
    sender_type: 'customer',
    text: 'Sp này đúng mẫu này không ạ?',
    product_ids: ['24066761868'],
    attachments: [{ type: 'image', url: 'https://example.com/test.png', mime_type: 'image/png', thumbnail_url: '' }]
  }]
})
assert.equal(imageProductContext.risk_flags.includes('approved_visual_dna_missing'), true)
assert.equal(imageProductContext.answer_mode, 'product_core_fact')

writeLine('chat bridge eligibility gates passed')
