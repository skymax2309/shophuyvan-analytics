import {
  cleanText,
  normalizeAttachments,
  normalizeChatConversation,
  normalizeChatMessage,
  normalizeStringArray,
  parseTimestampSafe,
  safeJsonParse,
  safeJsonStringify,
  nowIso
} from './message-normalize.js'
import { diagnoseCapabilityIssue, resolveChatCapability } from './capability-core.js'
import {
  computeSyncHealth,
  rowToConversationWithSyncHealth as rowToConversation,
  SHOP_SYNC_STATE_JOIN_SQL,
  SHOP_SYNC_STATE_SELECT_SQL,
  VISIBLE_CHAT_MESSAGE_WHERE_SQL
} from './conversation-sync-health-core.js'
import { fillMissingCustomerNames } from './conversation-repair-core.js'
import { normalizeAiSettings } from './ai-settings-defaults.js'
import { DEFAULT_SETTINGS, ensureChatCoreTables, memoryStore } from './conversation-schema-core.js'
import { compactLegacyZaloBrowserAliases } from './zalo-legacy-dedupe-core.js'

export { ensureChatCoreTables }

function rowToMessage(row = {}) {
  return normalizeChatMessage({
    ...row,
    attachments: safeJsonParse(row.attachments, []),
    product_ids: safeJsonParse(row.product_ids, [])
  })
}

function isVisibleReadModelMessage(input = {}) {
  const message = normalizeChatMessage(input)
  if (cleanText(message.status).toLowerCase().startsWith('retired_')) return false
  return !(
    cleanText(message.sender_type).toLowerCase() === 'system' &&
    !cleanText(message.text) &&
    !normalizeAttachments(message.attachments).length
  )
}

function compareMessagesChronologically(left = {}, right = {}) {
  const leftTime = parseTimestampSafe(left.created_at)
  const rightTime = parseTimestampSafe(right.created_at)
  if (Number.isFinite(leftTime) && Number.isFinite(rightTime) && leftTime !== rightTime) {
    return leftTime - rightTime
  }
  if (Number.isFinite(leftTime) !== Number.isFinite(rightTime)) return Number.isFinite(leftTime) ? -1 : 1
  return String(left.created_at).localeCompare(String(right.created_at)) || String(left.id).localeCompare(String(right.id))
}

export async function getChatSettings(env) {
  await ensureChatCoreTables(env)
  if (!env?.DB) return { ...DEFAULT_SETTINGS, ...memoryStore(env).settings }
  const row = await env.DB.prepare('SELECT settings_json FROM chat_settings WHERE id = 1').first()
  return { ...DEFAULT_SETTINGS, ...safeJsonParse(row?.settings_json, {}) }
}

export async function saveChatSettings(env, settings = {}) {
  await ensureChatCoreTables(env)
  const current = await getChatSettings(env)
  const incoming = { ...(settings || {}) }
  const channelConfig = incoming.channel_config && typeof incoming.channel_config === 'object'
    ? incoming.channel_config
    : null
  if (channelConfig?.channel) {
    const channel = cleanText(channelConfig.channel).toLowerCase()
    incoming.channel_configs = {
      ...(current.channel_configs || {}),
      ...(incoming.channel_configs || {}),
      [channel]: {
        ...(current.channel_configs?.[channel] || {}),
        ...channelConfig,
        channel
      }
    }
    delete incoming.channel_config
  }
  const normalized = normalizeAiSettings(current, incoming)
  const next = {
    ...normalized,
    allow_auto_send: normalized.allow_auto_send === true,
    force_history: Object.prototype.hasOwnProperty.call(incoming, 'force_history')
      ? incoming.force_history === true
      : current.force_history === true
  }
  const stamp = nowIso()
  if (!env?.DB) {
    memoryStore(env).settings = next
    return next
  }
  await env.DB.prepare(`
    INSERT INTO chat_settings (id, settings_json, updated_at, created_at)
    VALUES (1, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET settings_json = excluded.settings_json, updated_at = excluded.updated_at
  `).bind(safeJsonStringify(next, '{}'), stamp, stamp).run()
  return next
}

