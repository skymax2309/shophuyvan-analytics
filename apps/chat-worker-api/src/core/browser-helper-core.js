import {
  findStoredMessageByDedupe,
  getConversationByPlatform,
  listMessagesByConversation,
  listConversations,
  getChatSettings,
  saveChatSyncState,
  saveConversation,
  updateStoredMessage
} from './conversation-core.js'
import { cleanText, normalizeChatMessage, nowIso, parseTimestampSafe } from './message-normalize.js'
import { mergeMessageIntoStore } from './message-merge.js'
import { notifyNewChatMessages } from './push-notification-core.js'

function compactKey(value, fallback = 'unknown') {
  const text = cleanText(value).toLowerCase()
  const normalized = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
  return (normalized || fallback).slice(0, 96)
}

function stableHash(value) {
  let hash = 0
  const text = cleanText(value)
  for (let index = 0; index < text.length; index += 1) {
    hash = ((hash << 5) - hash + text.charCodeAt(index)) | 0
  }
  return Math.abs(hash).toString(36)
}

export function browserHelperConversationId(channel, shop, platformConversationId) {
  return `conv_${compactKey(channel)}_${compactKey(shop)}_${compactKey(platformConversationId)}`
}

export function browserHelperMessageId(channel, shop, conversationId, message = {}) {
  const platformMessageId = cleanText(message.platform_message_id || message.message_id)
  const stableContent = cleanText(message.content || message.text || message.body)
    || cleanText(message.mimetype || message.mime_type || message.mediaKey || message.media_key || firstMediaText(message, ['mimetype', 'mime_type', 'mediaKey', 'media_key']))
  const stable = platformMessageId || stableHash(`${conversationId}|${message.sender_type}|${stableContent}|${message.sent_at}`)
  return `msg_${compactKey(channel)}_${compactKey(shop)}_${compactKey(stable)}`
}

function senderType(value) {
  const text = cleanText(value).toLowerCase()
  if (['buyer', 'customer', 'client', 'user'].includes(text)) return 'customer'
  if (['seller', 'shop', 'operator', 'admin'].includes(text)) return 'shop'
  if (text === 'ai') return 'ai'
  return 'system'
}

function normalizedKeyword(value) {
  return cleanText(value)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
}

