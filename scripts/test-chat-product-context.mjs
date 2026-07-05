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
  },
  {
    id: 13,
    product_key: 'SKU1234::MODEL-A',
    sku: 'SKU1234',
    model_key: 'MODEL-A',
    knowledge_type: 'safety_warning',
    title: 'Canh bao an toan',
    content_text: 'Ngat nguon dien truoc khi kiem tra day bi chap.',
    warnings: [{ level: 'danger', text: 'Ngat nguon dien truoc khi kiem tra day bi chap.' }],
    approval_status: 'approved',
    approved_verbatim: 1,
    is_stale: 0
  },
  {
    id: 14,
    product_key: 'SKU1234::MODEL-A',
    sku: 'SKU1234',
    model_key: 'MODEL-A',
    knowledge_type: 'faq',
    title: 'FAQ cu',
    content_text: 'Thong tin cu da bi thay the.',
    approval_status: 'approved',
    approved_verbatim: 0,
    is_stale: 1
  }
]

const approvedBundleKnowledge = [
  {
    id: 21,
    product_key: '1_DUI_DEN_DK_K84::290174216058',
    sku: '1_DUI_DEN_DK_K84',
    model_key: '290174216058',
    knowledge_type: 'bundle_contents',
    title: 'Combo đi kèm',
    content_text: 'Bộ sản phẩm gồm: bóng đèn. Không kèm: pin.',
    content_json: {
      included_items: ['bóng đèn'],
      excluded_items: ['pin'],
      operator_note: 'Chỉ trả lời theo fact đã duyệt.'
    },
    structured_facts: {
      included_items: ['bóng đèn'],
      excluded_items: ['pin'],
      operator_note: 'Chỉ trả lời theo fact đã duyệt.'
    },
    approval_status: 'approved',
    approved_verbatim: 0
  }
]

