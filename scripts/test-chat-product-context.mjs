import assert from 'node:assert/strict'
import {
  productContextControlledReply,
  resolveProductContext
} from '../apps/chat-worker-api/src/core/product-context-core.js'
import { saveAiAnswerEvidence } from '../apps/chat-worker-api/src/core/ai-answer-evidence-core.js'
import { suggestChatReply } from '../apps/chat-worker-api/src/core/ai-policy-core.js'
import { handleProductContextRoute } from '../apps/chat-worker-api/src/routes/product-context.js'

const unmatchedWrites = []
const approvedKnowledge = [
  {
    id: 11,
    product_key: 'SKU1234::MODEL-A',
    sku: 'SKU1234',
    model_key: 'MODEL-A',
    knowledge_type: 'usage',
    title: 'Cách sử dụng',
    content_text: 'Bật công tắc sau khi cấp nguồn.',
    approval_status: 'approved',
    approved_verbatim: 0
  },
  {
    id: 12,
    product_key: 'SKU1234::MODEL-A',
    sku: 'SKU1234',
    model_key: 'MODEL-A',
    knowledge_type: 'wiring_diagram',
    title: 'Sơ đồ đấu điện',
    content_text: 'Nối dây A vào cực L. Nối dây B vào cực N.',
    diagrams: [{ url: 'https://example.com/approved-wiring.png', title: 'Sơ đồ MODEL-A' }],
    approval_status: 'approved',
    approved_verbatim: 1
  }
]

function product() {
  return {
    product_key: 'SKU1234::MODEL-A',
    sku: 'SKU1234',
    model_key: 'MODEL-A',
    name: 'Bộ điều khiển mẫu A',
    variation_name: 'MODEL-A',
    source: 'product_core',
    confidence: 'verified',
    platform: 'shopee',
    shop_id: 'shop-1'
  }
}

async function coreFetch(url, options = {}) {
  const parsed = new URL(url)
  if (parsed.pathname === '/api/core/products/by-sku/SKU1234') {
    return Response.json({ ok: true, product: product() })
  }
  if (parsed.pathname === '/api/core/products/search') {
    const query = parsed.searchParams.get('q') || ''
    return Response.json({ ok: true, products: query.includes('SKU1234') ? [product()] : [] })
  }
  if (parsed.pathname === '/api/product-core/products/SKU1234/visual-dna') {
    return Response.json({
      ok: true,
      visual_dna: {
        id: 7,
        sku: 'SKU1234',
        model_key: 'MODEL-A',
        dna_version: 'dna-v2',
        approval_status: 'approved'
      }
    })
  }
  if (parsed.pathname === '/api/product-core/products/SKU1234/knowledge') {
    return Response.json({ ok: true, knowledge: approvedKnowledge })
  }
  if (parsed.pathname === '/api/product-core/unmatched-candidates' && options.method === 'POST') {
    const body = JSON.parse(options.body)
    unmatchedWrites.push(body)
    return Response.json({
      ok: true,
      candidate: { id: 91, candidate_id: body.candidate_id, match_status: 'new' }
    })
  }
  return Response.json({ ok: false, error: 'not_found' }, { status: 404 })
}

const env = {
  CORE_FETCH: coreFetch,
  CHAT_PRODUCT_CORE_API_TOKEN: 'test-service-token'
}

const unauthenticated = await handleProductContextRoute(new Request('https://chat.test/api/chat/product-context/resolve', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ text: 'SKU1234' })
}), env)
assert.equal(unauthenticated.status, 401)

const technical = await resolveProductContext(env, {
  text: 'Cho mình sơ đồ đấu điện SKU1234',
  channel: 'shopee',
  shop_id: 'shop-1'
})
assert.equal(technical.match.matched, true)
assert.equal(technical.match.sku, 'SKU1234')
assert.equal(technical.answer_mode, 'approved_verbatim')
assert.equal(technical.approved_verbatim.length, 1)
assert.equal(technical.approved_diagrams[0].diagram.url, 'https://example.com/approved-wiring.png')
assert.equal(
  productContextControlledReply(technical),
  'Nối dây A vào cực L. Nối dây B vào cực N.'
)

const wiringWithVietnameseAccents = await resolveProductContext(env, {
  text: 'SKU1234 \u0111\u1ea5u d\u00e2y th\u1ebf n\u00e0o?',
  channel: 'shopee',
  shop_id: 'shop-1'
})
assert.equal(wiringWithVietnameseAccents.answer_mode, 'approved_verbatim')
assert.equal(wiringWithVietnameseAccents.risk_flags.includes('technical_or_wiring_question'), true)

const normal = await resolveProductContext(env, {
  text: 'SKU1234 dùng như thế nào?',
  channel: 'shopee',
  shop_id: 'shop-1'
})
assert.equal(normal.answer_mode, 'normal_draft')
assert.equal(normal.approved_knowledge.length, 2)

const directSku = await resolveProductContext(env, {
  sku: 'SKU1234',
  images: ['https://example.com/customer-product.jpg'],
  channel: 'shopee',
  shop_id: 'shop-1'
})
assert.equal(directSku.match.matched, true)
assert.equal(directSku.input_snapshot.images[0].url, 'https://example.com/customer-product.jpg')

const unmatched = await resolveProductContext(env, {
  text: 'Mình cần hỏi món chưa rõ mã',
  channel: 'shopee',
  shop_id: 'shop-1',
  conversation_id: 'conv-unknown'
})
assert.equal(unmatched.match.matched, false)
assert.equal(unmatched.answer_mode, 'ask_clarification')
assert.equal(unmatchedWrites.length, 1)
assert.equal(unmatched.unmatched_candidate.match_status, 'new')

const evidenceEnv = {}
const evidence = await saveAiAnswerEvidence(evidenceEnv, {
  suggestion_id: 'ai-test-1',
  answer_text: productContextControlledReply(technical),
  product_context: technical,
  policy: { mode: 'suggest_only', allowed_to_send: false }
})
assert.equal(evidence.ok, true)
assert.equal(evidence.evidence.product_knowledge_ids.includes('12'), true)
assert.equal(evidence.evidence.answer_text_hash.length, 64)
assert.equal(evidenceEnv.__CHAT_CORE_MEMORY.ai_answer_evidence.length, 1)

const suggestionEnv = {
  CORE_FETCH: coreFetch,
  CHAT_PRODUCT_CORE_API_TOKEN: 'test-service-token'
}
const suggestion = await suggestChatReply(suggestionEnv, {
  text: 'Cho mình sơ đồ đấu điện SKU1234',
  sku: 'SKU1234',
  channel: 'shopee',
  shop_id: 'shop-1'
})
assert.equal(suggestion.ok, true)
assert.equal(suggestion.answer_mode, 'approved_verbatim')
assert.equal(suggestion.suggestion.suggested_text, 'Nối dây A vào cực L. Nối dây B vào cực N.')
assert.equal(suggestion.policy.mode, 'suggest_only')
assert.equal(suggestion.policy.allowed_to_send, false)
assert.equal(suggestion.auto_send, false)
assert.equal(suggestion.answer_evidence.ok, true)

console.log('Chat Product Context and suggest-only evidence passed')
