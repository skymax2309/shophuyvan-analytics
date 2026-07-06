import { cleanText } from './message-normalize.js'
import { DEFAULT_RESTRICTED_KEYWORDS, normalizeAiSettings, normalizeKeywordList } from './ai-settings-defaults.js'

function normalizeKeyword(value = '') {
  return cleanText(value).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
}

function restrictedTerms(settings = {}) {
  return normalizeKeywordList([
    ...DEFAULT_RESTRICTED_KEYWORDS,
    ...(Array.isArray(settings.restricted_keywords)
      ? settings.restricted_keywords
      : cleanText(settings.restricted_keywords).split(/[\n,;]/))
  ])
}

function uniqueTerms(items = []) {
  return [...new Set(items.map(item => cleanText(item)).filter(Boolean))]
}

function escapeRegex(value = '') {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function containsRestrictedTerm(normalizedText, term) {
  const normalizedTerm = normalizeKeyword(term)
  if (!normalizedTerm) return false
  const phrase = normalizedTerm.split(/\s+/).filter(Boolean).map(escapeRegex).join('\\s+')
  if (!phrase) return false
  return new RegExp(`(^|[^a-z0-9đ])${phrase}(?=$|[^a-z0-9đ])`, 'i').test(normalizedText)
}

function phoneDigits(value = '') {
  return cleanText(value).replace(/\D/g, '')
}

function hasVietnamPhoneFormat(text = '') {
  const source = cleanText(text)
  const matches = source.match(/(?:\+?\s*84|0084|0)(?:[\s().-]*\d){8,10}/g) || []
  return matches.some(match => {
    const digits = phoneDigits(match)
    if (/^0[1-9]\d{8}$/.test(digits)) return true
    if (/^84[1-9]\d{8}$/.test(digits)) return true
    return /^0084[1-9]\d{8}$/.test(digits)
  })
}

function hasWebsiteFormat(text = '') {
  const source = cleanText(text).toLowerCase()
  if (/(?:https?:\/\/|www\.)[^\s<>()]+/i.test(source)) return true
  const domain = /(?:^|[^a-z0-9_@])((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\s*\.\s*)+(?:com\.vn|com|vn|net|org|io|me|shop|store|online|site|xyz|info|biz|co|app|dev|cloud)(?:\s*\/\s*[^\s]*)?)(?=$|[^a-z0-9_-])/i
  return domain.test(source)
}

function restrictedPatternTerms(text = '') {
  const blocked = []
  if (hasVietnamPhoneFormat(text)) blocked.push('định dạng số điện thoại')
  if (hasWebsiteFormat(text)) blocked.push('định dạng website')
  return blocked
}

function isSocialChannel(settings = {}) {
  return ['zalo', 'facebook'].includes(cleanText(settings.channel || settings.channel_id).toLowerCase())
}

function hasApprovedProductKnowledge(productContext = {}) {
  return Array.isArray(productContext.approved_knowledge) && productContext.approved_knowledge.length > 0
}

function hasControlledProductAnswer(productContext = {}) {
  return ['approved_verbatim', 'product_core_fact'].includes(cleanText(productContext.answer_mode))
}

export function evaluateRestrictedKeywordPolicy(text = '', settings = {}) {
  if (isSocialChannel(settings)) {
    return {
      allowed: true,
      policy_status: 'allowed',
      blocked_terms: [],
      skipped: true,
      skip_reason: 'social_channel'
    }
  }
  const normalized = normalizeKeyword(text)
  const blocked = uniqueTerms([
    ...restrictedTerms(settings).filter(term => containsRestrictedTerm(normalized, term)),
    ...restrictedPatternTerms(text)
  ])
  return {
    allowed: blocked.length === 0,
    policy_status: blocked.length ? 'blocked' : 'allowed',
    blocked_terms: blocked
  }
}

export function evaluateAiSuggestionPolicy(text = '', settings = {}) {
  const restricted = evaluateRestrictedKeywordPolicy(text, settings)
  const approvedForAutoSend = restricted.allowed && settings.allow_auto_send === true
  return {
    allowed_to_send: approvedForAutoSend,
    policy_status: restricted.allowed ? (approvedForAutoSend ? 'approved' : 'needs_review') : 'blocked',
    blocked_terms: restricted.blocked_terms,
    mode: settings.allow_auto_send === true ? 'auto_send_guarded' : 'suggest_only'
  }
}

function aiDeliveryMode(env = {}, input = {}) {
  return cleanText(input.ai_mode || input.mode || input.delivery_mode || env.CHAT_AI_MODE || 'suggest_only').toLowerCase()
}

function hasBlockingContextWarning(context = {}) {
  return (context.warnings || []).some(item => /không đọc được|lỗi|failed|error|timeout|thiếu/i.test(cleanText(item)))
}

export function applyAiDeliveryModePolicy(policy = {}, env = {}, input = {}, aiContext = {}) {
  const mode = aiDeliveryMode(env, input)
  if (mode === 'auto_simple') {
    const simple = aiContext.simple_intent || {}
    const contextReady = simple.simple === true &&
      !aiContext.risk_flags?.length &&
      !hasBlockingContextWarning(aiContext) &&
      ((simple.intent === 'order_status_simple' && aiContext.orders?.length > 0) ||
        (simple.intent === 'product_info_simple' && aiContext.products?.length > 0))
    if (contextReady) return { ...policy, mode: 'auto_simple', delivery_mode: mode, simple_intent: simple.intent }
    if (policy.policy_status === 'blocked') return { ...policy, mode: 'auto_simple', allowed_to_send: false, delivery_mode: mode, simple_intent: simple.intent || 'needs_review' }
    return {
      ...policy,
      mode: 'auto_simple',
      allowed_to_send: false,
      policy_status: 'needs_review',
      delivery_mode: mode,
      simple_intent: simple.intent || 'needs_review',
      context_review_required: true
    }
  }
  if (mode !== 'suggest_only' && mode !== 'dry_run' && mode !== 'draft_only') return policy
  if (policy.policy_status === 'blocked') return { ...policy, mode: 'suggest_only', allowed_to_send: false }
  return {
    ...policy,
    mode: 'suggest_only',
    allowed_to_send: false,
    policy_status: 'needs_review',
    delivery_mode: mode
  }
}

export function evaluateOutboundMessagePolicy(current = {}, text = '', settingsOverride = null) {
  const settings = settingsOverride ? normalizeAiSettings(current, settingsOverride) : current
  const restricted = evaluateRestrictedKeywordPolicy(text, settings)
  if (restricted.allowed) return { ok: true, ...restricted }
  return {
    ok: false,
    status: 'blocked_by_restricted_keyword',
    error_code: 'restricted_keyword_blocked',
    error_message: `Tin nhắn có từ khóa hạn chế: ${restricted.blocked_terms.slice(0, 3).join(', ')}. Nội dung chưa được gửi.`,
    ...restricted
  }
}

export function buildSimpleAutoReplyDecision(input = {}) {
  const settings = input.settings || {}
  const capability = input.capability || {}
  const policy = input.policy || {}
  const knowledgeMatch = input.knowledgeMatch || {}
  const productContext = input.productContext || {}
  const latestMessageIsCustomer = input.latestMessageIsCustomer === true
  const canSendByCapability = ['official_api', 'bridge'].includes(cleanText(capability.send_capability))
  const hasApprovedKnowledge = hasApprovedProductKnowledge(productContext)
  const hasSafeGenericAutoReply = input.safeGenericAutoReply === true
  const hasKnowledge = knowledgeMatch.matched === true || hasApprovedKnowledge || hasControlledProductAnswer(productContext) || hasSafeGenericAutoReply
  const hasTrainedAnswer = knowledgeMatch.matched === true || hasApprovedKnowledge || hasControlledProductAnswer(productContext) || hasSafeGenericAutoReply

  if (policy.policy_status === 'blocked') {
    return {
      allowed: false,
      policy_status: 'blocked',
      gate: 'blocked_keyword_or_marketplace_policy',
      reason: 'Nội dung bị chặn bởi từ khóa cấm hoặc chính sách sàn.',
      hasKnowledge,
      hasTrainedAnswer,
      canSendByCapability
    }
  }
  if (settings.allow_auto_send !== true) {
    return {
      allowed: false,
      policy_status: 'needs_review',
      gate: 'auto_send_disabled',
      reason: 'Công tắc tự trả lời đang tắt.',
      hasKnowledge,
      hasTrainedAnswer,
      canSendByCapability
    }
  }
  if (!latestMessageIsCustomer) {
    return {
      allowed: false,
      policy_status: 'needs_review',
      gate: 'conversation_moved_on',
      reason: 'Hội thoại đã có tin mới hơn từ shop nên không tự gửi tiếp.',
      hasKnowledge,
      hasTrainedAnswer,
      canSendByCapability
    }
  }
  if (!canSendByCapability) {
    return {
      allowed: false,
      policy_status: 'needs_review',
      gate: 'channel_send_capability_missing',
      reason: 'Kênh này chưa có quyền gửi tự động thật.',
      hasKnowledge,
      hasTrainedAnswer,
      canSendByCapability
    }
  }
  if (!hasKnowledge) {
    return {
      allowed: false,
      policy_status: 'needs_review',
      gate: 'knowledge_missing',
      reason: 'Chưa có kiến thức phù hợp trong kho nên chỉ nên gợi ý nháp.',
      hasKnowledge,
      hasTrainedAnswer,
      canSendByCapability
    }
  }
  if (!hasTrainedAnswer) {
    return {
      allowed: false,
      policy_status: 'needs_review',
      gate: 'trained_answer_missing',
      reason: 'Đã có ngữ cảnh nhưng chưa có câu đã dạy hoặc mẫu đủ gần để tự trả lời.',
      hasKnowledge,
      hasTrainedAnswer,
      canSendByCapability
    }
  }
  return {
    allowed: true,
    policy_status: 'approved',
    gate: knowledgeMatch.matched === true
      ? 'matched_trained_answer'
      : hasControlledProductAnswer(productContext)
        ? 'controlled_product_answer'
        : hasApprovedKnowledge
          ? 'approved_product_knowledge'
          : 'safe_generic_reply',
    reason: knowledgeMatch.matched === true
      ? 'Đã tìm thấy câu trả lời đã dạy phù hợp, có thể tự trả lời.'
      : 'Đã có câu trả lời chuẩn từ kho kiến thức đã duyệt, có thể tự trả lời.',
    hasKnowledge,
    hasTrainedAnswer,
    canSendByCapability
  }
}
