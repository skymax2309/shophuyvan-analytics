import {
  cleanText,
  normalizeChannel,
  normalizeSendCapability,
  normalizeShopChatMode,
  normalizeSyncCapability
} from './message-normalize.js'

function firstText(...values) {
  for (const value of values) {
    const text = cleanText(value)
    if (text) return text
  }
  return ''
}

function shopeeNoApiShop(input = {}, fallback = {}) {
  const shopId = firstText(input.shop_id, input.shop, input.shop_name, fallback.shop_id, fallback.shop, fallback.shop_name).toLowerCase()
  return shopId === 'khogiadungcona'
}

function minutesAgo(value) {
  const timestamp = Date.parse(cleanText(value))
  if (!Number.isFinite(timestamp)) return null
  return Math.max(Math.floor((Date.now() - timestamp) / 60000), 0)
}

function numeric(value) {
  return Math.max(Number(value || 0) || 0, 0)
}

function hasEmptyApiMessageHistory(conversation = {}, capability = {}) {
  const syncCapability = capability.sync_capability
  if (syncCapability !== 'polling_api' && syncCapability !== 'webhook') return false
  if (conversation.message_history_status === 'empty_after_sync') return true
  if (conversation.sync_health_reason === 'message_history_empty') return true
  if (numeric(conversation.message_count) > 0 || numeric(conversation.pulled_messages) > 0 || numeric(conversation.saved_messages) > 0) return false
  return Boolean(cleanText(conversation.last_synced_at) && cleanText(conversation.platform_conversation_id || conversation.id))
}

function diagnostic(channel, rootCause, minutes, suggestedAction, recoverySteps = [], extra = {}) {
  return {
    channel,
    root_cause: rootCause,
    last_synced_minutes_ago: minutes,
    suggested_action: suggestedAction,
    recovery_steps: recoverySteps,
    ...extra
  }
}

export function diagnoseCapabilityIssue(env = {}, conversation = {}) {
  const channel = normalizeChannel(conversation.channel)
  const capability = resolveChatCapability(env, conversation)
  const lastSyncedMinutesAgo = minutesAgo(conversation.last_synced_at)
  const lastErrorCode = cleanText(conversation.last_error_code)
  const lastErrorMessage = cleanText(conversation.last_error_message)

  if (channel === 'whatsapp') {
    return diagnostic(channel, 'channel_retired', lastSyncedMinutesAgo, 'Kênh này đã ngừng vận hành; dữ liệu cũ chỉ được giữ để tra cứu.', [], { capability })
  }

  if (capability.sync_capability === 'webhook' && (lastSyncedMinutesAgo === null || lastSyncedMinutesAgo >= 10)) {
    return diagnostic(channel, 'webhook_stale', lastSyncedMinutesAgo, 'Kiểm tra webhook Shopee/Lazada và secret HMAC trong Cloudflare.', [
      'Mở Cloudflare Worker shophuyvan-chat-api.',
      'Kiểm tra secret webhook của đúng kênh.',
      'Gửi lại webhook test từ Open Platform.',
      'Chạy Sync ngay nếu webhook bị miss.'
    ], { capability })
  }
  if (capability.sync_capability === 'polling_api' && lastErrorCode) {
    return diagnostic(channel, 'polling_error', lastSyncedMinutesAgo, 'Kiểm tra bridge API, token và quyền chat của shop.', [
      'Mở log route /api/chat/sync.',
      'Kiểm tra token bridge còn hạn không.',
      'Chạy Sync ngay sau khi sửa quyền.'
    ], { capability, last_error_code: lastErrorCode, last_error_message: lastErrorMessage })
  }
  if (!lastErrorCode && hasEmptyApiMessageHistory(conversation, capability)) {
    return diagnostic(channel, 'message_history_empty', lastSyncedMinutesAgo, 'Sàn đã trả danh sách hội thoại nhưng chưa trả lịch sử tin nhắn cho hội thoại này.', [
      'Bấm Sync ngay để thử lấy lại lịch sử hội thoại.',
      'Nếu vẫn rỗng, xử lý hội thoại trên sàn và chờ lần đồng bộ kế tiếp.',
      'Không đánh dấu shop API lỗi khi các hội thoại khác của cùng shop vẫn có tin nhắn.'
    ], {
      capability,
      message_count: numeric(conversation.message_count),
      message_history_status: conversation.message_history_status || 'empty_after_sync'
    })
  }
  if (capability.sync_capability === 'browser_helper' && (lastSyncedMinutesAgo === null || lastSyncedMinutesAgo > 5)) {
    if (channel === 'zalo') {
      return diagnostic(channel, 'zalo_local_helper_not_running', lastSyncedMinutesAgo, 'Kiểm tra Zalo local helper, ZCA sidecar và cầu nối Chat Worker trên máy.', [
        'Mở Cài đặt Chat/AI > Kênh chat > Zalo.',
        'Kiểm tra cổng 8794, trạng thái ZCA sidecar và tài khoản Zalo đã đăng nhập.',
        'Xác nhận helper local đã nối Chat Worker và sidecar không bị dừng.',
        'Bấm đồng bộ lại lịch sử sau khi helper local hoạt động ổn định.'
      ], { capability })
    }
    return diagnostic(channel, 'browser_helper_not_running', lastSyncedMinutesAgo, 'Kiểm tra script Python đang chạy trên máy nhân viên.', [
      'Mở terminal.',
      'cd E:\\shophuyvan-python-automation\\oms_python',
      'Chạy helper chat TikTok/manual theo cấu hình shop.',
      'Kiểm tra file chat_helper.log.'
    ], { capability })
  }
  if (capability.shop_chat_mode === 'manual' && Number(conversation.pulled_messages || conversation.saved_messages || 0) === 0) {
    return diagnostic(channel, 'manual_no_messages', lastSyncedMinutesAgo, 'Shop thủ công chưa có dữ liệu chat; cần import hoặc nhập tay trước.', [
      'Mở màn hình Chat CSKH.',
      'Chọn đúng kênh và shop.',
      'Import hội thoại hoặc tạo ghi chú nội bộ đầu tiên.'
    ], { capability })
  }
  return diagnostic(channel, 'healthy', lastSyncedMinutesAgo, 'Đồng bộ chat đang trong trạng thái chấp nhận được.', [], { capability })
}