export async function saveConversation(env, input = {}) {
  await ensureChatCoreTables(env)
  const conversation = normalizeChatConversation({
    ...input,
    ...resolveChatCapability(env, input)
  })
  if (!env?.DB) {
    const store = memoryStore(env)
    const index = store.conversations.findIndex(item => item.id === conversation.id)
    if (index >= 0) store.conversations[index] = { ...store.conversations[index], ...conversation }
    else store.conversations.push(conversation)
    return conversation
  }
  await env.DB.prepare(`
    INSERT INTO chat_conversations
      (id, channel, shop_id, shop_display_name, shop_name_source, shop_profile_source, shop_name_missing,
       customer_id, customer_name, platform_conversation_id, last_message_text, last_message_at,
       unread_count, assigned_to, tags, status, shop_chat_mode, send_capability, sync_capability,
       last_synced_at, last_success_at, last_error_code, last_error_message,
       pulled_conversations, pulled_messages, saved_messages, skipped_duplicates,
       last_message_timestamp, sync_cursor, updated_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      channel = excluded.channel,
      shop_id = excluded.shop_id,
      shop_display_name = CASE WHEN excluded.shop_display_name != '' THEN excluded.shop_display_name ELSE chat_conversations.shop_display_name END,
      shop_name_source = CASE WHEN excluded.shop_name_source != '' THEN excluded.shop_name_source ELSE chat_conversations.shop_name_source END,
      shop_profile_source = CASE WHEN excluded.shop_profile_source != '' THEN excluded.shop_profile_source ELSE chat_conversations.shop_profile_source END,
      shop_name_missing = excluded.shop_name_missing,
      customer_id = excluded.customer_id,
      customer_name = CASE WHEN excluded.customer_name != '' THEN excluded.customer_name ELSE chat_conversations.customer_name END,
      platform_conversation_id = excluded.platform_conversation_id,
      last_message_text = excluded.last_message_text,
      last_message_at = excluded.last_message_at,
      unread_count = excluded.unread_count,
      assigned_to = excluded.assigned_to,
      tags = excluded.tags,
      status = excluded.status,
      shop_chat_mode = excluded.shop_chat_mode,
      send_capability = excluded.send_capability,
      sync_capability = excluded.sync_capability,
      last_synced_at = CASE WHEN excluded.last_synced_at != '' THEN excluded.last_synced_at ELSE chat_conversations.last_synced_at END,
      last_success_at = CASE WHEN excluded.last_success_at != '' THEN excluded.last_success_at ELSE chat_conversations.last_success_at END,
      last_error_code = excluded.last_error_code,
      last_error_message = excluded.last_error_message,
      pulled_conversations = excluded.pulled_conversations,
      pulled_messages = excluded.pulled_messages,
      saved_messages = excluded.saved_messages,
      skipped_duplicates = excluded.skipped_duplicates,
      last_message_timestamp = CASE WHEN excluded.last_message_timestamp != '' THEN excluded.last_message_timestamp ELSE chat_conversations.last_message_timestamp END,
      sync_cursor = CASE WHEN excluded.sync_cursor != '' THEN excluded.sync_cursor ELSE chat_conversations.sync_cursor END,
      updated_at = excluded.updated_at
  `).bind(
    conversation.id,
    conversation.channel,
    conversation.shop_id,
    conversation.shop_display_name,
    conversation.shop_name_source,
    conversation.shop_profile_source,
    conversation.shop_name_missing ? 1 : 0,
    conversation.customer_id,
    conversation.customer_name,
    conversation.platform_conversation_id,
    conversation.last_message_text,
    conversation.last_message_at,
    conversation.unread_count,
    conversation.assigned_to,
    safeJsonStringify(conversation.tags, '[]'),
    conversation.status,
    conversation.shop_chat_mode,
    conversation.send_capability,
    conversation.sync_capability,
    conversation.last_synced_at,
    conversation.last_success_at,
    conversation.last_error_code,
    conversation.last_error_message,
    conversation.pulled_conversations,
    conversation.pulled_messages,
    conversation.saved_messages,
    conversation.skipped_duplicates,
    conversation.last_message_timestamp,
    conversation.sync_cursor,
    conversation.updated_at,
    conversation.created_at
  ).run()
  return conversation
}

