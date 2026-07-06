import { cleanText, newChatId, nowIso } from './message-normalize.js'
import { getChatSettings, getConversationById, listMessagesByConversation, saveChatSettings } from './conversation-core.js'
import { resolveChatCapability } from './capability-core.js'
import { normalizeAiSettings } from './ai-settings-defaults.js'
import { saveAiSuggestion } from './ai-knowledge-core.js'
import { buildAiReplyContext } from './ai-context-core.js'
import { applyAgentEvidencePolicy, buildAgentEvidence } from './ai-agent-evidence-core.js'
import { productContextControlledReply, resolveProductContext } from './product-context-core.js'
import { saveAiAnswerEvidence } from './ai-answer-evidence-core.js'
import { buildChatAiProviderPrompt, geminiKeys, statusFromGeminiResult, suggestWithGemini } from './ai-gemini-provider-core.js'
import { createChatAiJob } from './chat-ai-job-core.js'
import { buildCoreContextSummary, buildEligibilityProbeResult } from './ai-probe-core.js'
import {
  applyAiDeliveryModePolicy,
  buildSimpleAutoReplyDecision,
  evaluateAiSuggestionPolicy,
  evaluateOutboundMessagePolicy as evaluateOutboundMessagePolicyCore
} from './ai-send-policy-core.js'
import { findBestKnowledgeMatch } from './ai-knowledge-match-core.js'

export { testGeminiConnection } from './ai-gemini-provider-core.js'
export {
  applyAiDeliveryModePolicy,
  evaluateAiSuggestionPolicy,
  evaluateRestrictedKeywordPolicy
} from './ai-send-policy-core.js'

function uniqueTerms(items = []) {
  return [...new Set(items.map(item => cleanText(item)).filter(Boolean))]
}

const NON_BLOCKING_TRUSTED_REPLY_RISKS = new Set([
  'product_match_below_threshold',
  'unmatched_candidate_write_failed',
  'no_product_match'
])

function hasBlockingTrustedReplyRisk(flags = []) {
  return (flags || [])
    .map(flag => cleanText(flag).toLowerCase())
    .filter(Boolean)
    .some(flag => !NON_BLOCKING_TRUSTED_REPLY_RISKS.has(flag))
}

function normalizeSearchText(value = '') {
  return cleanText(value).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
}

function isSafeGenericCustomerText(text = '') {
  const value = cleanText(text)
  if (!value || value.length > 40) return false
  const normalized = normalizeSearchText(value).replace(/[.!?]+$/g, '').trim()
  if (!normalized || /\d{4,}|https?:|www\.|@|zalo|facebook|sdt|so dien thoai/i.test(normalized)) return false
  return /^(a lo|alo|hello|hi|shop|shop oi|em oi|tu van|co ai khong|da|ok|vang|chao shop|chao)$/.test(normalized)
}

function safeGenericCustomerReply() {
  return 'Dạ shop nghe ạ. Anh/chị cần shop hỗ trợ sản phẩm hay đơn hàng nào nhắn giúp em nhé.'
}

function canUseSafeGenericAutoReply(latestCustomer = {}, aiContext = {}) {
  return isSafeGenericCustomerText(latestCustomer?.text) &&
    !hasBlockingTrustedReplyRisk(aiContext.risk_flags || []) &&
    !(aiContext.warnings || []).length
}

export async function evaluateOutboundMessagePolicy(env, text = '', settingsOverride = null) {
  const current = await getChatSettings(env)
  return evaluateOutboundMessagePolicyCore(current, text, settingsOverride ? normalizeAiSettings(current, settingsOverride) : null)
}

export function aiStatusMessage(status = '') {
  const value = cleanText(status || 'unconfigured')
  if (value === 'active') return 'AI đang hoạt động tốt'
  if (value === 'error') return 'Tất cả key Gemini đang lỗi. Kiểm tra lại key trong Cài đặt.'
  if (value === 'fallback') return 'AI đang dùng câu trả lời mặc định.'
  return 'Chưa nhập API key Gemini. Vào Cài đặt để thêm key.'
}

async function saveAiStatus(env, aiStatus) {
  const status = cleanText(aiStatus || 'unconfigured')
  await saveChatSettings(env, { ai_status: status }).catch(() => null)
  return status
}