export function defaultChatCapability(env = {}, channelValue = '') {
  const channel = normalizeChannel(channelValue)
  if (channel === 'internal') {
    return {
      shop_chat_mode: 'manual',
      send_capability: 'manual_only',
      sync_capability: 'manual_import'
    }
  }
  if (channel === 'shopee' && env?.SHOPEE_CHAT_OFFICIAL_API_ENABLED === 'true') {
    return {
      shop_chat_mode: 'api',
      send_capability: 'official_api',
      sync_capability: 'polling_api'
    }
  }
  if (channel === 'shopee' && env?.SHOPEE_CHAT_BRIDGE_URL && env?.SHOPEE_CHAT_BRIDGE_SECRET) {
    return {
      shop_chat_mode: 'api',
      send_capability: 'bridge',
      sync_capability: 'polling_api'
    }
  }
  if (channel === 'lazada' && env?.LAZADA_CHAT_BRIDGE_URL && (env?.LAZADA_CHAT_BRIDGE_SECRET || env?.SHOPEE_CHAT_BRIDGE_SECRET)) {
    return {
      shop_chat_mode: 'api',
      send_capability: 'bridge',
      sync_capability: 'polling_api'
    }
  }
  if (channel === 'facebook' && (env?.FACEBOOK_PAGE_ACCESS_TOKEN || env?.FACEBOOK_PAGE_TOKENS_JSON)) {
    return {
      shop_chat_mode: 'api',
      send_capability: 'official_api',
      sync_capability: 'webhook'
    }
  }
  if (channel === 'facebook' && (env?.FACEBOOK_APP_SECRET || env?.FACEBOOK_VERIFY_TOKEN)) {
    return {
      shop_chat_mode: 'api',
      send_capability: 'none',
      sync_capability: 'webhook'
    }
  }
  if (channel === 'tiktok') {
    return {
      shop_chat_mode: 'browser_helper',
      send_capability: 'bridge',
      sync_capability: 'browser_helper'
    }
  }
  if (channel === 'whatsapp') {
    return {
      shop_chat_mode: 'disabled',
      send_capability: 'none',
      sync_capability: 'none'
    }
  }
  if (channel === 'zalo') {
    return {
      shop_chat_mode: 'browser_helper',
      send_capability: 'manual_only',
      sync_capability: 'browser_helper'
    }
  }
  return {
    shop_chat_mode: 'disabled',
    send_capability: 'none',
    sync_capability: 'none'
  }
}