export async function saveChatSyncState(env, input = {}) {
  await ensureChatCoreTables(env)
  const channel = cleanText(input.channel || input.platform).toLowerCase()
  const shopId = cleanText(input.shop_id || input.shop)
  if (!channel || !shopId) return null
  const stamp = cleanText(input.updated_at) || nowIso()
  const state = {
    channel,
    shop_id: shopId,
    last_synced_at: cleanText(input.last_synced_at) || stamp,
    last_success_at: cleanText(input.last_success_at),
    last_error_code: cleanText(input.last_error_code || input.error_code),
    last_error_message: cleanText(input.last_error_message || input.error_message),
    pulled_conversations: Math.max(Number(input.pulled_conversations || 0) || 0, 0),
    pulled_messages: Math.max(Number(input.pulled_messages || 0) || 0, 0),
    saved_messages: Math.max(Number(input.saved_messages || 0) || 0, 0),
    skipped_duplicates: Math.max(Number(input.skipped_duplicates || 0) || 0, 0),
    sync_cursor: cleanText(input.sync_cursor),
    updated_at: stamp,
    created_at: cleanText(input.created_at) || stamp
  }
  if (!env?.DB) {
    memoryStore(env).sync_state = memoryStore(env).sync_state || []
    const index = memoryStore(env).sync_state.findIndex(item => item.channel === channel && item.shop_id === shopId)
    if (index >= 0) memoryStore(env).sync_state[index] = { ...memoryStore(env).sync_state[index], ...state }
    else memoryStore(env).sync_state.push(state)
    return state
  }
  await env.DB.prepare(`
    INSERT INTO chat_sync_state
      (channel, shop_id, last_synced_at, last_success_at, last_error_code, last_error_message,
       pulled_conversations, pulled_messages, saved_messages, skipped_duplicates, sync_cursor, updated_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(channel, shop_id) DO UPDATE SET
      last_synced_at = excluded.last_synced_at,
      last_success_at = CASE WHEN excluded.last_success_at != '' THEN excluded.last_success_at ELSE chat_sync_state.last_success_at END,
      last_error_code = excluded.last_error_code,
      last_error_message = excluded.last_error_message,
      pulled_conversations = excluded.pulled_conversations,
      pulled_messages = excluded.pulled_messages,
      saved_messages = excluded.saved_messages,
      skipped_duplicates = excluded.skipped_duplicates,
      sync_cursor = CASE WHEN excluded.sync_cursor != '' THEN excluded.sync_cursor ELSE chat_sync_state.sync_cursor END,
      updated_at = excluded.updated_at
  `).bind(
    state.channel,
    state.shop_id,
    state.last_synced_at,
    state.last_success_at,
    state.last_error_code,
    state.last_error_message,
    state.pulled_conversations,
    state.pulled_messages,
    state.saved_messages,
    state.skipped_duplicates,
    state.sync_cursor,
    state.updated_at,
    state.created_at
  ).run()
  return state
}

export async function getConversationById(env, id) {
  await ensureChatCoreTables(env)
  const target = cleanText(id)
  if (!target) return null
  if (!env?.DB) {
    const store = memoryStore(env)
    const row = store.conversations.find(item => item.id === target) || null
    const messageCount = store.messages.filter(item => item.conversation_id === target).length
    return row ? rowToConversation({ ...row, message_count: messageCount }, env) : null
  }
  const row = await env.DB.prepare(`
    SELECT chat_conversations.*,
      ${SHOP_SYNC_STATE_SELECT_SQL},
      0 AS message_count
    FROM chat_conversations
    ${SHOP_SYNC_STATE_JOIN_SQL}
    WHERE chat_conversations.id = ?
    LIMIT 1
  `).bind(target).first()
  return row ? rowToConversation(row, env) : null
}

export async function getConversationByPlatform(env, input = {}) {
  await ensureChatCoreTables(env)
  const channel = cleanText(input.channel || input.platform).toLowerCase()
  const shopId = cleanText(input.shop_id || input.shop)
  const platformConversationId = cleanText(input.platform_conversation_id || input.conversation_id)
  if (!channel || !platformConversationId) return null
  if (!env?.DB) {
    const store = memoryStore(env)
    const row = store.conversations.find(item =>
      item.channel === channel &&
      item.shop_id === shopId &&
      item.platform_conversation_id === platformConversationId
    ) || null
    const messageCount = row ? store.messages.filter(item => item.conversation_id === row.id).length : 0
    return row ? rowToConversation({ ...row, message_count: messageCount }, env) : null
  }
  const row = await env.DB.prepare(`
    SELECT chat_conversations.*,
      ${SHOP_SYNC_STATE_SELECT_SQL},
      0 AS message_count
    FROM chat_conversations
    ${SHOP_SYNC_STATE_JOIN_SQL}
    WHERE chat_conversations.channel = ?
      AND chat_conversations.shop_id = ?
      AND chat_conversations.platform_conversation_id = ?
    LIMIT 1
  `).bind(channel, shopId, platformConversationId).first()
  return row ? rowToConversation(row, env) : null
}

