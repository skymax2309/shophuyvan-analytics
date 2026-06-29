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
import { cancelAiSuggestionAutoSend, getPendingAiAutoSend } from '../core/ai-auto-send-core.js'
import { getAutoReplyStatus } from '../core/auto-reply-status-core.js'
import { listLearningCandidates, reviewLearningCandidate } from '../core/ai-learning-candidate-core.js'
import { sendJson } from './settings.js'

export async function handleAiRoute(request, env, params = {}) {
  if (params.status && request.method === 'GET') return sendJson(await getAiStatus(env))
  if (params.auto_reply_status && request.method === 'GET') return sendJson(await getAutoReplyStatus(env))
  if (params.pending_auto_send && request.method === 'GET') {
    const conversationId = new URL(request.url).searchParams.get('conversation_id') || ''
    return sendJson(await getPendingAiAutoSend(env, conversationId))
  }
  if (params.learning_candidates && request.method === 'GET') {
    const url = new URL(request.url)
    const entries = await listLearningCandidates(env, {
      channel: url.searchParams.get('channel') || '',
      shop_id: url.searchParams.get('shop_id') || '',
      status: url.searchParams.get('status') || '',
      candidate_type: url.searchParams.get('candidate_type') || '',
      limit: url.searchParams.get('limit') || 50
    })
    return sendJson({ ok: true, entries })
  }
  if (params.learning_audit && request.method === 'GET') {
    const url = new URL(request.url)
    const entries = await listLearningAuditLogs(env, {
      channel: url.searchParams.get('channel') || '',
      shop_id: url.searchParams.get('shop_id') || '',
      limit: url.searchParams.get('limit') || 50
    })
    return sendJson({ ok: true, entries })
  }
  if (params.learning_candidate_review && request.method === 'POST') {
    const body = await request.json().catch(() => ({}))
    const result = await reviewLearningCandidate(env, {
      ...body,
      id: params.id
    })
    return sendJson(result, result.ok ? 200 : 400)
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
    const result = await saveKnowledgeEntry(env, body.entry || body)
    return sendJson(result, result.ok ? 200 : 400)
  }
  if (params.approve) {
    const result = await approveAiSuggestion(env, body)
    return sendJson(result, result.ok ? 200 : 400)
  }
  if (params.cancel_auto_send) {
    const cancellation = await cancelAiSuggestionAutoSend(env, body)
    if (cancellation.ok === false) return sendJson(cancellation, 400)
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
    return sendJson({ ok: true, suggestion: cancellation.suggestion, audit: result })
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
