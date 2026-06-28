import { cleanText, nowIso } from './message-normalize.js'
import { canSendLive, resolveChatCapability } from './capability-core.js'
import { backendAutoReplyScopeAllows } from './auto-reply-guard-core.js'

function apiCapabilityEvidence(row = {}) {
  const mode = cleanText(row.shop_chat_mode).toLowerCase()
  const sync = cleanText(row.sync_capability).toLowerCase()
  return mode === 'api' || sync === 'polling_api' || sync === 'webhook'
}

function incrementReason(target, reason) {
  target[reason] = Number(target[reason] || 0) + 1
}

export function planConversationCapabilityRepair(env = {}, row = {}, scope = {}) {
  const currentSend = cleanText(row.send_capability).toLowerCase()
  if (currentSend && currentSend !== 'none') {
    return { eligible: false, reason: 'send_capability_not_missing' }
  }
  if (!backendAutoReplyScopeAllows(row, scope)) {
    return { eligible: false, reason: 'scope_not_allowed' }
  }
  if (!apiCapabilityEvidence(row)) {
    return { eligible: false, reason: 'api_evidence_missing' }
  }
  const next = resolveChatCapability(env, {
    channel: row.channel,
    shop_id: row.shop_id,
    shop: row.shop
  })
  if (!canSendLive(next)) {
    return { eligible: false, reason: 'resolved_capability_not_live', next }
  }
  return { eligible: true, reason: 'live_capability_resolved', next }
}

export async function repairStoredConversationCapabilities(env, options = {}) {
  const dryRun = options.dry_run !== false
  const limit = Math.min(Math.max(Number(options.limit || 200) || 200, 1), 500)
  const summary = {
    ok: true,
    dry_run: dryRun,
    scanned: 0,
    eligible: 0,
    repaired: 0,
    skipped: {}
  }
  if (!env?.DB) return summary
  const result = await env.DB.prepare(`
    SELECT id, channel, shop_id, status, shop_chat_mode, send_capability, sync_capability
    FROM chat_conversations
    WHERE status = 'open'
      AND LOWER(COALESCE(send_capability, '')) IN ('', 'none')
    ORDER BY updated_at DESC
    LIMIT ?
  `).bind(limit).all()
  const rows = result.results || []
  summary.scanned = rows.length
  for (const row of rows) {
    const plan = planConversationCapabilityRepair(env, row, options.scope || {})
    if (!plan.eligible) {
      incrementReason(summary.skipped, plan.reason)
      continue
    }
    summary.eligible += 1
    if (dryRun) continue
    const updated = await env.DB.prepare(`
      UPDATE chat_conversations
      SET shop_chat_mode = ?, send_capability = ?, sync_capability = ?, updated_at = ?
      WHERE id = ? AND LOWER(COALESCE(send_capability, '')) IN ('', 'none')
    `).bind(
      plan.next.shop_chat_mode,
      plan.next.send_capability,
      plan.next.sync_capability,
      nowIso(),
      row.id
    ).run()
    summary.repaired += Number(updated.meta?.changes || 0)
  }
  return summary
}

export async function fillMissingCustomerNames(env, rows = []) {
  const missing = rows.filter(row => !cleanText(row.customer_name))
  if (!missing.length || !env?.DB) return rows
  const placeholders = missing.map(() => '?').join(',')
  const result = await env.DB.prepare(`
    SELECT conversation_id, sender_name
    FROM chat_messages
    WHERE conversation_id IN (${placeholders})
      AND LOWER(sender_type) = 'customer'
      AND sender_name != ''
    ORDER BY COALESCE(created_at, updated_at, id) ASC
  `).bind(...missing.map(row => row.id)).all()
  const nameByConversation = new Map()
  for (const message of result.results || []) {
    if (!nameByConversation.has(message.conversation_id)) {
      nameByConversation.set(message.conversation_id, cleanText(message.sender_name))
    }
  }
  const stamp = nowIso()
  for (const row of missing) {
    const name = nameByConversation.get(row.id)
    if (!name) continue
    // Bù tên khách từ message đã đồng bộ để Core không còn hiển thị "Khách chưa rõ" cho dữ liệu cũ.
    row.customer_name = name
    await env.DB.prepare(`
      UPDATE chat_conversations
      SET customer_name = ?, updated_at = ?
      WHERE id = ? AND customer_name = ''
    `).bind(name, stamp, row.id).run()
  }
  return rows
}
