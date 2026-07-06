import { getConversationById, getConversationSyncDiagnostic, listConversations, listMessagesByConversation, markConversationRead } from '../core/conversation-core.js'
import { enrichConversationsWithShopDisplay } from '../core/shop-display-core.js'
import { markConversationRead as markShopeeConversationRead } from '../adapters/shopee.js'
import { sendJson } from './settings.js'

function safeJsonParse(text, fallback = {}) {
  try {
    return JSON.parse(text || '{}')
  } catch {
    return fallback
  }
}

async function latestDraftSuggestion(env, conversationId = '') {
  if (!conversationId) return null
  if (!env?.DB) {
    const rows = Array.isArray(env?.__CHAT_CORE_MEMORY?.ai_suggestions) ? env.__CHAT_CORE_MEMORY.ai_suggestions : []
    const row = rows
      .filter(item => item.conversation_id === conversationId && item.suggested_text)
      .sort((a, b) => {
        const left = Date.parse(b.updated_at || b.created_at)
        const right = Date.parse(a.updated_at || a.created_at)
        if (Number.isFinite(left) && Number.isFinite(right) && left !== right) return left - right
        return String(b.updated_at || b.created_at).localeCompare(String(a.updated_at || a.created_at)) || String(b.id).localeCompare(String(a.id))
      })[0]
    return row ? { ...row, prompt_context: row.prompt_context || {} } : null
  }
  const row = await env.DB.prepare(`
    SELECT * FROM ai_suggestions
    WHERE conversation_id = ?
      AND suggested_text != ''
    ORDER BY unixepoch(COALESCE(updated_at, created_at)) DESC,
      COALESCE(updated_at, created_at) DESC,
      id DESC
    LIMIT 1
  `).bind(conversationId).first()
  return row ? { ...row, prompt_context: safeJsonParse(row.prompt_context, {}) } : null
}

export async function handleConversationsRoute(request, env, params = {}) {
  const url = new URL(request.url)
  if (request.method === 'GET' && params.id && params.sync_diagnostic) {
    const diagnostic = await getConversationSyncDiagnostic(env, params.id)
    if (!diagnostic) return sendJson({ ok: false, error: 'conversation_not_found' }, 404)
    return sendJson({ ok: true, diagnostic })
  }
  if (request.method === 'GET' && params.id && params.messages) {
    const conversation = await getConversationById(env, params.id)
    if (!conversation) return sendJson({ ok: false, error: 'conversation_not_found' }, 404)
    const messages = await listMessagesByConversation(env, params.id, { limit: url.searchParams.get('limit') || 100 })
    const [enriched] = await enrichConversationsWithShopDisplay(env, [conversation])
    const latest_ai_suggestion = await latestDraftSuggestion(env, params.id).catch(() => null)
    return sendJson({ ok: true, conversation: enriched || conversation, messages, latest_ai_suggestion })
  }
  if (request.method === 'POST' && params.id && params.read) {
    const conversation = await markConversationRead(env, params.id)
    if (!conversation) return sendJson({ ok: false, error: 'conversation_not_found' }, 404)
    const messages = await listMessagesByConversation(env, params.id, { limit: 20 })
    const lastReadMessage = [...messages].reverse().find(message => message.platform_message_id)
    let platform_read = { ok: false, skipped: true, reason: 'not_supported_channel' }
    if (String(conversation.channel || '').toLowerCase() === 'shopee') {
      platform_read = await markShopeeConversationRead(env, {
        conversation,
        last_read_message_id: lastReadMessage?.platform_message_id || ''
      })
    }
    const [enriched] = await enrichConversationsWithShopDisplay(env, [conversation])
    return sendJson({ ok: true, conversation: enriched || conversation, platform_read })
  }
  if (request.method !== 'GET') return null
  const conversations = await listConversations(env, {
    channel: url.searchParams.get('channel'),
    shop_id: url.searchParams.get('shop_id'),
    customer_id: url.searchParams.get('customer_id') || url.searchParams.get('buyer_id'),
    q: url.searchParams.get('q'),
    limit: url.searchParams.get('limit')
  })
  const enriched = await enrichConversationsWithShopDisplay(env, conversations)
  return sendJson({ ok: true, conversations: enriched })
}