export function resolveChatCapability(env = {}, input = {}, fallback = {}) {
  const channel = normalizeChannel(input.channel || input.platform || fallback.channel || fallback.platform)
  const defaults = defaultChatCapability(env, channel)
  if (channel === 'whatsapp') return defaults
  if (channel === 'shopee' && shopeeNoApiShop(input, fallback)) {
    return {
      shop_chat_mode: 'browser_helper',
      send_capability: 'manual_only',
      sync_capability: 'browser_helper'
    }
  }
  const resolved = {
    shop_chat_mode: normalizeShopChatMode(firstText(input.shop_chat_mode, fallback.shop_chat_mode), defaults.shop_chat_mode),
    send_capability: normalizeSendCapability(firstText(input.send_capability, fallback.send_capability), defaults.send_capability),
    sync_capability: normalizeSyncCapability(firstText(input.sync_capability, fallback.sync_capability), defaults.sync_capability)
  }
  if (channel === 'tiktok' && resolved.shop_chat_mode === 'browser_helper' && resolved.sync_capability === 'browser_helper' && resolved.send_capability === 'manual_only') {
    resolved.send_capability = 'bridge'
  }
  return resolved
}

export function canSendLive(capability = {}) {
  const sendCapability = normalizeSendCapability(capability.send_capability, 'none')
  return sendCapability === 'official_api' || sendCapability === 'bridge'
}

export function canSyncViaApi(capability = {}) {
  const syncCapability = normalizeSyncCapability(capability.sync_capability, 'none')
  return syncCapability === 'webhook' || syncCapability === 'polling_api'
}

export function unavailableSendState(capability = {}) {
  const mode = normalizeShopChatMode(capability.shop_chat_mode, 'disabled')
  const sendCapability = normalizeSendCapability(capability.send_capability, 'none')
  const syncCapability = normalizeSyncCapability(capability.sync_capability, 'none')
  if (sendCapability === 'manual_only' || mode === 'manual') {
    return {
      status: 'manual_pending',
      error_code: 'manual_send_required',
      error_message: 'Shop đang ở chế độ gửi tay; tin đã lưu nội bộ và cần nhân viên gửi trên sàn.'
    }
  }
  if (mode === 'browser_helper' || syncCapability === 'browser_helper') {
    return {
      status: 'queued_for_browser_helper',
      error_code: 'browser_helper_required',
      error_message: 'Shop đang dùng trình duyệt hỗ trợ; tin đã xếp hàng cho helper, chưa xác nhận đã gửi lên sàn.'
    }
  }
  return {
    status: 'failed',
    error_code: 'adapter_not_configured',
    error_message: 'Shop chưa cấu hình gửi tin qua API hoặc bridge an toàn.'
  }
}

export function unavailableSyncState(capability = {}) {
  const mode = normalizeShopChatMode(capability.shop_chat_mode, 'disabled')
  const syncCapability = normalizeSyncCapability(capability.sync_capability, 'none')
  if (mode === 'browser_helper' || syncCapability === 'browser_helper') {
    return {
      status: 'queued_for_browser_helper',
      error_code: 'browser_helper_required',
      error_message: 'Shop đang dùng trình duyệt hỗ trợ; chưa sync bằng API chính thức.'
    }
  }
  if (mode === 'manual' || syncCapability === 'manual_import') {
    return {
      status: 'manual_pending',
      error_code: 'manual_import_required',
      error_message: 'Shop chỉ hỗ trợ import/lưu tay; chưa có sync API chính thức.'
    }
  }
  return {
    status: 'failed',
    error_code: 'adapter_not_configured',
    error_message: 'Shop chưa cấu hình sync chat qua webhook, polling API hoặc helper.'
  }
}