export async function listConversations(env, filters = {}) {
  await ensureChatCoreTables(env)
  const channel = cleanText(filters.channel).toLowerCase()
  const shopId = cleanText(filters.shop_id || filters.shop)
  const customerId = cleanText(filters.customer_id || filters.buyer_id)
  const q = cleanText(filters.q || filters.search).toLowerCase()
  const limit = Math.min(Math.max(Number(filters.limit || 50) || 50, 1), 200)
  if (!env?.DB) {
    return memoryStore(env).conversations
      .filter(item => filters.include_retired || !cleanText(item.status).toLowerCase().startsWith('retired_'))
      .filter(item => !channel || item.channel === channel)
      .filter(item => !shopId || item.shop_id === shopId)
      .filter(item => !customerId || cleanText(item.customer_id) === customerId)
      .filter(item => !q || `${item.customer_name} ${item.customer_id} ${item.shop_display_name} ${item.platform_conversation_id} ${item.last_message_text}`.toLowerCase().includes(q))
      .sort((a, b) => (parseTimestampSafe(b.last_message_at) || -1) - (parseTimestampSafe(a.last_message_at) || -1))
      .slice(0, limit)
      .map(item => {
        const visibleMessages = memoryStore(env).messages
          .filter(message => message.conversation_id === item.id)
          .filter(isVisibleReadModelMessage)
          .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || String(a.id).localeCompare(String(b.id)))
        const latest = visibleMessages[visibleMessages.length - 1]
        return rowToConversation({
          ...item,
          message_count: visibleMessages.length,
          last_message_text: cleanText(latest?.text) || item.last_message_text,
          last_message_at: cleanText(latest?.created_at) || item.last_message_at
        }, env)
      })
  }

  const where = []
  const binds = []
  if (!filters.include_retired) {
    where.push("COALESCE(chat_conversations.status, 'open') NOT LIKE 'retired_%'")
  }
  if (channel) {
    where.push('chat_conversations.channel = ?')
    binds.push(channel)
  }
  if (shopId) {
    where.push('chat_conversations.shop_id = ?')
    binds.push(shopId)
  }
  if (customerId) {
    where.push('chat_conversations.customer_id = ?')
    binds.push(customerId)
  }
  if (q) {
    where.push(`(
      LOWER(chat_conversations.customer_name) LIKE ? OR LOWER(chat_conversations.customer_id) LIKE ? OR LOWER(chat_conversations.shop_display_name) LIKE ?
      OR LOWER(chat_conversations.platform_conversation_id) LIKE ? OR LOWER(chat_conversations.last_message_text) LIKE ?
      OR EXISTS (
        SELECT 1 FROM chat_messages
        WHERE chat_messages.conversation_id = chat_conversations.id
          AND ${VISIBLE_CHAT_MESSAGE_WHERE_SQL}
          AND (LOWER(text) LIKE ? OR LOWER(order_id) LIKE ? OR LOWER(attachments) LIKE ?)
      )
    )`)
    binds.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`)
  }
  binds.push(limit)
  const sql = `
    SELECT chat_conversations.*,
      ${SHOP_SYNC_STATE_SELECT_SQL},
      0 AS message_count,
      COALESCE(NULLIF(chat_conversations.last_message_at, ''), '') AS effective_last_message_at,
      COALESCE(NULLIF(chat_conversations.last_message_text, ''), '') AS effective_last_message_text
    FROM chat_conversations
    ${SHOP_SYNC_STATE_JOIN_SQL}
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY chat_conversations.last_message_at DESC
    LIMIT ?
  `
  const result = await env.DB.prepare(sql).bind(...binds).all()
  const rows = await fillMissingCustomerNames(env, result.results || [])
  return rows.map(row => rowToConversation({
    ...row,
    last_message_text: row.effective_last_message_text || row.last_message_text,
    last_message_at: row.effective_last_message_at || row.last_message_at
  }, env))
}

export async function findStoredMessageByDedupe(env, input = {}) {
  await ensureChatCoreTables(env)
  const message = normalizeChatMessage(input)
  if (!env?.DB) {
    const rows = memoryStore(env).messages
    if (message.platform_message_id) {
      const found = rows.find(item => item.channel === message.channel && item.shop_id === message.shop_id && item.platform_message_id === message.platform_message_id)
      if (found) return found
    }
    if (message.client_temp_id) {
      const found = rows.find(item => item.channel === message.channel && item.shop_id === message.shop_id && item.client_temp_id === message.client_temp_id)
      if (found) return found
    }
    return rows.find(item => item.id === message.id) || null
  }
  if (message.platform_message_id) {
    const row = await env.DB.prepare(`
      SELECT * FROM chat_messages
      WHERE channel = ? AND shop_id = ? AND platform_message_id = ?
      ORDER BY CASE WHEN status = 'sent' THEN 0 ELSE 1 END,
               CASE WHEN client_temp_id != '' THEN 0 ELSE 1 END,
               updated_at DESC
      LIMIT 1
    `).bind(message.channel, message.shop_id, message.platform_message_id).first()
    if (row) return rowToMessage(row)
  }
  if (message.client_temp_id) {
    const row = await env.DB.prepare(`
      SELECT * FROM chat_messages
      WHERE channel = ? AND shop_id = ? AND client_temp_id = ?
      LIMIT 1
    `).bind(message.channel, message.shop_id, message.client_temp_id).first()
    if (row) return rowToMessage(row)
  }
  const row = await env.DB.prepare('SELECT * FROM chat_messages WHERE id = ? LIMIT 1').bind(message.id).first()
  return row ? rowToMessage(row) : null
}

export async function insertStoredMessage(env, input = {}) {
  await ensureChatCoreTables(env)
  const message = normalizeChatMessage(input)
  if (!env?.DB) {
    const store = memoryStore(env)
    const index = store.messages.findIndex(item => item.id === message.id)
    if (index >= 0) store.messages[index] = message
    else store.messages.push(message)
    return message
  }
  await env.DB.prepare(`
    INSERT INTO chat_messages
      (id, channel, shop_id, conversation_id, customer_id, sender_type, sender_name, text, attachments,
       status, platform_message_id, client_temp_id, reply_to_message_id, order_id, product_ids,
       created_at, updated_at, source, raw_payload_ref, error_code, error_message)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    message.id,
    message.channel,
    message.shop_id,
    message.conversation_id,
    message.customer_id,
    message.sender_type,
    message.sender_name,
    message.text,
    safeJsonStringify(message.attachments, '[]'),
    message.status,
    message.platform_message_id,
    message.client_temp_id,
    message.reply_to_message_id,
    message.order_id,
    safeJsonStringify(message.product_ids, '[]'),
    message.created_at,
    message.updated_at,
    message.source,
    message.raw_payload_ref,
    message.error_code,
    message.error_message
  ).run()
  return message
}

