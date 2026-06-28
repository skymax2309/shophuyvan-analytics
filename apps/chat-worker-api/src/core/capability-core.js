import {
  cleanText,
  normalizeChannel,
  normalizeSendCapability,
  normalizeShopChatMode,
  normalizeSyncCapability
} from './message-normalize.js'

const RETIRED_CHAT_CHANNELS = new Set(['whatsapp'])
const SHOPEE_BROWSER_HELPER_SHOPS = new Set(['khogiadungcona'])

function firstText(...values) {
  for (const value of values) {
    const text = cleanText(value)
    if (text) return text
  }
  return ''
}

function minutesAgo(value) {
  const timestamp = Date.parse(cleanText(value))
  if (!Number.isFinite(timestamp)) return null
  return Math.max(Math.floor((Date.now() - timestamp) / 60000), 0)
}

export function isRetiredChatChannel(channel = '') {
  return RETIRED_CHAT_CHANNELS.has(normalizeChannel(channel))
}

function browserHelperStaleMinutes(channel = '') {
  return 180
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

  if (capability.sync_capability === 'webhook' && (lastSyncedMinutesAgo === null || lastSyncedMinutesAgo >= 10)) {
    return diagnostic(channel, 'webhook_stale', lastSyncedMinutesAgo, 'Kiem tra webhook Shopee/Lazada va secret HMAC trong Cloudflare.', [
      'Mo Cloudflare Worker shophuyvan-chat-api.',
      'Kiem tra secret webhook cua dung kenh.',
      'Gui lai webhook test tu Open Platform.',
      'Chay Sync ngay neu webhook bi miss.'
    ], { capability })
  }
  if (capability.sync_capability === 'polling_api' && lastErrorCode) {
    return diagnostic(channel, 'polling_error', lastSyncedMinutesAgo, 'Kiem tra bridge API, token va quyen chat cua shop.', [
      'Mo log route /api/chat/sync.',
      'Kiem tra token bridge con han khong.',
      'Chay Sync ngay sau khi sua quyen.'
    ], { capability, last_error_code: lastErrorCode, last_error_message: lastErrorMessage })
  }
  if (
    capability.sync_capability === 'browser_helper' &&
    (lastSyncedMinutesAgo === null || lastSyncedMinutesAgo >= browserHelperStaleMinutes(channel))
  ) {
    const browserHelperIssueCode = lastSyncedMinutesAgo === null ? 'browser_helper_not_ready' : 'browser_helper_stale'
    return diagnostic(channel, browserHelperIssueCode, lastSyncedMinutesAgo, 'Chua thay luot sync moi tu browser helper. Kiem tra helper dang mo dung profile, hoac bam Sync ngay.', [
      'Mo terminal.',
      'cd E:\\shophuyvan-python-automation\\oms_python',
      'Chay helper chat TikTok/manual theo cau hinh shop.',
      'Kiem tra file chat_helper.log.'
    ], { capability })
  }
  if (capability.shop_chat_mode === 'manual' && Number(conversation.pulled_messages || conversation.saved_messages || 0) === 0) {
    return diagnostic(channel, 'manual_no_messages', lastSyncedMinutesAgo, 'Shop thu cong chua co du lieu chat; can import hoac nhap tay truoc.', [
      'Mo man hinh Chat CSKH.',
      'Chon dung kenh va shop.',
      'Import hoi thoai hoac tao ghi chu noi bo dau tien.'
    ], { capability })
  }
  return diagnostic(channel, 'healthy', lastSyncedMinutesAgo, 'Dong bo chat dang trong trang thai chap nhan duoc.', [], { capability })
}

