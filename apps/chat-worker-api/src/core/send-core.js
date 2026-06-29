import { normalizeChatConversation, normalizeChatMessage, newChatId, nowIso, cleanText } from './message-normalize.js'
import { canSendLive, isRetiredChatChannel, resolveChatCapability, unavailableSendState } from './capability-core.js'
import { getConversationById, getConversationByPlatform, saveConversation } from './conversation-core.js'
import { mergeMessageIntoStore } from './message-merge.js'
import * as shopeeAdapter from '../adapters/shopee.js'
import * as lazadaAdapter from '../adapters/lazada.js'
import * as tiktokAdapter from '../adapters/tiktok.js'
import * as facebookAdapter from '../adapters/facebook.js'
import * as zaloAdapter from '../adapters/zalo.js'
import { evaluateOutboundMessagePolicy } from './ai-policy-core.js'
import {
  claimAiSuggestionAutoSend,
  markAiSuggestionAutoSendFailed,
  markAiSuggestionAutoSent
} from './ai-auto-send-core.js'
import { recordAiDeliveryAudit } from './ai-knowledge-core.js'

const CHANNEL_ADAPTERS = {
  shopee: shopeeAdapter,
  lazada: lazadaAdapter,
  tiktok: tiktokAdapter,
  facebook: facebookAdapter,
  zalo: zaloAdapter
}

export function adapterForChannel(channel) {
  return CHANNEL_ADAPTERS[cleanText(channel).toLowerCase()] || null
}

async function resolveConversationForSend(env, input = {}) {
  const explicitId = cleanText(input.conversation_id || input.id)
  let conversation = explicitId ? await getConversationById(env, explicitId) : null
  if (!conversation) conversation = await getConversationByPlatform(env, input)
  if (conversation) return conversation

  const channel = cleanText(input.channel || input.platform).toLowerCase()
  const lazadaSession = cleanText(input.session_id || input.platform_conversation_id || (!/^(conv_|oms-order-|lazada-order-seed-)/.test(explicitId) ? explicitId : ''))
  const lazadaOrderId = cleanText(input.order_id || input.order_sn || input.platform_order_id || input.message?.order_id)
  if (channel === 'lazada' && !lazadaSession && !lazadaOrderId) {
    return {
      __send_error: true,
      ok: false,
      status: 'failed',
      error_code: 'buyer_session_mapping_missing',
      error_message: 'Đơn Lazada chưa map được session_id/conversation_id chính thức từ dữ liệu đồng bộ nên không tạo hội thoại rỗng.'
    }
  }

  const normalized = normalizeChatConversation({
    id: explicitId || (channel === 'lazada' && lazadaOrderId ? `lazada-order-seed-${lazadaOrderId}` : newChatId('conv')),
    channel: input.channel,
    shop_id: input.shop_id,
    shop_display_name: input.shop_display_name,
    customer_id: input.customer_id,
    customer_name: input.customer_name,
    platform_conversation_id: input.platform_conversation_id || lazadaSession || explicitId,
    status: 'open',
    ...resolveChatCapability(env, input)
  })
  return saveConversation(env, normalized)
}

function adapterFailureResult(errorCode, errorMessage) {
  return {
    ok: false,
    error_code: cleanText(errorCode || 'adapter_error'),
    error_message: cleanText(errorMessage || 'Adapter gửi tin lỗi.')
  }
}

function shouldAuditAiDelivery(input = {}) {
  const source = cleanText(input.source)
  return Boolean(cleanText(input.suggestion_id) && ['ai_auto_countdown', 'ai_auto_reply'].includes(source))
}

async function auditAiDelivery(env, input = {}, message = {}, result = 'failed') {
  if (!shouldAuditAiDelivery(input)) return null
  return recordAiDeliveryAudit(env, {
    action: 'auto_send',
    source: cleanText(input.source),
    actor: cleanText(input.source) === 'ai_auto_reply' ? 'backend_auto_reply' : 'ui_countdown',
    channel: cleanText(message.channel || input.channel),
    shop_id: cleanText(message.shop_id || input.shop_id),
    suggestion_id: cleanText(input.suggestion_id),
    conversation_id: cleanText(message.conversation_id || input.conversation_id),
    source_message_id: cleanText(message.id),
    answer_preview: cleanText(message.text || input.text),
    send_result: result,
    delay_seconds: Math.max(Number(input.delay_seconds || 0) || 0, 0),
    auto_send_started_at: cleanText(input.auto_send_started_at),
    auto_send_finished_at: nowIso()
  }).catch(() => null)
}