export async function updateStoredMessage(env, id, input = {}, options = {}) {
  await ensureChatCoreTables(env)
  const existing = options.existing || await getMessageById(env, id)
  const message = normalizeChatMessage({ ...existing, ...input, id })
  if (!env?.DB) {
    const store = memoryStore(env)
    const index = store.messages.findIndex(item => item.id === id)
    if (index >= 0) store.messages[index] = message
    else store.messages.push(message)
    return message
  }
  await env.DB.prepare(`
    UPDATE chat_messages SET
      channel = ?, shop_id = ?, conversation_id = ?, customer_id = ?, sender_type = ?, sender_name = ?,
      text = ?, attachments = ?, status = ?, platform_message_id = ?, client_temp_id = ?,
      reply_to_message_id = ?, order_id = ?, product_ids = ?, created_at = ?, updated_at = ?,
      source = ?, raw_payload_ref = ?, error_code = ?, error_message = ?
    WHERE id = ?
  `).bind(
    message.channel,
    message.shop_id,
    message.conversation_id,
    message.customer_id,
    message.sender_type,
    message.sender_name,
    message.text,
    safeJsonStringify(normalizeAttachments(message.attachments), '[]'),
    message.status,
    message.platform_message_id,
    message.client_temp_id,
    message.reply_to_message_id,
    message.order_id,
    safeJsonStringify(normalizeStringArray(message.product_ids), '[]'),
    message.created_at,
    message.updated_at,
    message.source,
    message.raw_payload_ref,
    message.error_code,
    message.error_message,
    id
  ).run()
  return message
}

export async function getMessageById(env, id) {
  await ensureChatCoreTables(env)
  const target = cleanText(id)
  if (!target) return null
  if (!env?.DB) return memoryStore(env).messages.find(item => item.id === target) || null
  const row = await env.DB.prepare('SELECT * FROM chat_messages WHERE id = ? LIMIT 1').bind(target).first()
  return row ? rowToMessage(row) : null
}