function cleanSuggestedReply(text = '') {
  const lines = cleanText(text).split(/\n+/).map(line => cleanText(line)).filter(Boolean)
  const filtered = lines.filter(line => !/^(nguon|nguồn|can cu|căn cứ|du lieu|dữ liệu|rui ro|rủi ro|evidence|source|risk)\s*[:：-]/i.test(line))
  return filtered.join('\n').trim()
}

export function isCompleteSuggestedReply(text = '') {
  const value = cleanText(text)
  if (value.length < 12 || value.split(/\s+/).filter(Boolean).length < 4) return false
  if (/[/,:;-]\s*$/.test(value)) return false
  const firstLetter = value.match(/\p{L}/u)?.[0] || ''
  if (firstLetter && firstLetter === firstLetter.toLocaleLowerCase('vi-VN')) return false
  const normalized = value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[.!?ã€‚ï¼ï¼Ÿ\s]+$/g, '')
    .trim()
  if (/(?:^|[.!?]\s+)(anh\/chi|anh chi|anh|chi|em|minh|ban|khach)$/.test(normalized)) return false
  return !/(^|\s)(co the|de|va|voi|cho|can|se|neu|ho tro|thong tin)$/.test(normalized)
}

function fallbackSuggestedReply(latestCustomer = {}, settings = {}, channel = '') {
  const configured = cleanText(channel).toLowerCase() === 'zalo'
    ? cleanText(settings?.zalo_reply_config?.first_inbound_template)
    : ''
  if (isCompleteSuggestedReply(configured)) return configured
  if (isSafeGenericCustomerText(latestCustomer?.text)) return safeGenericCustomerReply()
  return cleanText(latestCustomer?.text)
    ? `Dạ shop đã nhận thông tin: "${cleanText(latestCustomer.text)}". Shop sẽ kiểm tra dữ liệu đơn/sản phẩm liên quan rồi phản hồi mình ạ.`
    : 'Dạ shop hỗ trợ mình. Mình gửi giúp shop mã đơn hoặc sản phẩm cần kiểm tra để shop phản hồi chính xác hơn ạ.'
}

function chatAiDeliveryMode(env = {}, input = {}) {
  return cleanText(input.chat_ai_delivery || input.ai_generation_mode || env.CHAT_AI_DELIVERY || 'direct_gemini').toLowerCase()
}

function shouldUseChatAiPool(env = {}, input = {}, controlledMode = false) {
  if (controlledMode || input.__skip_pool_scheduler || input.__ai_generation) return false
  return ['pool_scheduler', 'pool', 'job_queue', 'queued'].includes(chatAiDeliveryMode(env, input))
}

function safeSettingsSnapshot(settings = {}) {
  const {
    gemini_api_keys: _keys,
    gemini_api_keys_input: _input,
    ...safe
  } = settings || {}
  return safe
}

function publicMessageSnapshot(messages = []) {
  return messages.slice(-12).map(item => ({
    id: cleanText(item.id),
    sender_type: cleanText(item.sender_type),
    text: cleanText(item.text).slice(0, 4000),
    created_at: cleanText(item.created_at)
  }))
}

function providerResultText(value = {}) {
  return cleanText(
    value.text ||
    value.content ||
    value.answer ||
    value.message ||
    value?.choices?.[0]?.message?.content
  ).slice(0, 12000)
}

function inputSourceOrigin(input = {}, conversationId = '') {
  return cleanText(input.source_origin || input.origin || (conversationId ? 'live_chat' : 'internal_playground'))
}

