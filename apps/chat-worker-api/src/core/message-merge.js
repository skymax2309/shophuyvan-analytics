import { normalizeChatMessage, nowIso } from './message-normalize.js'
import {
  findStoredMessageByDedupe,
  insertStoredMessage,
  touchConversationFromMessage,
  updateStoredMessage
} from './conversation-core.js'
import { forwardCustomerContactFromChatMessage } from './customer-contact-bridge-core.js'

export function messageDedupeKey(input = {}) {
  const message = normalizeChatMessage(input)
  if (message.platform_message_id) return `platform:${message.channel}:${message.shop_id}:${message.platform_message_id}`
  if (message.client_temp_id) return `client:${message.channel}:${message.shop_id}:${message.client_temp_id}`
  return `id:${message.id}`
}

function mergeMessageFields(existing = {}, incoming = {}) {
  const next = normalizeChatMessage({
    ...existing,
    ...incoming,
    id: existing.id || incoming.id,
    platform_message_id: incoming.platform_message_id || existing.platform_message_id,
    client_temp_id: incoming.client_temp_id || existing.client_temp_id,
    created_at: existing.created_at || incoming.created_at,
    updated_at: nowIso()
  })
  // Readback từ sàn xác nhận lại tin đã gửi, không hạ trạng thái live send đang sent.
  if (existing.status === 'sent' && ['sending', 'synced'].includes(incoming.status)) {
    next.status = 'sent'
    next.shop_id = existing.shop_id || incoming.shop_id
    next.conversation_id = existing.conversation_id || incoming.conversation_id
    next.client_temp_id = existing.client_temp_id || incoming.client_temp_id
  }
  if (existing.status === 'failed' && incoming.status === 'sending') next.status = 'failed'
  return next
}

function comparableMessageSignature(input = {}) {
  const message = normalizeChatMessage(input)
  return JSON.stringify({
    id: message.id,
    channel: message.channel,
    shop_id: message.shop_id,
    conversation_id: message.conversation_id,
    customer_id: message.customer_id,
    sender_type: message.sender_type,
    sender_name: message.sender_name,
    text: message.text,
    attachments: message.attachments,
    status: message.status,
    platform_message_id: message.platform_message_id,
    client_temp_id: message.client_temp_id,
    reply_to_message_id: message.reply_to_message_id,
    order_id: message.order_id,
    product_ids: message.product_ids,
    created_at: message.created_at,
    source: message.source,
    raw_payload_ref: message.raw_payload_ref,
    error_code: message.error_code,
    error_message: message.error_message
  })
}

export function mergeMessageList(existingMessages = [], incomingMessages = []) {
  const byKey = new Map()
  const ordered = []
  for (const raw of existingMessages) {
    const message = normalizeChatMessage(raw)
    const key = messageDedupeKey(message)
    byKey.set(key, message)
    ordered.push(message)
  }
  for (const raw of incomingMessages) {
    const incoming = normalizeChatMessage(raw)
    const platformKey = incoming.platform_message_id ? `platform:${incoming.channel}:${incoming.shop_id}:${incoming.platform_message_id}` : ''
    const clientKey = incoming.client_temp_id ? `client:${incoming.channel}:${incoming.shop_id}:${incoming.client_temp_id}` : ''
    const existing = (platformKey && byKey.get(platformKey)) || (clientKey && byKey.get(clientKey))
    if (existing) {
      const merged = mergeMessageFields(existing, incoming)
      const index = ordered.findIndex(item => item.id === existing.id)
      if (index >= 0) ordered[index] = merged
      if (platformKey) byKey.set(platformKey, merged)
      if (clientKey) byKey.set(clientKey, merged)
    } else {
      ordered.push(incoming)
      byKey.set(messageDedupeKey(incoming), incoming)
    }
  }
  return ordered.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || String(a.id).localeCompare(String(b.id)))
}

export async function mergeMessageIntoStore(env, input = {}, options = {}) {
  const incoming = normalizeChatMessage(input)
  const existing = await findStoredMessageByDedupe(env, incoming)
  let message
  let action

  if (existing) {
    const merged = mergeMessageFields(existing, incoming)
    if (comparableMessageSignature(existing) === comparableMessageSignature(merged)) {
      return {
        action: 'unchanged',
        message: existing,
        conversation: options.conversation || null
      }
    }
    message = await updateStoredMessage(env, existing.id, merged, { existing })
    action = 'merged'
  } else {
    message = await insertStoredMessage(env, incoming)
    action = 'created'
  }

  // Chỉ mutation thật mới chạm conversation/read-model. Polling readback trùng hoàn toàn
  // không được tạo write amplification hoặc làm mới updated_at.
  const conversation = await touchConversationFromMessage(env, message, {
    ...options,
    incrementUnread: !existing
  })
  await forwardCustomerContactFromChatMessage(env, message).catch(() => null)
  return {
    action,
    message,
    conversation
  }
}