async function sendViaAdapter(env, conversation, message, input = {}) {
  if (message.channel === 'internal') {
    return {
      ok: true,
      platform_message_id: message.platform_message_id || `internal_${message.id}`,
      raw: { mode: 'internal_only' }
    }
  }
  const adapter = adapterForChannel(message.channel)
  if (!adapter?.sendMessage) {
    return adapterFailureResult('adapter_not_implemented', `Kênh ${message.channel} chưa có adapter gửi tin.`)
  }
  return adapter.sendMessage(env, {
    conversation,
    message,
    text: message.text,
    attachments: message.attachments,
    client_temp_id: message.client_temp_id,
    raw_input: input
  })
}

export async function sendChatMessage(env, input = {}) {
  const outboundText = cleanText(input.text || input.content || input.message)
  if (outboundText) {
    const policy = await evaluateOutboundMessagePolicy(env, outboundText)
    if (policy.ok === false) return policy
  }
  let conversation = await resolveConversationForSend(env, input)
  if (conversation?.__send_error) return conversation
  const capability = resolveChatCapability(env, { ...conversation, ...input })
  if (shouldAuditAiDelivery(input)) {
    if (!canSendLive(capability)) {
      return {
        ok: false,
        status: 'failed',
        error_code: 'auto_send_capability_unavailable',
        error_message: 'Hội thoại không còn quyền gửi tự động thật.'
      }
    }
    const claim = await claimAiSuggestionAutoSend(env, input)
    if (!claim.ok) {
      return {
        ok: false,
        status: 'failed',
        error_code: cleanText(claim.error || 'auto_send_claim_failed'),
        error_message: 'Bản chờ gửi đã bị hủy, đã gửi, hoặc đang được phiên khác xử lý.'
      }
    }
  }
  const clientTempId = cleanText(input.client_temp_id) || newChatId('tmp')
  const sending = normalizeChatMessage({
    ...input,
    id: cleanText(input.id) || newChatId('msg'),
    channel: input.channel || conversation.channel,
    shop_id: input.shop_id || conversation.shop_id,
    conversation_id: conversation.id,
    customer_id: input.customer_id || conversation.customer_id,
    sender_type: 'shop',
    sender_name: input.sender_name || 'Shop',
    text: input.text || input.content || input.message,
    client_temp_id: clientTempId,
    status: 'sending',
    source: input.source || 'manual',
    created_at: input.created_at || nowIso(),
    updated_at: nowIso()
  })

  // Lưu outbound trước khi gọi sàn để frontend luôn có message shop ngay lập tức.
  const saved = await mergeMessageIntoStore(env, sending)

  if (isRetiredChatChannel(saved.message.channel)) {
    const retired = await mergeMessageIntoStore(env, {
      ...saved.message,
      status: 'failed',
      error_code: 'chat_channel_retired',
      error_message: 'Kenh chat nay da tat, he thong khong nhan gui hoac dong bo moi.',
      updated_at: nowIso()
    })
    await auditAiDelivery(env, input, retired.message, 'failed')
    return {
      ok: false,
      status: 'failed',
      saved_message: saved.message,
      message: retired.message,
      error_code: retired.message.error_code,
      error_message: retired.message.error_message,
      capability,
      adapter: {
        channel: saved.message.channel,
        ok: false
      }
    }
  }

  if (saved.message.channel !== 'internal' && !canSendLive(capability)) {
    const unavailable = unavailableSendState(capability)
    const pending = await mergeMessageIntoStore(env, {
      ...saved.message,
      status: unavailable.status,
      error_code: unavailable.error_code,
      error_message: unavailable.error_message,
      updated_at: nowIso()
    })
    await auditAiDelivery(env, input, pending.message, 'failed')
    return {
      ok: false,
      status: unavailable.status,
      saved_message: saved.message,
      message: pending.message,
      error_code: pending.message.error_code,
      error_message: pending.message.error_message,
      capability,
      adapter: {
        channel: saved.message.channel,
        ok: false
      }
    }
  }

  let adapterResult
  try {
    adapterResult = await sendViaAdapter(env, conversation, saved.message, input)
  } catch (error) {
    adapterResult = adapterFailureResult(error?.code || 'adapter_exception', error?.message || error)
  }

  const adapterPlatformMessageId = cleanText(adapterResult?.platform_message_id)
  if (adapterResult?.ok && shouldAuditAiDelivery(input) && !adapterPlatformMessageId) {
    adapterResult = adapterFailureResult(
      'platform_message_id_missing',
      'Sàn chưa trả mã tin nhắn thật nên Chat Core chưa xác nhận đã gửi.'
    )
  }

  if (adapterResult?.ok) {
    const platformConversationId = cleanText(
      adapterResult?.platform_conversation_id ||
      adapterResult?.session_id ||
      adapterResult?.raw?.platform_conversation_id ||
      adapterResult?.raw?.session_id
    )
    if (platformConversationId && cleanText(conversation.platform_conversation_id) !== platformConversationId) {
      conversation = await saveConversation(env, {
        ...conversation,
        platform_conversation_id: platformConversationId,
        updated_at: nowIso()
      })
    }
    const sent = await mergeMessageIntoStore(env, {
      ...saved.message,
      status: 'sent',
      platform_message_id: adapterPlatformMessageId || saved.message.platform_message_id,
      error_code: '',
      error_message: '',
      updated_at: nowIso()
    })
    const response = {
      ok: true,
      status: 'sent',
      saved_message: saved.message,
      message: sent.message,
      adapter: {
        channel: saved.message.channel,
        ok: true,
        platform_message_id: cleanText(adapterResult.platform_message_id)
      },
      capability
    }
    if (shouldAuditAiDelivery(input)) {
      await markAiSuggestionAutoSent(env, {
        suggestion_id: input.suggestion_id,
        final_message_sent: sent.message.text,
        platform_message_id: sent.message.platform_message_id,
        sent_by: input.source
      })
    }
    await auditAiDelivery(env, input, sent.message, 'sent')
    return response
  }

  const failed = await mergeMessageIntoStore(env, {
    ...saved.message,
    status: 'failed',
    error_code: cleanText(adapterResult?.error_code || adapterResult?.error || 'send_failed'),
    error_message: cleanText(adapterResult?.error_message || adapterResult?.message || 'Không gửi được tin nhắn qua adapter.'),
    updated_at: nowIso()
  })
  if (shouldAuditAiDelivery(input)) {
    await markAiSuggestionAutoSendFailed(env, {
      suggestion_id: input.suggestion_id,
      error_code: failed.message.error_code
    })
  }
  await auditAiDelivery(env, input, failed.message, 'failed')
  return {
    ok: false,
    status: 'failed',
    saved_message: saved.message,
    message: failed.message,
    error_code: failed.message.error_code,
    error_message: failed.message.error_message,
    capability,
    adapter: {
      channel: saved.message.channel,
      ok: false
    }
  }
}

export function listAdapterCapabilities(env = {}) {
  return {
    shopee: { ...shopeeAdapter.getCapabilities(env), ...resolveChatCapability(env, { channel: 'shopee' }) },
    lazada: { ...lazadaAdapter.getCapabilities(env), ...resolveChatCapability(env, { channel: 'lazada' }) },
    tiktok: { ...tiktokAdapter.getCapabilities(env), ...resolveChatCapability(env, { channel: 'tiktok' }) },
    facebook: { ...facebookAdapter.getCapabilities(env), ...resolveChatCapability(env, { channel: 'facebook' }) },
    zalo: { ...zaloAdapter.getCapabilities(env), ...resolveChatCapability(env, { channel: 'zalo' }) },
    internal: { channel: 'internal', send_message: true, mode: 'internal_only', ...resolveChatCapability(env, { channel: 'internal' }) }
  }
}
