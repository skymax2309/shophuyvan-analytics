import { cleanText, nowIso, safeJsonParse, safeJsonStringify } from './message-normalize.js'
import { ensureChatCoreTables } from './conversation-core.js'

function memorySuggestions(env) {
  env.__CHAT_CORE_MEMORY = env.__CHAT_CORE_MEMORY || {}
  env.__CHAT_CORE_MEMORY.ai_suggestions = env.__CHAT_CORE_MEMORY.ai_suggestions || []
  return env.__CHAT_CORE_MEMORY.ai_suggestions
}

function publicSuggestion(row = null) {
  if (!row) return null
  return {
    ...row,
    prompt_context: typeof row.prompt_context === 'string'
      ? safeJsonParse(row.prompt_context, {})
      : (row.prompt_context || {})
  }
}

async function findSuggestion(env, suggestionId) {
  const target = cleanText(suggestionId)
  if (!target) return null
  if (!env?.DB) return publicSuggestion(memorySuggestions(env).find(item => item.id === target))
  return publicSuggestion(await env.DB.prepare('SELECT * FROM ai_suggestions WHERE id = ?').bind(target).first())
}

async function updateState(env, current, state = {}) {
  const next = publicSuggestion({
    ...current,
    ...state,
    prompt_context: { ...(current.prompt_context || {}), ...(state.prompt_context || {}) },
    updated_at: nowIso()
  })
  if (!env?.DB) {
    const rows = memorySuggestions(env)
    const index = rows.findIndex(item => item.id === next.id)
    if (index >= 0) rows[index] = next
    return next
  }
  await env.DB.prepare(`
    UPDATE ai_suggestions
    SET prompt_context = ?, user_feedback = ?, final_state = ?, final_message_sent = ?, updated_at = ?
    WHERE id = ?
  `).bind(
    safeJsonStringify(next.prompt_context, '{}'), cleanText(next.user_feedback),
    cleanText(next.final_state), cleanText(next.final_message_sent), next.updated_at, next.id
  ).run()
  return findSuggestion(env, next.id)
}

function readinessError(current) {
  if (!current) return 'suggestion_not_found'
  const readiness = current.prompt_context?.auto_send_readiness || {}
  if (current.policy_status !== 'approved') return 'suggestion_not_auto_send_ready'
  if (readiness.eligible !== true || readiness.requires_visible_countdown === false) return 'visible_countdown_required'
  return ''
}

export async function scheduleAiSuggestionAutoSend(env, input = {}) {
  await ensureChatCoreTables(env)
  const current = await findSuggestion(env, input.suggestion_id || input.id)
  const error = readinessError(current)
  if (error || current.final_state !== 'draft') return { ok: false, error: error || 'suggestion_not_auto_send_ready', suggestion: current }
  const suggestion = await updateState(env, current, {
    final_state: 'auto_pending',
    user_feedback: cleanText(input.scheduled_by || 'backend_auto_reply'),
    prompt_context: { auto_send_pending: true, auto_send_scheduled_at: nowIso() }
  })
  return { ok: true, suggestion }
}

export async function getPendingAiAutoSend(env, conversationId) {
  await ensureChatCoreTables(env)
  const target = cleanText(conversationId)
  if (!target) return { ok: false, error: 'conversation_required', suggestion: null }
  const suggestion = env?.DB
    ? await env.DB.prepare(`SELECT * FROM ai_suggestions WHERE conversation_id = ? AND final_state = 'auto_pending' ORDER BY created_at DESC LIMIT 1`).bind(target).first()
    : [...memorySuggestions(env)].reverse().find(item => item.conversation_id === target && item.final_state === 'auto_pending')
  return { ok: true, suggestion: publicSuggestion(suggestion) }
}

