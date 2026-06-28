import assert from 'node:assert/strict'
import { listKnowledgeEntries } from '../apps/chat-worker-api/src/core/ai-knowledge-core.js'
import {
  listLearningCandidates,
  queueLearningCandidateFromSuggestion,
  reviewLearningCandidate
} from '../apps/chat-worker-api/src/core/ai-learning-candidate-core.js'

const env = {
  PRODUCT_CORE_API_TOKEN: 'test-product-core-token',
  CORE_FETCH: async (url, options = {}) => {
    assert.equal(url, 'https://huyvan-worker-api.nghiemchihuy.workers.dev/api/product-core/knowledge')
    assert.equal(options.method, 'POST')
    assert.equal(options.headers['X-Product-Core-Token'], 'test-product-core-token')
    const payload = JSON.parse(options.body)
    assert.equal(payload.knowledge_type, 'bundle_contents')
    assert.equal(payload.sku, 'K84')
    assert.equal(payload.model_key, 'model_1')
    assert.deepEqual(payload.content_json.excluded_items, ['bóng đèn'])
    assert.deepEqual(payload.content_json.included_items, ['1 đui đèn', '1 remote', '1 pin CR2032'])
    return new Response(JSON.stringify({
      ok: true,
      knowledge: {
        id: 77,
        sku: payload.sku,
        model_key: payload.model_key,
        knowledge_type: payload.knowledge_type,
        approval_status: 'draft'
      }
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    })
  },
  __CHAT_CORE_MEMORY: {
    conversations: [
      {
        id: 'conv_1',
        channel: 'shopee',
        shop_id: '170044686',
        customer_id: 'customer_1',
        customer_name: 'Khach A'
      }
    ],
    messages: [
      {
        id: 'msg_customer_1',
        conversation_id: 'conv_1',
        sender_type: 'customer',
        sender_name: 'Khach A',
        customer_id: 'customer_1',
        text: 'Bộ này có kèm bóng đèn không?',
        status: 'synced',
        created_at: '2026-06-26T10:00:00.000Z',
        updated_at: '2026-06-26T10:00:00.000Z'
      },
      {
        id: 'msg_shop_1',
        conversation_id: 'conv_1',
        sender_type: 'shop',
        sender_name: 'Shop',
        text: 'Dạ mẫu này không kèm bóng đèn ạ. Bộ sản phẩm gồm 1 đui đèn, 1 remote và 1 pin CR2032.',
        status: 'synced',
        created_at: '2026-06-26T10:01:00.000Z',
        updated_at: '2026-06-26T10:01:00.000Z'
      },
      {
        id: 'msg_customer_2',
        conversation_id: 'conv_1',
        sender_type: 'customer',
        sender_name: 'Khach A',
        customer_id: 'customer_1',
        text: 'Shop giao gap dum nhe',
        status: 'synced',
        created_at: '2026-06-26T10:02:00.000Z',
        updated_at: '2026-06-26T10:02:00.000Z'
      },
      {
        id: 'msg_shop_2',
        conversation_id: 'conv_1',
        sender_type: 'shop',
        sender_name: 'Shop',
        text: 'Dạ shop giao sớm giúp mình ngay khi đơn vào lượt xử lý nhé.',
        status: 'synced',
        created_at: '2026-06-26T10:03:00.000Z',
        updated_at: '2026-06-26T10:03:00.000Z'
      }
    ],
    ai_suggestions: [
      {
        id: 'ai_suggestion_1',
        conversation_id: 'conv_1',
        message_id: 'msg_customer_1',
        prompt_context: {
          answer_mode: 'product_core_fact',
          matched_product: {
            product_key: 'K84::model_1',
            sku: 'K84',
            model_key: 'model_1'
          },
          agent_source_labels: ['Du lieu san pham da kiem']
        }
      },
      {
        id: 'ai_suggestion_2',
        conversation_id: 'conv_1',
        message_id: 'msg_customer_2',
        prompt_context: {
          answer_mode: 'knowledge',
          matched_product: {},
          agent_source_labels: ['Mau tra loi da duyet']
        }
      }
    ]
  }
}

const queuedProductFact = await queueLearningCandidateFromSuggestion(env, {
  suggestion_id: 'ai_suggestion_1',
  approved_answer: 'Dạ mẫu này không kèm bóng đèn ạ. Bộ sản phẩm gồm 1 đui đèn, 1 remote và 1 pin CR2032.',
  approved_message_id: 'msg_shop_1',
  approved_by: 'operator'
})

assert.equal(queuedProductFact.ok, true)
assert.equal(queuedProductFact.deduplicated, false)
assert.equal(queuedProductFact.candidate.candidate_type, 'product_fact')
assert.equal(queuedProductFact.candidate.status, 'pending_review')
assert.equal(queuedProductFact.candidate.sku, 'K84')

const queuedProductFactAgain = await queueLearningCandidateFromSuggestion(env, {
  suggestion_id: 'ai_suggestion_1',
  approved_answer: 'Dạ mẫu này không kèm bóng đèn ạ. Bộ sản phẩm gồm 1 đui đèn, 1 remote và 1 pin CR2032.',
  approved_message_id: 'msg_shop_1',
  approved_by: 'operator'
})

assert.equal(queuedProductFactAgain.ok, true)
assert.equal(queuedProductFactAgain.deduplicated, true)
assert.equal(queuedProductFactAgain.candidate.id, queuedProductFact.candidate.id)

const pendingList = await listLearningCandidates(env, { status: 'pending_review' })
assert.equal(pendingList.length, 1)
assert.equal(pendingList[0].conversation_id, 'conv_1')
assert.equal(pendingList[0].question, 'Bộ này có kèm bóng đèn không?')

const appliedProductFact = await reviewLearningCandidate(env, {
  id: queuedProductFact.candidate.id,
  action: 'apply_product_core',
  reviewed_by: 'operator'
})

assert.equal(appliedProductFact.ok, true)
assert.equal(appliedProductFact.candidate.status, 'applied_product_core')
assert.equal(appliedProductFact.candidate.applied_target, 'product_core_knowledge')
assert.equal(appliedProductFact.candidate.applied_ref, '77')
assert.equal(appliedProductFact.knowledge.id, 77)

const queuedChatLearning = await queueLearningCandidateFromSuggestion(env, {
  suggestion_id: 'ai_suggestion_2',
  approved_answer: 'Dạ shop giao sớm giúp mình ngay khi đơn vào lượt xử lý nhé.',
  approved_message_id: 'msg_shop_2',
  approved_by: 'operator'
})

assert.equal(queuedChatLearning.ok, true)
assert.equal(queuedChatLearning.candidate.candidate_type, 'chat_learning')
assert.equal(queuedChatLearning.candidate.status, 'pending_review')

const reviewed = await reviewLearningCandidate(env, {
  id: queuedChatLearning.candidate.id,
  action: 'apply_chat_learning',
  reviewed_by: 'operator'
})

assert.equal(reviewed.ok, true)
assert.equal(reviewed.candidate.status, 'applied_chat_learning')
assert.equal(reviewed.candidate.applied_target, 'ai_knowledge_base')

const knowledgeEntries = await listKnowledgeEntries(env, { limit: 10 })
assert.equal(knowledgeEntries.length, 1)
assert.equal(knowledgeEntries[0].question, 'Shop giao gap dum nhe')

process.stdout.write('ok\n')