export function defaultChatCapability(env = {}, channelValue = '') {
  const channel = normalizeChannel(channelValue)
  if (isRetiredChatChannel(channel)) {
    return {
      shop_chat_mode: 'disabled',
      send_capability: 'none',
      sync_capability: 'none'
    }
  }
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

function browserHelperShopCapability(input = {}) {
  const channel = normalizeChannel(input.channel || input.platform)
  const shopId = cleanText(input.shop_id || input.shop || input.shop_key).toLowerCase()
  if (channel === 'tiktok') {
    return {
      shop_chat_mode: 'browser_helper',
      send_capability: 'manual_only',
      sync_capability: 'browser_helper'
    }
  }
  if (channel === 'shopee' && SHOPEE_BROWSER_HELPER_SHOPS.has(shopId)) {
    return {
      shop_chat_mode: 'browser_helper',
      send_capability: 'manual_only',
      sync_capability: 'browser_helper'
    }
  }
  return null
}

function liveSendCapability(value = '') {
  const sendCapability = normalizeSendCapability(value, 'none')
  return sendCapability === 'official_api' || sendCapability === 'bridge'
}

export function resolveChatCapability(env = {}, input = {}, fallback = {}) {
  const channel = normalizeChannel(input.channel || input.platform || fallback.channel || fallback.platform)
  const defaults = defaultChatCapability(env, channel)
  if (isRetiredChatChannel(channel)) return defaults
  const browserHelperCapability = browserHelperShopCapability({
    channel,
    shop_id: firstText(input.shop_id, fallback.shop_id),
    shop: firstText(input.shop, fallback.shop),
    shop_key: firstText(input.shop_key, fallback.shop_key)
  })
  const mergedMode = normalizeShopChatMode(firstText(input.shop_chat_mode, fallback.shop_chat_mode), defaults.shop_chat_mode)
  const mergedSend = normalizeSendCapability(firstText(input.send_capability, fallback.send_capability), defaults.send_capability)
  const mergedSync = normalizeSyncCapability(firstText(input.sync_capability, fallback.sync_capability), defaults.sync_capability)
  if (
    browserHelperCapability &&
    !liveSendCapability(mergedSend) &&
    (
      mergedMode === 'browser_helper' ||
      mergedSync === 'browser_helper' ||
      mergedMode === 'manual' ||
      mergedMode === 'disabled' ||
      mergedSync === 'manual_import' ||
      mergedSync === 'none'
    )
  ) {
    return browserHelperCapability
  }
  return {
    shop_chat_mode: mergedMode,
    send_capability: mergedSend,
    sync_capability: mergedSync
  }
}

export function canSendLive(capability = {}) {
  const sendCapability = normalizeSendCapability(capability.send_capability, 'none')
  return sendCapability === 'official_api' || sendCapability === 'bridge'
}

export function canSyncViaApi(capability = {}) {
  const syncCapability = normalizeSyncCapability(capability.sync_capability, 'none')
  return syncCapability === 'webhook' || syncCapability === 'polling_api'
}

export function localHelperSendMetadata(input = {}) {
  const channel = normalizeChannel(input.channel)
  const syncCapability = normalizeSyncCapability(input.sync_capability, 'none')
  const mode = normalizeShopChatMode(input.shop_chat_mode, 'disabled')
  const supported = ['shopee', 'tiktok'].includes(channel) &&
    (mode === 'browser_helper' || syncCapability === 'browser_helper')
  return {
    local_helper_send_supported: supported,
    local_helper_send_mode: supported ? `${channel}_webchat` : ''
  }
}

export function unavailableSendState(capability = {}) {
  const mode = normalizeShopChatMode(capability.shop_chat_mode, 'disabled')
  const sendCapability = normalizeSendCapability(capability.send_capability, 'none')
  const syncCapability = normalizeSyncCapability(capability.sync_capability, 'none')
  if (mode === 'browser_helper' || syncCapability === 'browser_helper') {
    return {
      status: 'queued_for_browser_helper',
      error_code: 'browser_helper_required',
      error_message: 'Shop dang dung trinh duyet ho tro; tin da xep hang cho helper, chua xac nhan da gui len san.'
    }
  }
  if (sendCapability === 'manual_only' || mode === 'manual') {
    return {
      status: 'manual_pending',
      error_code: 'manual_send_required',
      error_message: 'Shop dang o che do gui tay; tin da luu noi bo va can nhan vien gui tren san.'
    }
  }
  return {
    status: 'failed',
    error_code: 'adapter_not_configured',
    error_message: 'Shop chua cau hinh gui tin qua API hoac bridge an toan.'
  }
}

export function unavailableSyncState(capability = {}) {
  const mode = normalizeShopChatMode(capability.shop_chat_mode, 'disabled')
  const syncCapability = normalizeSyncCapability(capability.sync_capability, 'none')
  if (mode === 'browser_helper' || syncCapability === 'browser_helper') {
    return {
      status: 'queued_for_browser_helper',
      error_code: 'browser_helper_required',
      error_message: 'Shop dang dung trinh duyet ho tro; chua sync bang API chinh thuc.'
    }
  }
  if (mode === 'manual' || syncCapability === 'manual_import') {
    return {
      status: 'manual_pending',
      error_code: 'manual_import_required',
      error_message: 'Shop chi ho tro import/luu tay; chua co sync API chinh thuc.'
    }
  }
  return {
    status: 'failed',
    error_code: 'adapter_not_configured',
    error_message: 'Shop chua cau hinh sync chat qua webhook, polling API hoac helper.'
  }
}
