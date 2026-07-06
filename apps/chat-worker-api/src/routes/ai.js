import { evaluateOutboundMessagePolicy, getAiStatus, suggestChatReply, testGeminiConnection } from '../core/ai-policy-core.js'
import {
  approveAiSuggestion,
  deleteKnowledgeEntry,
  listKnowledgeEntries,
  listLearningAuditLogs,
  recordAiDeliveryAudit,
  rejectAiSuggestion,
  saveKnowledgeEntry,
  updateKnowledgeEntry
} from '../core/ai-knowledge-core.js'
import { sendJson } from './settings.js'

const KNOWLEDGE_QUESTION_TYPES = new Set(['general_faq', 'product', 'order_tracking'])

function cleanRouteText(value = '') {
  return String(value || '').replace(/\u00a0/g, ' ').trim()
}

function plainRouteLabel(value = '') {
  return cleanRouteText(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
}

function uniqueStrings(values = []) {
  return [...new Set(values.map(cleanRouteText).filter(Boolean))]
}

function normalizeSourceTags(value = []) {
  if (Array.isArray(value)) return uniqueStrings(value)
  const raw = cleanRouteText(value)
  if (!raw) return []
  if (raw.startsWith('[')) {
    try {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) return uniqueStrings(parsed)
    } catch {
      return [raw]
    }
  }
  return [raw]
}

function tagValue(tags = [], acceptedLabels = []) {
  for (const tag of tags) {
    const raw = cleanRouteText(tag)
    const colonIndex = raw.indexOf(':')
    if (colonIndex < 0) continue
    const label = plainRouteLabel(raw.slice(0, colonIndex))
    if (acceptedLabels.includes(label)) return cleanRouteText(raw.slice(colonIndex + 1))
  }
  return ''
}

function questionTypeTag(type) {
  if (type === 'product') return 'Loại: Theo sản phẩm'
  if (type === 'order_tracking') return 'Loại: Theo đơn / vận chuyển'
  return 'Loại: FAQ chung'
}

function inferKnowledgeQuestionType(input = {}, tags = []) {
  const explicit = cleanRouteText(input.question_type)
  if (KNOWLEDGE_QUESTION_TYPES.has(explicit)) return explicit
  if (explicit) return 'invalid'
  const typeTag = plainRouteLabel(tagValue(tags, ['loai']))
  if (typeTag.includes('san pham')) return 'product'
  if (typeTag.includes('don') || typeTag.includes('van chuyen')) return 'order_tracking'
  if (cleanRouteText(input.order_code || input.order_id || input.tracking_number) || tagValue(tags, ['don', 'ma don', 'van don', 'ma van don', 'tracking'])) return 'order_tracking'
  if (cleanRouteText(input.product_sku || input.sku || input.product_name) || tagValue(tags, ['sku', 'mau', 'ten sp'])) return 'product'
  return 'general_faq'
}

function stripContextTags(tags = []) {
  return tags.filter(tag => {
    const raw = cleanRouteText(tag)
    const colonIndex = raw.indexOf(':')
    const label = plainRouteLabel(colonIndex >= 0 ? raw.slice(0, colonIndex) : raw)
    const body = plainRouteLabel(raw)
    if (label === 'loai') return false
    if (['sku', 'mau', 'ten sp', 'don', 'ma don', 'van don', 'ma van don', 'tracking'].includes(label)) return false
    if (body.includes('ngu canh don hang')) return false
    return true
  })
}

function normalizeKnowledgeTrainingEntry(input = {}) {
  const originalTags = normalizeSourceTags(input.source_tags)
  const type = inferKnowledgeQuestionType(input, originalTags)
  const productSku = cleanRouteText(input.product_sku || input.sku || tagValue(originalTags, ['sku']))
  const productName = cleanRouteText(input.product_name || tagValue(originalTags, ['mau', 'ten sp']))
  const orderCode = cleanRouteText(input.order_code || input.order_id || input.tracking_number || tagValue(originalTags, ['don', 'ma don', 'van don', 'ma van don', 'tracking']))

  if (type === 'invalid') {
    return {
      ok: false,
      error: 'question_type_invalid',
      message: 'Loại câu hỏi Train AI không hợp lệ.'
    }
  }

  if (type === 'product' && !productSku && !productName) {
    return {
      ok: false,
      error: 'product_context_required',
      message: 'Câu theo sản phẩm cần chọn SKU hoặc mẫu sản phẩm trước khi lưu.'
    }
  }
  if (type === 'order_tracking' && !orderCode) {
    return {
      ok: false,
      error: 'order_context_required',
      message: 'Câu theo đơn/vận chuyển cần có mã đơn hoặc mã vận đơn trước khi lưu.'
    }
  }

  const tags = stripContextTags(originalTags)
  tags.push(questionTypeTag(type))
  if (type === 'product') {
    if (productSku) tags.push(`SKU: ${productSku}`)
    if (productName) tags.push(`Mẫu: ${productName}`)
  }
  if (type === 'order_tracking') {
    tags.push('Ngữ cảnh đơn hàng')
    tags.push(`Đơn: ${orderCode}`)
  }

  return {
    ok: true,
    entry: {
      ...input,
      source_tags: uniqueStrings(tags)
    }
  }
}