function answerSourceSummary({ answerSource = '', knowledgeMatch = {}, productContext = {} } = {}) {
  if (answerSource === 'approved_verbatim') return 'Lấy nguyên văn từ tri thức kỹ thuật đã duyệt'
  if (answerSource === 'product_core_fact') return 'Lấy từ tri thức sản phẩm đã duyệt'
  if (answerSource === 'handoff_script') return 'Dùng câu trả lời an toàn vì thiếu tri thức kỹ thuật'
  if (answerSource === 'trained_answer_exact') return 'Khớp đúng với câu đã dạy'
  if (answerSource === 'trained_answer_close') return 'Khớp gần với câu đã dạy'
  if (answerSource === 'quality_fallback') return 'AI trả chưa trọn ý nên đang dùng nháp dự phòng'
  if (answerSource === 'ai_draft') return 'AI đang soạn nháp từ kho kiến thức hiện có'
  if (knowledgeMatch.matched === true) return `Dùng câu đã dạy (${knowledgeMatch.level || 'close'})`
  if (cleanText(productContext.answer_mode) === 'ask_clarification') return 'Chưa đủ tri thức nên đang hỏi lại để tránh bịa'
  return 'AI đang soạn nháp'
}

export function shouldPreferDirectKnowledgeReply(knowledgeMatch = {}, productContext = {}) {
  const directKnowledgeReply = knowledgeMatch.matched === true ? cleanText(knowledgeMatch.answer) : ''
  return Boolean(directKnowledgeReply) &&
    !['approved_verbatim', 'product_core_fact'].includes(cleanText(productContext.answer_mode))
}

function chatAiUiJob(job = {}) {
  return {
    id: cleanText(job.id),
    status: cleanText(job.status || 'queued'),
    conversation_id: cleanText(job.conversation_id),
    message_id: cleanText(job.message_id),
    channel: cleanText(job.channel),
    shop_id: cleanText(job.shop_id),
    attempt_count: Number(job.attempt_count || 0),
    max_attempts: Number(job.max_attempts || 3),
    error_code: cleanText(job.error_code),
    error_message: cleanText(job.error_message),
    suggestion_id: cleanText(job.suggestion_id),
    suggestion: job.suggestion || null,
    created_at: cleanText(job.created_at),
    updated_at: cleanText(job.updated_at),
    completed_at: cleanText(job.completed_at),
    result: {
      provider: cleanText(job.result?.provider)
    }
  }
}

function suggestionAutoSendState(suggestion = {}) {
  const promptContext = suggestion?.prompt_context || {}
  const readiness = promptContext.auto_send_readiness || {}
  return {
    auto_send: promptContext.auto_send === true,
    auto_send_readiness: {
      eligible: readiness.eligible === true,
      suggestion_id: cleanText(readiness.suggestion_id || suggestion?.id),
      delay_seconds: Math.min(Math.max(Number(readiness.delay_seconds || promptContext.agent_auto_send_delay_seconds || 15) || 15, 10), 60),
      requires_visible_countdown: readiness.requires_visible_countdown !== false,
      cancel_on_customer_message: readiness.cancel_on_customer_message !== false,
      reason: cleanText(readiness.reason)
    }
  }
}

