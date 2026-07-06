import {
  cleanText,
  normalizeChatConversation,
  safeJsonParse
} from './message-normalize.js'
import { resolveChatCapability } from './capability-core.js'

export const SHOP_SYNC_STATE_SELECT_SQL = `
      (SELECT last_synced_at FROM chat_sync_state WHERE channel = chat_conversations.channel AND shop_id = chat_conversations.shop_id LIMIT 1) AS shop_last_synced_at,
      (SELECT last_success_at FROM chat_sync_state WHERE channel = chat_conversations.channel AND shop_id = chat_conversations.shop_id LIMIT 1) AS shop_last_success_at,
      (SELECT last_error_code FROM chat_sync_state WHERE channel = chat_conversations.channel AND shop_id = chat_conversations.shop_id LIMIT 1) AS shop_last_error_code,
      (SELECT last_error_message FROM chat_sync_state WHERE channel = chat_conversations.channel AND shop_id = chat_conversations.shop_id LIMIT 1) AS shop_last_error_message
`

export const VISIBLE_CHAT_MESSAGE_WHERE_SQL = `
      COALESCE(chat_messages.status, 'synced') NOT LIKE 'retired_%'
      AND NOT (
        LOWER(COALESCE(chat_messages.sender_type, '')) = 'system'
        AND COALESCE(chat_messages.text, '') = ''
        AND COALESCE(chat_messages.attachments, '[]') = '[]'
      )
`

export const CONVERSATION_MESSAGE_COUNT_SELECT_SQL = `
      (SELECT COUNT(1) FROM chat_messages
       WHERE chat_messages.conversation_id = chat_conversations.id
         AND ${VISIBLE_CHAT_MESSAGE_WHERE_SQL}) AS message_count
`

function timestampMs(value) {
  const timestamp = Date.parse(cleanText(value))
  return Number.isFinite(timestamp) ? timestamp : 0
}

function numeric(value) {
  return Math.max(Number(value || 0) || 0, 0)
}

function effectiveSyncState(row = {}) {
  const conversationSyncedAt = cleanText(row.last_synced_at)
  const shopSyncedAt = cleanText(row.shop_last_synced_at)
  const conversationTime = timestampMs(conversationSyncedAt)
  const shopTime = timestampMs(shopSyncedAt)
  const useShopState = shopTime > 0 && shopTime >= conversationTime

  return {
    source: useShopState ? 'shop_sync_state' : 'conversation',
    last_synced_at: useShopState ? shopSyncedAt : conversationSyncedAt,
    last_success_at: useShopState
      ? cleanText(row.shop_last_success_at || row.last_success_at)
      : cleanText(row.last_success_at),
    last_error_code: useShopState
      ? cleanText(row.shop_last_error_code)
      : cleanText(row.last_error_code),
    last_error_message: useShopState
      ? cleanText(row.shop_last_error_message)
      : cleanText(row.last_error_message)
  }
}

export function computeSyncHealth(row = {}) {
  const state = effectiveSyncState(row)
  if (state.last_error_code) return 'critical'
  const timestamp = timestampMs(state.last_synced_at)
  if (!timestamp) return 'unknown'
  const ageMinutes = Math.max((Date.now() - timestamp) / 60000, 0)
  if (ageMinutes > 30) return 'critical'
  if (ageMinutes >= 5) return 'stale'
  return 'ok'
}

function isApiSyncedConversation(capability = {}) {
  return capability.sync_capability === 'polling_api' || capability.sync_capability === 'webhook'
}

function hasApiHistoryEmptyAfterSync(row = {}, capability = {}, syncState = effectiveSyncState(row)) {
  if (!isApiSyncedConversation(capability)) return false
  if (syncState.last_error_code) return false
  if (!timestampMs(syncState.last_synced_at)) return false
  if (numeric(row.message_count) > 0 || numeric(row.pulled_messages) > 0 || numeric(row.saved_messages) > 0) return false
  const hasConversationRef = Boolean(cleanText(row.id || row.platform_conversation_id || row.customer_id))
  const hasMarketplaceSignal = Boolean(cleanText(row.last_message_at || row.last_message_timestamp || row.platform_conversation_id))
  return hasConversationRef && hasMarketplaceSignal
}

function messageHistoryStatus(row = {}, capability = {}, syncState = effectiveSyncState(row)) {
  if (numeric(row.message_count) > 0 || numeric(row.pulled_messages) > 0 || numeric(row.saved_messages) > 0) return 'ready'
  if (hasApiHistoryEmptyAfterSync(row, capability, syncState)) return 'empty_after_sync'
  return 'unknown'
}

function syncHealthWithMessageHistory(row = {}, capability = {}, syncState = effectiveSyncState(row)) {
  const base = computeSyncHealth(row)
  if (base === 'critical') return base
  return hasApiHistoryEmptyAfterSync(row, capability, syncState) ? 'stale' : base
}

export function rowToConversationWithSyncHealth(row = {}, env = {}) {
  const syncState = effectiveSyncState(row)
  const capability = resolveChatCapability(env, row)
  const rowWithEffectiveState = {
    ...row,
    last_synced_at: syncState.last_synced_at,
    last_success_at: syncState.last_success_at,
    last_error_code: syncState.last_error_code,
    last_error_message: syncState.last_error_message
  }
  const historyStatus = messageHistoryStatus(rowWithEffectiveState, capability, syncState)
  const conversation = normalizeChatConversation({
    ...rowWithEffectiveState,
    tags: safeJsonParse(row.tags, []),
    ...capability
  })
  return {
    ...conversation,
    message_count: numeric(row.message_count),
    message_history_status: historyStatus,
    sync_health: syncHealthWithMessageHistory(rowWithEffectiveState, capability, syncState),
    sync_health_reason: historyStatus === 'empty_after_sync' ? 'message_history_empty' : '',
    sync_health_source: syncState.source,
    shop_last_synced_at: cleanText(row.shop_last_synced_at),
    shop_last_error_code: cleanText(row.shop_last_error_code),
    shop_last_error_message: cleanText(row.shop_last_error_message)
  }
}