export async function handleAiRoute(request, env, params = {}) {
  if (params.status && request.method === 'GET') return sendJson(await getAiStatus(env))
  if (params.learning_audit && request.method === 'GET') {
    const url = new URL(request.url)
    const entries = await listLearningAuditLogs(env, {
      channel: url.searchParams.get('channel') || '',
      shop_id: url.searchParams.get('shop_id') || '',
      limit: url.searchParams.get('limit') || 50
    })
    return sendJson({ ok: true, entries })
  }
  if (params.knowledge && request.method === 'GET') {
    const url = new URL(request.url)
    const entries = await listKnowledgeEntries(env, {
      channel: url.searchParams.get('channel') || '',
      shop_id: url.searchParams.get('shop_id') || '',
      status: url.searchParams.get('status') || '',
      search: url.searchParams.get('search') || '',
      include_disabled: url.searchParams.get('include_disabled') || '',
      limit: url.searchParams.get('limit') || 50
    })
    return sendJson({ ok: true, entries })
  }
  if (params.knowledge && params.id && request.method === 'DELETE') {
    const result = await deleteKnowledgeEntry(env, params.id, 'operator')
    return sendJson(result, result.ok ? 200 : 400)
  }
  if (params.knowledge && params.id && request.method === 'PATCH') {
    const body = await request.json().catch(() => ({}))
    const result = await updateKnowledgeEntry(env, params.id, body.entry || body)
    return sendJson(result, result.ok ? 200 : 400)
  }
  if (request.method !== 'POST') return null
  const body = await request.json().catch(() => ({}))
  if (params.policy_check) {
    const policy = await evaluateOutboundMessagePolicy(env, body.text || body.content || body.message || '', {
      ...(body.settings || {}),
      channel: body.channel || body.settings?.channel || ''
    })
    return sendJson({
      ...policy,
      ok: true,
      allowed: policy.ok !== false
    })
  }
  if (params.knowledge) {
    const guarded = normalizeKnowledgeTrainingEntry(body.entry || body)
    if (!guarded.ok) return sendJson(guarded, 400)
    const result = await saveKnowledgeEntry(env, guarded.entry)
    return sendJson(result, result.ok ? 200 : 400)
  }
  if (params.approve) {
    const result = await approveAiSuggestion(env, body)
    return sendJson(result, result.ok ? 200 : 400)
  }
  if (params.cancel_auto_send) {
    const result = await recordAiDeliveryAudit(env, {
      action: 'auto_send_cancel',
      source: body.source || 'ui_countdown',
      actor: body.actor || 'operator',
      channel: body.channel,
      shop_id: body.shop_id,
      suggestion_id: body.suggestion_id,
      conversation_id: body.conversation_id,
      answer_preview: body.answer_preview,
      send_result: 'cancelled',
      cancel_reason: body.cancel_reason || body.reason,
      delay_seconds: body.delay_seconds,
      auto_send_started_at: body.auto_send_started_at,
      auto_send_finished_at: new Date().toISOString()
    })
    return sendJson({ ok: true, audit: result })
  }
  if (params.eligibility_probe) {
    const result = await suggestChatReply(env, {
      ...body,
      __probe_only: true,
      __probe_pretend_latest_customer: body.pretend_latest_customer !== false,
      probe_message_id: body.probe_message_id || body.message_id
    })
    return sendJson(result, result.ok ? 200 : 409)
  }
  if (params.reject) {
    const result = await rejectAiSuggestion(env, body)
    return sendJson(result, result.ok ? 200 : 400)
  }
  if (params.test) {
    const result = await testGeminiConnection(env, body)
    return sendJson(result, result.ok ? 200 : 409)
  }
  const result = await suggestChatReply(env, body)
  return sendJson(result)
}