async function enqueueChatAiSuggestionJob(env, context = {}) {
  const {
    input = {},
    settings = {},
    conversation = {},
    conversationId = '',
    messages = [],
    latestCustomer = {},
    aiContext = {},
    productContext = {},
    agentEvidence = {},
    capability = {}
  } = context
  const messageId = cleanText(latestCustomer?.id || input.message_id)
  if (!conversationId || !messageId) {
    return { ok: false, status: 400, error: 'customer_message_required', message: 'Chua co tin khach hop le de tao goi y AI.' }
  }
  const prompt = await buildChatAiProviderPrompt(env, messages, settings, conversation || input, aiContext)
  const channel = conversation?.channel || input.channel
  const jobResult = await createChatAiJob(env, {
    conversation_id: conversationId,
    message_id: messageId,
    channel,
    shop_id: conversation?.shop_id || input.shop_id || input.shop,
    customer_message_created_at: latestCustomer?.created_at || '',
    idempotency_key: `chat-ai:${conversationId}:${messageId}`,
    provider_order: ['chatgpt', 'claude'],
    payload: {
      conversation_id: conversationId,
      message_id: messageId,
      channel,
      shop_id: conversation?.shop_id || input.shop_id || input.shop,
      latest_customer: {
        id: messageId,
        text: cleanText(latestCustomer?.text || input.text || input.message || input.question).slice(0, 6000),
        created_at: cleanText(latestCustomer?.created_at)
      },
      conversation: {
        id: conversationId,
        channel,
        shop_id: conversation?.shop_id || input.shop_id || input.shop,
        customer_id: conversation?.customer_id || input.customer_id,
        customer_name: conversation?.customer_name || input.customer_name
      },
      messages: publicMessageSnapshot(messages),
      settings: safeSettingsSnapshot(settings),
      ai_context: {
        source: aiContext.source,
        orders: aiContext.orders || [],
        products: aiContext.products || [],
        order_codes: aiContext.order_codes || [],
        product_queries: aiContext.product_queries || [],
        warnings: aiContext.warnings || [],
        risk_flags: aiContext.risk_flags || [],
        simple_intent: aiContext.simple_intent || {}
      },
      product_context: productContext,
      agent_evidence: agentEvidence,
      capability,
      prompt_messages: [{ role: 'user', content: prompt }],
      provider_order: ['chatgpt', 'claude'],
      output_contract: {
        result_field: 'text',
        operator_must_review: true,
        auto_send: false
      }
    }
  }, { type: 'service', id: 'chat_ai_pool_scheduler' })
  if (jobResult.ok === false) return jobResult
  const job = jobResult.job
  const publicJob = chatAiUiJob(job)
  if (job.status === 'done' && job.suggestion?.id) {
    const autoSendState = suggestionAutoSendState(job.suggestion)
    return {
      ok: true,
      status: 'done',
      pending: false,
      job_id: job.id,
      job: publicJob,
      suggestion: job.suggestion,
      ai_status: 'ready',
      ai_status_message: 'Gợi ý AI đã sẵn sàng để nhân viên duyệt.',
      provider: cleanText(job.result?.provider || 'pool_scheduler'),
      ...autoSendState
    }
  }
  const aiStatus = await saveAiStatus(env, 'pending')
  return {
    ok: true,
    status: 'pending',
    pending: true,
    job_id: job.id,
    job: publicJob,
    suggestion: {
      id: `pending-${job.id}`,
      conversation_id: conversationId,
      message_id: messageId,
      suggested_text: '',
      policy_status: 'pending',
      final_state: 'pending',
      prompt_context: {
        pending: true,
        source: 'pool_scheduler',
        job_id: job.id,
        delivery_mode: 'pool_scheduler',
        message_count: messages.length,
        answer_mode: productContext.answer_mode,
        ...agentEvidence
      }
    },
    ai_status: aiStatus,
    ai_status_message: 'AI dang tao goi y qua Pool Scheduler.',
    provider: 'pool_scheduler',
    auto_send: false,
    auto_send_readiness: {
      eligible: false,
      suggestion_id: '',
      cancel_on_customer_message: true,
      reason: 'AI dang tao goi y qua Pool Scheduler; nhan vien phai duyet truoc khi gui.'
    }
  }
}

export async function materializeQueuedChatAiSuggestion(env, job = {}, runnerResult = {}, completeInput = {}) {
  const payload = job.payload || {}
  const conversationId = cleanText(job.conversation_id || payload.conversation_id)
  const expectedMessageId = cleanText(job.message_id || payload.message_id || payload.latest_customer?.id)
  if (!conversationId || !expectedMessageId) return { ok: false, status: 400, error: 'job_payload_invalid' }
  const messages = await listMessagesByConversation(env, conversationId, { limit: 20 })
  const latestCustomer = [...messages].reverse().find(item => item.sender_type === 'customer')
  if (latestCustomer?.id && latestCustomer.id !== expectedMessageId) {
    return {
      ok: false,
      status: 409,
      error: 'conversation_changed',
      message: 'Khach da gui tin moi hon; goi y AI cu da bi huy de tranh tra loi sai ngu canh.'
    }
  }
  const text = providerResultText(runnerResult)
  if (!text) return { ok: false, status: 422, error: 'result_invalid', message: 'AI khong tra ve noi dung goi y.' }
  return suggestChatReply(env, {
    conversation_id: conversationId,
    message_id: expectedMessageId,
    __skip_pool_scheduler: true,
    __ai_generation: {
      text,
      provider: cleanText(completeInput.provider || runnerResult.provider || 'pool_scheduler'),
      account_id: cleanText(completeInput.account_id || runnerResult.account_id)
    }
  })
}