const fallbackModelKnowledge = [
  {
    id: 31,
    product_key: 'FALLBACK123::FALLBACK123',
    sku: 'FALLBACK123',
    model_key: 'FALLBACK123',
    knowledge_type: 'safety_warning',
    title: 'Fallback safety',
    content_text: 'Disconnect power before installing FALLBACK123.',
    approval_status: 'approved',
    approved_verbatim: 1,
    is_stale: 0,
    source_visual_dna_id: 93,
    source_dna_version: 'dna-v1'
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

function fallbackModelProduct() {
  return {
    product_key: 'FALLBACK123::Variation Name',
    sku: 'FALLBACK123',
    model_key: 'Variation Name',
    name: 'Fallback product',
    variation_name: 'Variation Name',
    source: 'product_core',
    confidence: 'verified',
    platform: 'shopee',
    shop_id: 'shop-1'
  }
}

function bundledProduct() {
  return {
    product_key: '1_DUI_DEN_DK_K84::290174216058',
    sku: '1_DUI_DEN_DK_K84',
    model_key: '290174216058',
    name: '1 ĐUI ĐÈN DK K84',
    variation_name: '1 ĐUI ĐÈN DK K84',
    source: 'product_core',
    confidence: 'verified',
    platform: 'shopee',
    shop_id: 'shop-1',
    platform_product_id: '2907252325',
    price: '85000'
  }
}

async function coreFetch(url, options = {}) {
  const parsed = new URL(url)
  if (parsed.pathname === '/api/core/products/by-sku/SKU1234') {
    return Response.json({ ok: true, product: product() })
  }
  if (parsed.pathname === '/api/core/products/by-sku/FALLBACK123') {
    return Response.json({ ok: true, product: fallbackModelProduct() })
  }
  if (parsed.pathname === '/api/core/products/search') {
    const query = parsed.searchParams.get('q') || ''
    const products = []
    if (query.includes('SKU1234')) products.push(product())
    if (query.includes('FALLBACK123')) products.push(fallbackModelProduct())
    if (query.includes('2907252325') || query.includes('DUI DEN') || query.includes('ĐUI ĐÈN')) products.push(bundledProduct())
    return Response.json({ ok: true, products })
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
  if (parsed.pathname === '/api/product-core/products/FALLBACK123/visual-dna') {
    const model = parsed.searchParams.get('model') || ''
    if (model === 'Variation Name') return Response.json({ ok: false, error: 'not_found' }, { status: 404 })
    return Response.json({
      ok: true,
      visual_dna: {
        id: 93,
        sku: 'FALLBACK123',
        model_key: 'FALLBACK123',
        dna_version: 'dna-v1',
        approval_status: 'approved'
      }
    })
  }
  if (parsed.pathname === '/api/product-core/products/FALLBACK123/knowledge') {
    const model = parsed.searchParams.get('model') || ''
    return Response.json({ ok: true, knowledge: model === 'Variation Name' ? [] : fallbackModelKnowledge })
  }
  if (parsed.pathname === '/api/product-core/products/1_DUI_DEN_DK_K84/visual-dna') {
    return Response.json({ ok: false, error: 'not_found' }, { status: 404 })
  }
  if (parsed.pathname === '/api/product-core/products/1_DUI_DEN_DK_K84/knowledge') {
    return Response.json({ ok: true, knowledge: approvedBundleKnowledge })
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
  CORE_FETCH: coreFetch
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
  text: 'SKU1234 đấu dây thế nào?',
  channel: 'shopee',
  shop_id: 'shop-1'
})
assert.equal(wiringWithVietnameseAccents.answer_mode, 'approved_verbatim')
assert.equal(wiringWithVietnameseAccents.risk_flags.includes('technical_or_wiring_question'), true)

const safetyWarning = await resolveProductContext(env, {
  text: 'SKU1234 co canh bao chap dien khong?',
  channel: 'shopee',
  shop_id: 'shop-1'
})
assert.equal(safetyWarning.answer_mode, 'approved_verbatim')
assert.equal(productContextControlledReply(safetyWarning), 'Ngat nguon dien truoc khi kiem tra day bi chap.')

const modelFallback = await resolveProductContext(env, {
  sku: 'FALLBACK123',
  model_key: 'FALLBACK123',
  text: 'FALLBACK123 co canh bao chap dien khong?',
  channel: 'shopee',
  shop_id: 'shop-1'
})
assert.equal(modelFallback.match.matched, true)
assert.equal(modelFallback.match.model_key, 'Variation Name')
assert.equal(modelFallback.answer_mode, 'approved_verbatim')
assert.equal(modelFallback.approved_verbatim[0].id, 31)
assert.equal(productContextControlledReply(modelFallback), 'Disconnect power before installing FALLBACK123.')

const normal = await resolveProductContext(env, {
  text: 'SKU1234 dùng như thế nào?',
  channel: 'shopee',
  shop_id: 'shop-1'
})
assert.equal(normal.answer_mode, 'normal_draft')
assert.equal(normal.approved_knowledge.length, 3)
assert.equal(normal.approved_knowledge.some(item => item.id === 14), false)

const failingKnowledgeEnv = {
  CORE_FETCH: async (url, options = {}) => {
    const parsed = new URL(url)
    if (parsed.pathname === '/api/product-core/products/SKU1234/knowledge') {
      return Response.json({ ok: false, error: 'core_unreachable' }, { status: 503 })
    }
    return coreFetch(url, options)
  }
}
const coreDown = await resolveProductContext(failingKnowledgeEnv, {
  text: 'SKU1234 dung nhu the nao?',
  channel: 'shopee',
  shop_id: 'shop-1'
})
assert.equal(coreDown.answer_mode, 'handoff')
assert.equal(coreDown.risk_flags.includes('product_core_access_failed'), true)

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

const bundledQuestion = await resolveProductContext(env, {
  channel: 'shopee',
  shop_id: 'shop-1',
  messages: [
    {
      id: 'msg-product-card',
      sender_type: 'customer',
      text: '[Sản phẩm] 2907252325',
      product_ids: ['2907252325']
    },
    {
      id: 'msg-bundle-question',
      sender_type: 'customer',
      text: 'Đui đèn này có bán kèm với bóng đèn không',
      product_ids: ['2907252325']
    }
  ]
})
assert.equal(bundledQuestion.match.matched, true)
assert.equal(bundledQuestion.match.sku, '1_DUI_DEN_DK_K84')
assert.equal(bundledQuestion.answer_mode, 'product_core_fact')
assert.equal(bundledQuestion.risk_flags.includes('approved_knowledge_missing'), false)
assert.equal(bundledQuestion.bundle_fact?.included_items?.[0], 'bóng đèn')
assert.match(
  productContextControlledReply(bundledQuestion),
  /có kèm bóng đèn/i
)
assert.doesNotMatch(
  productContextControlledReply(bundledQuestion),
  /sku|model|ảnh rõ|đang kiểm tra lại combo/i
)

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
  CORE_FETCH: coreFetch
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

const probeEnv = {
  CORE_FETCH: coreFetch,
  __CHAT_CORE_MEMORY: {
    conversations: [{
      id: 'conv-probe',
      channel: 'shopee',
      shop_id: 'shop-1',
      customer_id: 'cust-1',
      shop_chat_mode: 'api',
      send_capability: 'bridge',
      sync_capability: 'polling_api',
      status: 'open'
    }],
    messages: [
      {
        id: 'msg-customer-1',
        conversation_id: 'conv-probe',
        sender_type: 'customer',
        text: 'SKU1234 dung duoc khong?',
        product_ids: ['SKU1234'],
        created_at: '2026-06-23T09:00:00.000Z'
      },
      {
        id: 'msg-shop-1',
        conversation_id: 'conv-probe',
        sender_type: 'shop',
        text: 'Shop da nhan tin, se kiem tra giup minh a.',
        created_at: '2026-06-23T09:01:00.000Z'
      }
    ],
    settings: {
      ai_mode: 'auto_send_guarded',
      allow_auto_send: true,
      restricted_keywords: [],
      chat_ai_agent_config: {
        mode: 'auto_send_guarded',
        evidence_required: true,
        auto_send_delay_seconds: 15
      }
    },
    ai_suggestions: [],
    ai_knowledge_base: [{
      id: 'kb-probe-1',
      question: 'SKU1234 dung duoc khong?',
      answer: 'Da SKU1234 dung duoc a.',
      channel: 'shopee',
      shop_id: 'shop-1',
      status: 'active',
      source_tags: ['SKU: SKU1234'],
      updated_at: '2026-06-23T09:00:00.000Z'
    }],
    ai_answer_evidence: []
  }
}

const probe = await suggestChatReply(probeEnv, {
  conversation_id: 'conv-probe',
  __probe_only: true,
  __probe_pretend_latest_customer: true,
  __ai_generation: {
    provider: 'pool_scheduler',
    text: 'Dạ SKU1234 dùng được ạ.'
  }
})
assert.equal(probe.ok, true)
assert.equal(probe.probe_only, true)
assert.equal(probe.probe.actual_latest_sender_type, 'shop')
assert.equal(probe.probe.blocked_only_by_latest_message, true)
assert.equal(probe.auto_send_readiness.eligible, true)
assert.equal(probe.policy.allowed_to_send, true)
assert.equal(probe.auto_send, true)
assert.equal(probeEnv.__CHAT_CORE_MEMORY.ai_suggestions.length, 0)
assert.equal(probeEnv.__CHAT_CORE_MEMORY.ai_answer_evidence.length, 0)
