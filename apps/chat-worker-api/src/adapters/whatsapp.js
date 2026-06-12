import { cleanText, nowIso } from '../core/message-normalize.js'

export function getCapabilities() {
  return { channel: 'whatsapp', send_message: false, mode: 'browser_helper_required' }
}

export async function listConversations() {
  return { ok: false, error_code: 'browser_helper_required', error_message: 'WhatsApp dùng local browser helper, không sync bằng Worker API.' }
}

export async function listMessages() {
  return { ok: false, error_code: 'browser_helper_required', error_message: 'WhatsApp dùng local browser helper, không đọc tin bằng Worker API.' }
}

export async function sendMessage() {
  return { ok: false, error_code: 'browser_helper_required', error_message: 'WhatsApp dùng local browser helper; tin cần được sidecar gửi và readback platform_message_id.' }
}

function firstText(...values) {
  for (const value of values) {
    const text = cleanText(value)
    if (text) return text
  }
  return ''
}

function isoFromUnix(value) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric) || numeric <= 0) return ''
  const millis = numeric > 1_000_000_000_000 ? numeric : numeric * 1000
  const date = new Date(millis)
  return Number.isNaN(date.getTime()) ? '' : date.toISOString()
}

function normalizeAttachments(raw = {}) {
  if (Array.isArray(raw.attachments) && raw.attachments.length) return raw.attachments
  if (Array.isArray(raw.media_items) && raw.media_items.length) return raw.media_items
  const mimeType = firstText(raw.mimetype, raw._data?.mimetype, raw.media?.mimetype)
  const mediaKey = firstText(raw.mediaKey, raw._data?.mediaKey, raw.media?.mediaKey)
  const mediaUrl = firstText(raw.media_url, raw.url, raw._data?.deprecatedMms3Url, raw._data?.directPath)
  if (!mimeType && !mediaKey && !mediaUrl) return []
  return [{
    type: mimeType || 'media',
    mime_type: mimeType,
    media_key: mediaKey,
    url: mediaUrl
  }]
}

export function normalizeMessage(raw = {}) {
  const customerId = firstText(
    raw.customer_id,
    raw.phone_number,
    raw.jid,
    raw.remoteJid,
    raw.chat_id,
    raw._data?.from,
    raw._data?.chatId?.user
  )
  const customerName = firstText(
    raw.customer_name,
    raw.contact_name,
    raw.push_name,
    raw.notify_name,
    raw._data?.notifyName
  )
  const platformConversationId = firstText(
    raw.platform_conversation_id,
    raw.chat_id,
    raw.remoteJid,
    raw.jid,
    raw._data?.chatId?._serialized,
    raw._data?.chatId?.user
  )
  const platformMessageId = firstText(
    raw.platform_message_id,
    raw.message_id,
    raw.id,
    raw._data?.id?.id,
    raw._data?.id?._serialized
  )
  const text = firstText(raw.text, raw.content, raw.body, raw._data?.body, raw.caption)
  const sentAt = firstText(
    raw.sent_at,
    raw.created_at,
    isoFromUnix(raw.timestamp),
    isoFromUnix(raw._data?.t),
    isoFromUnix(raw._data?.timestamp)
  ) || nowIso()

  return {
    ...raw,
    channel: 'whatsapp',
    source: raw.source || 'whatsapp_browser_helper',
    customer_id: customerId,
    customer_name: customerName,
    sender_name: firstText(raw.sender_name, customerName, raw.fromMe === true ? 'Shop' : ''),
    platform_conversation_id: platformConversationId,
    platform_message_id: platformMessageId,
    text,
    content: text,
    sent_at: sentAt,
    created_at: sentAt,
    sender_type: raw.fromMe === true ? 'shop' : firstText(raw.sender_type, 'customer'),
    attachments: normalizeAttachments(raw)
  }
}

export async function fetchAttachments() {
  return { ok: false, error_code: 'adapter_not_implemented', error_message: 'WhatsApp attachment adapter chưa được triển khai.' }
}