export async function getAiStatus(env) {
  const settings = normalizeAiSettings(await getChatSettings(env), {})
  const keyCount = geminiKeys(env, settings).length
  const status = cleanText(settings.ai_status || (keyCount ? 'fallback' : 'unconfigured'))
  return {
    ok: true,
    ai_status: status,
    ai_status_message: aiStatusMessage(status),
    ai_provider: cleanText(settings.ai_provider || 'gemini'),
    ai_model: cleanText(settings.ai_model || 'gemini-2.5-flash'),
    gemini_key_count: keyCount,
    last_suggestion_at: cleanText(settings.last_suggestion_at)
  }
}

export async function suggestChatReply(env, input = {}) {
  const conversationId = cleanText(input.conversation_id)
  const probeOnly = input.__probe_only === true
  const probePretendLatestCustomer = probeOnly && input.__probe_pretend_latest_customer !== false
  const settings = normalizeAiSettings(await getChatSettings(env), {})
  const conversation = conversationId ? await getConversationById(env, conversationId) : null
  const capability = resolveChatCapability(env, conversation || input)
  const allMessages = conversationId ? await listMessagesByConversation(env, conversationId, { limit: 20 }) : []
  const allLatestCustomer = [...allMessages].reverse().find(item => item.sender_type === 'customer')
  const probeMessageId = probeOnly ? cleanText(input.probe_message_id || input.message_id || allLatestCustomer?.id) : ''
  const probeIndex = probeMessageId ? allMessages.findIndex(item => item.id === probeMessageId) : -1
  const messages = probeOnly && probePretendLatestCustomer && probeIndex >= 0 ? allMessages.slice(0, probeIndex + 1) : allMessages
  const latestCustomer = [...messages].reverse().find(item => item.sender_type === 'customer')
  const latestMessage = messages.length ? messages[messages.length - 1] : null
  const baseAiContext = await buildAiReplyContext(env, {
    conversation: conversation || input,
    messages,
    input
  }).catch(error => ({
    source: 'chat_core_plus_worker_core',
    orders: [],
    products: [],
    order_codes: [],
    product_queries: [],
    warnings: [cleanText(error?.message || error || 'Không dựng được ngữ cảnh Core cho AI.')],
    risk_flags: ['context_builder_error']
  }))
  const productContext = await resolveProductContext(env, {
    ...input,
    conversation: conversation || input,
    messages
  }).catch(error => ({
    ok: false,
    match: { matched: false, confidence: 0, threshold: 0.72 },
    visual_dna: null,
    approved_knowledge: [],
    approved_verbatim: [],
    approved_diagrams: [],
    risk_flags: ['product_context_builder_error'],
    warnings: [cleanText(error?.message || error || 'Không dựng được Product Context.')],
    answer_mode: 'handoff',
    unmatched_candidate: null,
    candidates: [],
    input_snapshot: {
      text: cleanText(latestCustomer?.text || input.text || input.message || input.question),
      images: [],
      channel: cleanText(conversation?.channel || input.channel),
      shop_id: cleanText(conversation?.shop_id || input.shop_id || input.shop),
      conversation_id: conversationId,
      message_id: cleanText(latestCustomer?.id || input.message_id)
    }
  }))
  const aiContext = {
    ...baseAiContext,
    product_context: productContext,
    warnings: uniqueTerms([
      ...(baseAiContext.warnings || []),
      ...(productContext.warnings || [])
    ]),
    risk_flags: uniqueTerms([
      ...(baseAiContext.risk_flags || []),
      ...(productContext.risk_flags || [])
    ])
  }
  const knowledgeMatch = await findBestKnowledgeMatch(env, {
    text: latestCustomer?.text || input.text || input.message || input.question,
    channel: conversation?.channel || input.channel,
    shop_id: conversation?.shop_id || input.shop_id || input.shop,
    product_sku: productContext.match?.sku || input.product_sku || input.sku,
    product_name: productContext.match?.name || input.product_name || productContext.match?.variation_name
  }).catch(() => ({
    matched: false,
    level: 'none',
    score: 0,
    answer: '',
    entry: null,
    candidates: []
  }))
  const agentEvidence = buildAgentEvidence({
    settings,
    aiContext,
    conversation: conversation || input,
    messages,
    channel: conversation?.channel || input.channel
  })
  const directKnowledgeReply = knowledgeMatch.matched === true ? cleanText(knowledgeMatch.answer) : ''
  const shouldUseDirectKnowledgeReply = shouldPreferDirectKnowledgeReply(knowledgeMatch, productContext)
  const safeGenericAutoReply = canUseSafeGenericAutoReply(latestCustomer, aiContext)
  const productControlledMode = productContext.answer_mode !== 'normal_draft' && !shouldUseDirectKnowledgeReply
  const controlledMode = safeGenericAutoReply || productControlledMode
  const controlledReply = safeGenericAutoReply
    ? safeGenericCustomerReply()
    : productControlledMode
      ? productContextControlledReply(productContext)
      : ''
  if (shouldUseChatAiPool(env, input, controlledMode || shouldUseDirectKnowledgeReply)) {
    return enqueueChatAiSuggestionJob(env, {
      input,
      settings,
      conversation: conversation || input,
      conversationId,
      messages,
      latestCustomer,
      aiContext,
      productContext,
      knowledgeMatch,
      agentEvidence,
      capability
    })
  }
  const providedGeneration = input.__ai_generation && typeof input.__ai_generation === 'object'
    ? input.__ai_generation
    : null
  const gemini = controlledMode || shouldUseDirectKnowledgeReply
    ? { text: '', provider: shouldUseDirectKnowledgeReply ? 'knowledge_match' : 'product_core', key_count: 0 }
    : providedGeneration
      ? {
        text: providerResultText(providedGeneration),
        provider: cleanText(providedGeneration.provider || 'pool_scheduler'),
        key_count: 0,
        account_id: cleanText(providedGeneration.account_id)
      }
      : await suggestWithGemini(env, messages, settings, conversation || input, aiContext).catch(error => ({
      text: '',
      provider: 'fallback',
      error_code: error?.code || 'gemini_exception',
      error_message: error?.message || String(error)
    }))
  const aiStatus = probeOnly ? statusFromGeminiResult(gemini) : await saveAiStatus(env, statusFromGeminiResult(gemini))
  const channel = conversation?.channel || input.channel
  const cleanedGeminiReply = controlledMode || shouldUseDirectKnowledgeReply ? '' : cleanSuggestedReply(gemini.text)
  const replyQualityFallback = !controlledMode && !shouldUseDirectKnowledgeReply && Boolean(cleanedGeminiReply) && !isCompleteSuggestedReply(cleanedGeminiReply)
  const base = controlledMode
    ? controlledReply
    : shouldUseDirectKnowledgeReply
      ? directKnowledgeReply
      : isCompleteSuggestedReply(cleanedGeminiReply)
        ? cleanedGeminiReply
        : fallbackSuggestedReply(latestCustomer, settings, channel)
  const requestedDeliveryMode = cleanText(input.ai_mode || settings.ai_mode || settings.chat_ai_agent_config?.mode || env.CHAT_AI_MODE || 'suggest_only').toLowerCase()
  const basePolicy = applyAiDeliveryModePolicy(evaluateAiSuggestionPolicy(base, {
    ...settings,
    channel
  }), env, { ...input, ai_mode: requestedDeliveryMode }, aiContext)
  const actualLatestMessage = allMessages.length ? allMessages[allMessages.length - 1] : null
  const latestMessageIsCustomer = probeOnly && probePretendLatestCustomer && latestCustomer ? true : latestMessage?.sender_type === 'customer'
  const autoReplyDecision = buildSimpleAutoReplyDecision({
    settings,
    capability,
    policy: basePolicy,
    latestMessageIsCustomer,
    productContext,
    knowledgeMatch,
    safeGenericAutoReply
  })
  const canSendByCapability = autoReplyDecision.canSendByCapability === true
  const answerSource = safeGenericAutoReply
    ? 'safe_generic_reply'
    : controlledMode
      ? productContext.answer_mode === 'approved_verbatim'
        ? 'approved_verbatim'
        : productContext.answer_mode === 'product_core_fact'
          ? 'product_core_fact'
          : 'handoff_script'
    : shouldUseDirectKnowledgeReply
      ? knowledgeMatch.level === 'exact' ? 'trained_answer_exact' : 'trained_answer_close'
      : replyQualityFallback
        ? 'quality_fallback'
        : 'ai_draft'
  const autoReplyReason = cleanText(autoReplyDecision.gate) === 'safe_generic_reply'
    ? 'Tin nhắn là lời chào hoặc xác nhận ngắn, có thể tự trả lời bằng mẫu an toàn.'
    : autoReplyDecision.reason
  const decisionPolicy = {
    ...basePolicy,
    mode: basePolicy.mode || requestedDeliveryMode,
    delivery_mode: basePolicy.delivery_mode || basePolicy.mode || requestedDeliveryMode,
    allowed_to_send: autoReplyDecision.allowed === true,
    policy_status: autoReplyDecision.policy_status || basePolicy.policy_status,
    context_review_required: autoReplyDecision.allowed !== true,
    context_risk_flags: aiContext.risk_flags || [],
    agent_handoff_required: agentEvidence.agent_handoff_required === true,
    agent_handoff_reason: cleanText(agentEvidence.agent_handoff_reason),
    answer_mode: productContext.answer_mode,
    auto_reply_gate: autoReplyDecision.gate,
    auto_reply_reason: autoReplyReason,
    knowledge_gate_passed: autoReplyDecision.hasKnowledge === true,
    trained_answer_gate_passed: autoReplyDecision.hasTrainedAnswer === true
  }
  const trustedReplyEvidence = autoReplyDecision.allowed === true &&
    ['matched_trained_answer', 'controlled_product_answer', 'approved_product_knowledge', 'safe_generic_reply'].includes(cleanText(autoReplyDecision.gate)) &&
    !hasBlockingTrustedReplyRisk(aiContext.risk_flags || []) &&
    !(aiContext.warnings || []).length
  const policy = trustedReplyEvidence
    ? {
      ...decisionPolicy,
      agent_handoff_required: false,
      agent_handoff_reason: '',
      agent_evidence_overridden_by_trusted_reply: true
    }
    : applyAgentEvidencePolicy(decisionPolicy, agentEvidence)
  const suggestionId = newChatId('ai')
  const autoSend = policy.allowed_to_send === true && policy.policy_status === 'approved'
  const autoSendReason = cleanText(autoReplyDecision.reason) || (autoSend ? 'Đủ điều kiện tự trả lời.' : 'Cần nhân viên duyệt trước khi gửi.')
  const policyAutoSendReason = cleanText(policy.agent_handoff_reason) || cleanText(autoReplyReason) || autoSendReason
  const autoSendReadiness = {
    eligible: autoSend,
    suggestion_id: suggestionId,
    delay_seconds: Math.min(Math.max(Number(agentEvidence.agent_auto_send_delay_seconds || 15) || 15, 10), 60),
    requires_visible_countdown: true,
    cancel_on_customer_message: true,
    reason: policyAutoSendReason
  }
  if (probeOnly) {
    return buildEligibilityProbeResult({
      conversationId,
      probeMessageId,
      latestCustomer,
      actualLatestMessage,
      probePretendLatestCustomer,
      suggestionId,
      base,
      productContext,
      aiStatus,
      aiStatusMessage: aiStatusMessage(aiStatus),
      policy,
      canSendByCapability,
      capability,
      provider: gemini.provider || 'fallback',
      aiContext,
      agentEvidence,
      knowledgeMatch,
      autoSendReadiness,
      autoSend,
      evidencePolicy: policy
    })
  }
  let answerEvidence
  try {
    answerEvidence = await saveAiAnswerEvidence(env, {
      channel,
      shop_id: conversation?.shop_id || input.shop_id || input.shop,
      conversation_id: conversationId,
      message_id: latestCustomer?.id || input.message_id,
      suggestion_id: suggestionId,
      customer_question: latestCustomer?.text || input.text || input.message || input.question,
      answer_text: base,
      product_context: productContext,
      ai_context: {
        source: aiContext.source,
        order_codes: aiContext.order_codes || [],
        product_queries: aiContext.product_queries || []
      },
      policy,
      risk_flags: aiContext.risk_flags || [],
      context_warnings: aiContext.warnings || [],
      generated_by: controlledMode
        ? 'product_core_controlled_reply'
        : shouldUseDirectKnowledgeReply
          ? 'knowledge_match_direct'
        : ['chatgpt', 'claude', 'pool_scheduler'].includes(gemini.provider)
          ? `chat_ai_pool_scheduler:${gemini.provider}`
          : 'chat_ai_suggest_only'
    })
  } catch (error) {
    return {
      ok: false,
      status: 503,
      error: 'ai_answer_evidence_save_failed',
      message: cleanText(error?.message || error),
      answer_mode: productContext.answer_mode,
      policy,
      product_context: productContext,
      auto_send: false
    }
  }
  const suggestion = await saveAiSuggestion(env, {
    id: suggestionId,
    conversation_id: conversationId,
    message_id: cleanText(latestCustomer?.id),
    suggested_text: base,
    prompt_context: {
      mode: policy.mode,
      source: controlledMode
        ? 'product_core_controlled_reply'
        : shouldUseDirectKnowledgeReply
          ? 'knowledge_match_direct'
        : replyQualityFallback
        ? 'chat_core_quality_fallback'
        : gemini.provider === 'gemini' ? 'gemini_generate_content'
          : ['chatgpt', 'claude', 'pool_scheduler'].includes(gemini.provider) ? 'pool_scheduler'
            : 'chat_core_fallback',
      source_origin: inputSourceOrigin(input, conversationId),
      answer_source: answerSource,
      answer_source_label: answerSourceSummary({ answerSource, knowledgeMatch, productContext }),
      reply_quality_fallback: replyQualityFallback,
      message_count: messages.length,
      product_master_required: true,
      order_context_required: true,
      shop_chat_mode: capability.shop_chat_mode,
      send_capability: capability.send_capability,
      sync_capability: capability.sync_capability,
      blocked_terms: policy.blocked_terms,
      delivery_mode: policy.delivery_mode || policy.mode,
      simple_intent: aiContext.simple_intent || {},
      gemini_key_count: gemini.key_count || 0,
      core_context_source: aiContext.source,
      order_context_count: aiContext.orders?.length || 0,
      product_context_count: aiContext.products?.length || 0,
      order_codes: aiContext.order_codes || [],
      product_queries: aiContext.product_queries || [],
      core_context_warnings: aiContext.warnings || [],
      context_risk_flags: aiContext.risk_flags || [],
      answer_mode: productContext.answer_mode,
      knowledge_match: knowledgeMatch,
      matched_product: productContext.match || {},
      visual_dna_id: productContext.visual_dna?.id || null,
      product_knowledge_ids: (productContext.approved_knowledge || []).map(item => item.id),
      unmatched_candidate_ids: [
        productContext.unmatched_candidate?.candidate_id,
        productContext.unmatched_candidate?.id
      ].filter(Boolean),
      approved_verbatim: productContext.answer_mode === 'approved_verbatim',
      auto_send: autoSend,
      auto_send_readiness: autoSendReadiness,
      ...agentEvidence
    },
    policy_status: policy.policy_status,
    final_state: 'draft',
    created_at: nowIso(),
    updated_at: nowIso()
  })
  await saveChatSettings(env, { last_suggestion_at: nowIso() }).catch(() => null)
  return {
    ok: true,
    suggestion,
    answer_mode: productContext.answer_mode,
    product_context: productContext,
    answer_evidence: answerEvidence,
    ai_status: aiStatus,
    ai_status_message: aiStatusMessage(aiStatus),
    policy: {
      ...policy,
      auto_send_allowed_by_capability: canSendByCapability
    },
    capability,
    provider: gemini.provider || 'fallback',
    gemini: {
      key_count: gemini.key_count || 0,
      error_code: gemini.error_code || '',
      error_message: gemini.error_message || ''
    },
    core_context: buildCoreContextSummary(aiContext),
    agent_evidence: agentEvidence,
    knowledge_match: knowledgeMatch,
    answer_source: answerSource,
    answer_source_label: answerSourceSummary({ answerSource, knowledgeMatch, productContext }),
    auto_send_readiness: { ...autoSendReadiness, suggestion_id: suggestion.id },
    auto_send: autoSend
  }
}