function normalizedPhrase(value) {
  return normalizedKeyword(value)
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function isTiktokPreviewSource(message = {}) {
  const source = cleanText(message.raw_payload?.source || message.raw_source || message.source_type || message.source).toLowerCase()
  return source === 'tiktok_preview_row' || source.includes('tiktok_preview')
}

function stripTrailingPhrase(text, phraseWords = []) {
  const words = cleanText(text).split(/\s+/).filter(Boolean)
  if (!words.length || phraseWords.length > words.length) return cleanText(text)
  const tail = words.slice(-phraseWords.length).map(word => normalizedPhrase(word))
  if (!phraseWords.every((word, index) => tail[index] === word)) return cleanText(text)
  return words.slice(0, -phraseWords.length).join(' ').trim()
}

function cleanBrowserHelperMessageText(channel, message = {}) {
  let text = cleanText(message.content || message.text || message.body)
  if (channel !== 'tiktok') return text
  for (const phrase of [
    ['truoc', 'khi', 'mua'],
    ['before', 'purchase'],
    ['kho', 'van']
  ]) {
    text = stripTrailingPhrase(text, phrase)
  }
  const normalized = normalizedPhrase(text)
  if (['truoc khi mua', 'before purchase'].includes(normalized)) return ''
  return cleanText(text)
}

function identityMatchesText(text, names = []) {
  const normalized = normalizedPhrase(text)
  if (!normalized) return false
  return names
    .map(name => normalizedPhrase(name))
    .filter(Boolean)
    .some(name => normalized === name)
}

function isTiktokShopServiceText(text) {
  const body = normalizedPhrase(text)
  if (!body) return false
  if (body.startsWith('da shop')) return true
  return [
    'ben shop',
    'shop huy van',
    'cam on ban da xac nhan',
    'cam on ban da dat hang',
    'hay xac nhan dia chi',
    'id don hang',
    'trang thai da',
    'da gui tep dinh kem',
    'san pham ban ca bo',
    'ban ca bo la',
    'ban rieng tung mon',
    'day va voi ban rieng',
    'noi dung da luu',
    'can gui tay',
    'ben minh'
  ].some(marker => body.includes(marker))
}

function shouldSkipBrowserHelperMessage(channel, message = {}, cleanedText = '') {
  if (channel !== 'tiktok' || !isTiktokPreviewSource(message)) return false
  const hasAttachments = mediaItems(message).length > 0
  if (!cleanedText && !hasAttachments) return true
  if (identityMatchesText(cleanedText, [
    message.buyer_name,
    message.customer_name,
    message.sender_name,
    message.raw_payload?.buyer_line
  ])) return true
  return false
}

function prepareBrowserHelperMessage(channel, message = {}) {
  const text = cleanBrowserHelperMessageText(channel, message)
  if (shouldSkipBrowserHelperMessage(channel, message, text)) return null
  return {
    ...message,
    content: text,
    text
  }
}

function inferBrowserSenderType(channel, message = {}, cleanedText = '') {
  const base = senderType(message.sender_type)
  const body = normalizedPhrase(cleanedText || message.content || message.text)
  if (channel !== 'tiktok') return base
  if (!body) return base
  if (
    body.includes('da het thoi gian cho cuoc tro chuyen') ||
    body.includes('hien thi doan chat da dong') ||
    body.includes('khach lau khong mua')
  ) return 'system'
  if (isTiktokShopServiceText(body)) return 'shop'
  return base
}

function latestMessage(messages = []) {
  return [...messages]
    .sort((a, b) => cleanText(a.sent_at || a.created_at).localeCompare(cleanText(b.sent_at || b.created_at)))
    .pop() || {}
}

function conversationCustomerName(conversation = {}, last = {}) {
  return cleanText(
    conversation.customer_name ||
    conversation.buyer_name ||
    conversation.sender_name ||
    last.customer_name ||
    last.buyer_name ||
    (senderType(last.sender_type) === 'customer' ? last.sender_name : '')
  )
}

function customerNameFromMessages(messages = []) {
  for (const message of messages) {
    const type = senderType(message.sender_type)
    const name = cleanText(message.customer_name || message.buyer_name || (type === 'customer' ? message.sender_name : ''))
    if (name) return name
  }
  return ''
}

function mediaItems(message = {}) {
  return Array.isArray(message.media_items)
    ? message.media_items
    : (Array.isArray(message.attachments) ? message.attachments : [])
}

function firstMediaText(message = {}, keys = []) {
  for (const item of mediaItems(message)) {
    if (!item || typeof item !== 'object') continue
    for (const key of keys) {
      const value = cleanText(item[key])
      if (value) return value
    }
  }
  return ''
}

function messageOrderId(message = {}) {
  const direct = cleanText(message.order_id || message.order_sn || firstMediaText(message, ['order_id', 'order_sn', 'platform_order_id']))
  if (direct) return direct
  const body = cleanText(message.content || message.text)
  const match = body.match(/(?:đơn\s*hàng|don\s*hang|mã\s*đơn|ma\s*don|order)\s*[:#-]?\s*([A-Z0-9-]{8,})/iu)
  return cleanText(match?.[1])
}

function messageProductIds(message = {}) {
  const ids = []
  for (const value of [
    message.product_id,
    message.platform_product_id,
    message.platform_item_id,
    message.item_id,
    firstMediaText(message, ['product_id', 'platform_product_id', 'platform_item_id', 'item_id'])
  ]) {
    const text = cleanText(value)
    if (text && !ids.includes(text)) ids.push(text)
  }
  return ids
}

function isBrowserReadbackSource(message = {}) {
  const source = cleanText(message.source).toLowerCase()
  return source === 'local_browser' || source === 'browser_helper' || source.includes('browser_helper')
}

function isTrustedSentShopMessage(message = {}) {
  if (message.sender_type !== 'shop' || message.status !== 'sent') return false
  const source = cleanText(message.source).toLowerCase()
  const platformMessageId = cleanText(message.platform_message_id)
  return source === 'ai_auto_reply'
    || source === 'manual'
    || source === 'local_helper_confirmed'
    || Boolean(message.client_temp_id)
    || platformMessageId.startsWith('automation-send')
}

function sameCanonicalText(left = '', right = '') {
  const leftText = normalizedPhrase(left)
  const rightText = normalizedPhrase(right)
  return Boolean(leftText && rightText && leftText === rightText)
}

function timestampsClose(left = '', right = '', windowMinutes = 120) {
  const leftMs = parseTimestampSafe(left)
  const rightMs = parseTimestampSafe(right)
  if (!Number.isFinite(leftMs) || !Number.isFinite(rightMs)) return false
  return Math.abs(leftMs - rightMs) <= windowMinutes * 60 * 1000
}

function isRecentTiktokShopReadbackDuplicate(existing = {}, incoming = {}) {
  if (incoming.channel !== 'tiktok' || incoming.sender_type !== 'shop') return false
  if (!isBrowserReadbackSource(incoming)) return false
  if (!isTrustedSentShopMessage(existing)) return false
  if (!sameCanonicalText(existing.text, incoming.text)) return false
  return timestampsClose(existing.created_at, incoming.created_at)
}

async function findRecentTiktokShopReadbackDuplicate(env, message = {}) {
  if (!message.conversation_id) return null
  const recent = await listMessagesByConversation(env, message.conversation_id, { limit: 80 }).catch(() => [])
  return [...recent].reverse().find(existing => isRecentTiktokShopReadbackDuplicate(existing, message)) || null
}

function browserHelperSendCapability(channel = '') {
  return cleanText(channel).toLowerCase() === 'tiktok' ? 'bridge' : 'manual_only'
}

export async function pushBrowserHelperPayload(env, body = {}, options = {}) {
  const channel = cleanText(body.channel || body.platform).toLowerCase()
  const shop = cleanText(body.shop_id || body.shop)
  const conversations = Array.isArray(body.conversations) ? body.conversations : []
  const stamp = nowIso()
  const importedShopChatMode = cleanText(body.shop_chat_mode)
  const importedSendCapability = cleanText(body.send_capability)
  const importedSyncCapability = cleanText(body.sync_capability)
  if (!channel || !shop) {
    return { ok: false, status: 400, error_code: 'channel_shop_required', error_message: 'Thiếu kênh hoặc shop.' }
  }
  if (channel === 'whatsapp') {
    return { ok: false, status: 410, error_code: 'channel_retired', error_message: 'Kênh này đã ngừng vận hành; dữ liệu cũ chỉ được giữ để tra cứu.' }
  }
  if (body.dry_run === true) {
    return {
      ok: true,
      dry_run: true,
      accepted_conversations: conversations.length,
      accepted_messages: conversations.reduce((sum, item) => sum + (Array.isArray(item.messages) ? item.messages.length : 0), 0),
      saved_messages: 0,
      skipped_duplicates: 0,
      conversations_touched: 0,
      new_messages: []
    }
  }

  let savedMessages = 0
  let skippedDuplicates = 0
  let pulledMessages = 0
  let conversationsTouched = 0
  const newMessages = []

  for (const conversation of conversations) {
    const platformConversationId = cleanText(conversation.platform_conversation_id || conversation.conversation_id)
    if (!platformConversationId) continue
    const messages = Array.isArray(conversation.messages) ? conversation.messages : []
    const preparedMessages = messages
      .map(message => prepareBrowserHelperMessage(channel, message))
      .filter(Boolean)
    pulledMessages += messages.length
    conversationsTouched += 1
    const last = latestMessage(preparedMessages)
    const existingConversation = await getConversationByPlatform(env, {
      channel,
      shop_id: shop,
      platform_conversation_id: platformConversationId
    }).catch(() => null)
    const convId = existingConversation?.id || browserHelperConversationId(channel, shop, platformConversationId)
    await saveConversation(env, {
      ...(existingConversation || {}),
      id: convId,
      channel,
      shop_id: shop,
      platform_conversation_id: platformConversationId,
      customer_id: cleanText(conversation.customer_id || last.customer_id || last.buyer_id || last.sender_id),
      customer_name: conversationCustomerName(conversation, last) || customerNameFromMessages(preparedMessages) || customerNameFromMessages(messages),
      last_message_text: cleanText(last.content || last.text) || cleanText(conversation.last_message_text || conversation.last_message) || existingConversation?.last_message_text,
      last_message_at: cleanText(last.sent_at || last.created_at) || cleanText(conversation.last_message_at) || existingConversation?.last_message_at || stamp,
      status: 'open',
      shop_chat_mode: importedShopChatMode || 'browser_helper',
      send_capability: importedSendCapability || browserHelperSendCapability(channel),
      sync_capability: importedSyncCapability || 'browser_helper',
      last_synced_at: stamp,
      last_success_at: stamp,
      sync_cursor: cleanText(conversation.sync_cursor || body.sync_cursor || last.platform_message_id || last.message_id || last.sent_at),
      pulled_conversations: 1,
      pulled_messages: messages.length,
      updated_at: stamp
    })

    for (const message of preparedMessages) {
      const messageText = cleanText(message.content || message.text)
      const inferredSenderType = inferBrowserSenderType(channel, message, messageText)
      const normalized = normalizeChatMessage({
        id: browserHelperMessageId(channel, shop, convId, message),
        channel,
        shop_id: shop,
        conversation_id: convId,
        customer_id: cleanText(message.customer_id || message.buyer_id || message.sender_id),
        sender_type: inferredSenderType,
        sender_name: inferredSenderType === 'shop'
          ? (cleanText(message.sender_name) || shop)
          : (inferredSenderType === 'system' ? 'Hệ thống TikTok' : cleanText(message.sender_name || message.buyer_name)),
        text: messageText,
        attachments: message.attachments || message.media_items || [],
        status: cleanText(message.status || message.delivery_status) || (inferredSenderType === 'shop' && cleanText(message.platform_message_id || message.message_id) ? 'sent' : 'synced'),
        platform_message_id: cleanText(message.platform_message_id || message.message_id),
        client_temp_id: cleanText(message.client_temp_id),
        order_id: messageOrderId(message),
        product_ids: messageProductIds(message),
        created_at: cleanText(message.sent_at || message.created_at) || stamp,
        updated_at: stamp,
        source: cleanText(body.connector || options.source || 'local_browser')
      })
      if (!normalized.text && !normalized.attachments.length) continue
      const readbackDuplicate = await findRecentTiktokShopReadbackDuplicate(env, normalized)
      if (readbackDuplicate) {
        skippedDuplicates += 1
        continue
      }
      const existing = await findStoredMessageByDedupe(env, normalized)
      if (existing) {
        skippedDuplicates += 1
        await updateStoredMessage(env, existing.id, normalized)
      } else {
        const result = await mergeMessageIntoStore(env, normalized)
        savedMessages += 1
        newMessages.push(result.message)
      }
    }
  }

  await saveChatSyncState(env, {
    channel,
    shop_id: shop,
    last_synced_at: stamp,
    last_success_at: stamp,
    pulled_conversations: conversations.length,
    pulled_messages: pulledMessages,
    saved_messages: savedMessages,
    skipped_duplicates: skippedDuplicates,
    sync_cursor: cleanText(body.sync_cursor || conversations.at(-1)?.sync_cursor || newMessages.at(-1)?.platform_message_id || conversations.at(-1)?.messages?.at(-1)?.platform_message_id || conversations.at(-1)?.messages?.at(-1)?.message_id)
  })

  const pushResult = await notifyNewChatMessages(env, newMessages).catch(error => ({
    ok: false,
    error_code: 'chat_push_failed',
    error_message: error?.message || String(error)
  }))

  return {
    ok: true,
    status: 'ok',
    accepted_conversations: conversations.length,
    pulled_messages: pulledMessages,
    saved_messages: savedMessages,
    skipped_duplicates: skippedDuplicates,
    conversations_touched: conversationsTouched,
    new_messages: newMessages,
    push_notifications: pushResult
  }
}

function queueRow(row = {}) {
  return {
    message_id: cleanText(row.message_id || row.id),
    id: cleanText(row.message_id || row.id),
    channel: cleanText(row.channel),
    shop_id: cleanText(row.shop_id),
    conversation_id: cleanText(row.conversation_id),
    platform_conversation_id: cleanText(row.platform_conversation_id),
    customer_id: cleanText(row.customer_id),
    customer_name: cleanText(row.customer_name),
    text: cleanText(row.text),
    client_temp_id: cleanText(row.client_temp_id),
    created_at: cleanText(row.created_at),
    updated_at: cleanText(row.updated_at),
    status: cleanText(row.status || 'queued_for_browser_helper')
  }
}

export async function listBrowserHelperSendQueue(env, filters = {}) {
  const shopId = cleanText(filters.shop_id || filters.shop)
  const channel = cleanText(filters.channel || filters.platform).toLowerCase()
  const limit = Math.min(Math.max(Number(filters.limit || 20) || 20, 1), 50)
  if (env?.DB) {
    const where = [`m.status = 'queued_for_browser_helper'`, `c.shop_chat_mode = 'browser_helper'`]
    const binds = []
    if (channel) {
      where.push('m.channel = ?')
      binds.push(channel)
    }
    if (shopId) {
      where.push('m.shop_id = ?')
      binds.push(shopId)
    }
    binds.push(limit)
    const result = await env.DB.prepare(`
      SELECT m.id AS message_id, m.channel, m.shop_id, m.conversation_id, m.customer_id,
             m.text, m.client_temp_id, m.created_at, m.updated_at, m.status,
             c.platform_conversation_id, c.customer_name
      FROM chat_messages m
      JOIN chat_conversations c ON c.id = m.conversation_id
      WHERE ${where.join(' AND ')}
      ORDER BY m.created_at ASC
      LIMIT ?
    `).bind(...binds).all()
    return (result.results || []).map(queueRow)
  }

  const conversations = await listConversations(env, { shop_id: shopId, channel, limit: 200 }).catch(() => [])
  const rows = []
  for (const conversation of conversations || []) {
    if (conversation.shop_chat_mode !== 'browser_helper') continue
    const messages = await listMessagesByConversation(env, conversation.id).catch(() => [])
    for (const message of messages || []) {
      if (message.status !== 'queued_for_browser_helper') continue
      rows.push(queueRow({
        ...message,
        message_id: message.id,
        platform_conversation_id: conversation.platform_conversation_id,
        customer_name: conversation.customer_name
      }))
    }
  }
  return rows
    .sort((a, b) => cleanText(a.created_at).localeCompare(cleanText(b.created_at)))
    .slice(0, limit)
}

export async function listBrowserHelperPollTargets(env, filters = {}) {
  const shopId = cleanText(filters.shop_id || filters.shop)
  const channel = cleanText(filters.channel || filters.platform).toLowerCase()
  const rows = await listConversations(env, { shop_id: shopId, channel, limit: 200 }).catch(() => [])
  const staleBefore = Date.now() - await getBrowserHelperPollInterval(env)
  return (rows || [])
    .filter(row => row.sync_capability === 'browser_helper')
    .filter(row => !row.last_synced_at || Date.parse(row.last_synced_at) < staleBefore)
    .map(row => ({
      conversation_id: row.id,
      platform_conversation_id: row.platform_conversation_id,
      customer_id: row.customer_id,
      channel: row.channel,
      shop_id: row.shop_id,
      last_synced_at: row.last_synced_at || '',
      last_message_at: row.last_message_at || ''
    }))
}

// Đọc thời gian polling của browser helper từ settings để TikTok/no-API không bị trễ cứng 3 phút.
export async function getBrowserHelperPollInterval(env) {
  const settings = await getChatSettings(env).catch(() => ({}))
  const seconds = Number(settings.browser_helper_poll_seconds || settings.poll_interval_seconds || 45) || 45
  return Math.min(Math.max(seconds, 30), 300) * 1000
}