export async function listMessagesByConversation(env, conversationId, options = {}) {
  await ensureChatCoreTables(env)
  const id = cleanText(conversationId)
  const limit = Math.min(Math.max(Number(options.limit || 100) || 100, 1), 300)
  if (!id) return []
  if (!env?.DB) {
    return compactLegacyZaloBrowserAliases(memoryStore(env).messages
      .filter(item => item.conversation_id === id)
      .filter(isVisibleReadModelMessage)
      .sort(compareMessagesChronologically))
      .slice(-limit)
  }
  const queryLimit = Math.min(Math.max(limit * 4, limit), 1000)
  // Read the newest window first so policy checks use the real latest turn on long conversations.
  const result = await env.DB.prepare(`
    SELECT * FROM chat_messages
    WHERE conversation_id = ?
      AND ${VISIBLE_CHAT_MESSAGE_WHERE_SQL}
    ORDER BY unixepoch(created_at) DESC, created_at DESC, id DESC
    LIMIT ?
  `).bind(id, queryLimit).all()
  return compactLegacyZaloBrowserAliases((result.results || [])
    .map(rowToMessage)
    .sort(compareMessagesChronologically))
    .slice(-limit)
}

async function countVisibleMessages(env, conversationId) {
  const id = cleanText(conversationId)
  if (!id) return 0
  if (!env?.DB) {
    return memoryStore(env).messages
      .filter(item => item.conversation_id === id)
      .filter(isVisibleReadModelMessage).length
  }
  const row = await env.DB.prepare(`
    SELECT COUNT(1) AS message_count
    FROM chat_messages
    WHERE conversation_id = ?
      AND ${VISIBLE_CHAT_MESSAGE_WHERE_SQL}
  `).bind(id).first()
  return Math.max(Number(row?.message_count || 0) || 0, 0)
}

export async function getConversationSyncDiagnostic(env, conversationId) {
  const conversation = await getConversationById(env, conversationId)
  if (!conversation) return null
  const messageCount = await countVisibleMessages(env, conversation.id)
  const diagnosticConversation = { ...conversation, message_count: messageCount }
  return {
    conversation_id: conversation.id,
    sync_health: diagnosticConversation.sync_health || computeSyncHealth(diagnosticConversation),
    diagnostic: diagnoseCapabilityIssue(env, diagnosticConversation),
    capability: resolveChatCapability(env, diagnosticConversation),
    message_count: messageCount,
    message_history_status: conversation.message_history_status,
    sync_health_reason: conversation.sync_health_reason,
    last_synced_at: conversation.last_synced_at,
    last_error_code: conversation.last_error_code,
    last_error_message: conversation.last_error_message
  }
}

export async function markConversationRead(env, conversationId) {
  const conversation = await getConversationById(env, conversationId)
  if (!conversation) return null
  return saveConversation(env, {
    ...conversation,
    unread_count: 0,
    updated_at: nowIso()
  })
}

export async function touchConversationFromMessage(env, messageInput = {}, options = {}) {
  const message = normalizeChatMessage(messageInput)
  const current = options.conversation || await getConversationById(env, message.conversation_id)
  const base = current || normalizeChatConversation({
    id: message.conversation_id,
    channel: message.channel,
    shop_id: message.shop_id,
    customer_id: message.customer_id,
    platform_conversation_id: message.conversation_id,
    status: 'open'
  })
  const unreadDelta = options.incrementUnread !== false && message.sender_type === 'customer' && message.status !== 'deleted' ? 1 : 0
  const rawTs = cleanText(message.created_at || message.timestamp)
  const messageTime = parseTimestampSafe(rawTs)
  const currentLastTime = parseTimestampSafe(base.last_message_at)
  const visibleMessage = isVisibleReadModelMessage(message)
  const updatesLastMessage = visibleMessage && (!cleanText(base.last_message_at) || !Number.isFinite(currentLastTime) || (Number.isFinite(messageTime) && messageTime >= currentLastTime))
  return saveConversation(env, {
    ...base,
    last_message_text: updatesLastMessage
      ? (message.text || (message.attachments?.length ? 'Đã gửi tệp đính kèm' : base.last_message_text))
      : base.last_message_text,
    last_message_at: updatesLastMessage ? rawTs : base.last_message_at,
    last_message_timestamp: updatesLastMessage ? rawTs : base.last_message_timestamp,
    unread_count: Math.max(Number(base.unread_count || 0) + unreadDelta, 0),
    updated_at: nowIso()
  })
}