export async function cancelAiSuggestionAutoSend(env, input = {}) {
  await ensureChatCoreTables(env)
  const current = await findSuggestion(env, input.suggestion_id || input.id)
  if (!current) return { ok: false, error: 'suggestion_not_found', suggestion: null }
  if (current.final_state !== 'auto_pending') return { ok: true, suggestion: current, unchanged: true }
  const suggestion = await updateState(env, current, {
    final_state: 'auto_cancelled',
    user_feedback: cleanText(input.reason || input.cancel_reason || 'operator_cancel'),
    prompt_context: { auto_send_pending: false, auto_send_cancelled_at: nowIso() }
  })
  return { ok: true, suggestion }
}

export async function claimAiSuggestionAutoSend(env, input = {}) {
  await ensureChatCoreTables(env)
  const current = await findSuggestion(env, input.suggestion_id || input.id)
  const error = readinessError(current)
  if (error || !['draft', 'auto_pending'].includes(current?.final_state)) {
    return { ok: false, error: error || 'suggestion_not_auto_send_ready', suggestion: current }
  }
  const promptContext = { ...(current.prompt_context || {}), auto_send_pending: false, auto_send_claimed_at: nowIso() }
  if (!env?.DB) {
    return { ok: true, suggestion: await updateState(env, current, { final_state: 'auto_sending', prompt_context: promptContext }) }
  }
  const result = await env.DB.prepare(`
    UPDATE ai_suggestions
    SET final_state = 'auto_sending', prompt_context = ?, updated_at = ?
    WHERE id = ? AND policy_status = 'approved' AND final_state IN ('draft', 'auto_pending')
      AND message_id = (SELECT m.id FROM chat_messages m WHERE m.conversation_id = ai_suggestions.conversation_id ORDER BY m.created_at DESC, m.id DESC LIMIT 1)
      AND 'customer' = (SELECT m.sender_type FROM chat_messages m WHERE m.conversation_id = ai_suggestions.conversation_id ORDER BY m.created_at DESC, m.id DESC LIMIT 1)
  `).bind(safeJsonStringify(promptContext, '{}'), nowIso(), current.id).run()
  if (Number(result?.meta?.changes || 0) !== 1) {
    return { ok: false, error: 'auto_send_already_claimed', suggestion: await findSuggestion(env, current.id) }
  }
  return { ok: true, suggestion: await findSuggestion(env, current.id) }
}

export async function markAiSuggestionAutoSent(env, input = {}) {
  await ensureChatCoreTables(env)
  const current = await findSuggestion(env, input.suggestion_id || input.id)
  if (!current) return { ok: false, error: 'suggestion_not_found', suggestion: null }
  if (current.final_state !== 'auto_sending') return { ok: false, error: 'suggestion_not_auto_send_ready', suggestion: current }
  const platformMessageId = cleanText(input.platform_message_id)
  if (!platformMessageId) return { ok: false, error: 'platform_message_id_required', suggestion: current }
  const suggestion = await updateState(env, current, {
    final_state: 'auto_sent',
    final_message_sent: cleanText(input.final_message_sent || current.suggested_text),
    user_feedback: cleanText(input.sent_by || 'ai_auto_countdown'),
    prompt_context: { auto_send_pending: false, auto_send_finished_at: nowIso(), platform_message_id: platformMessageId }
  })
  return { ok: true, suggestion }
}

export async function markAiSuggestionAutoSendFailed(env, input = {}) {
  await ensureChatCoreTables(env)
  const current = await findSuggestion(env, input.suggestion_id || input.id)
  if (!current) return { ok: false, error: 'suggestion_not_found', suggestion: null }
  if (current.final_state !== 'auto_sending') return { ok: true, suggestion: current, unchanged: true }
  const errorCode = cleanText(input.error_code || 'auto_send_failed')
  const suggestion = await updateState(env, current, {
    final_state: 'auto_failed',
    user_feedback: errorCode,
    prompt_context: { auto_send_pending: false, auto_send_failed_at: nowIso(), auto_send_error_code: errorCode }
  })
  return { ok: true, suggestion }
}
