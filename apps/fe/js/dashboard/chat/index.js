import { getLastConversationsLoadedAt, loadChatSettings, loadConversations, openConversation } from './data.js?v=chat-core-fix-20260704a'
import { loadConversationContext } from './context.js?v=chat-core-fix-20260704a'
import { openInitialDeepLinkConversation } from './deep-link.js?v=chat-core-fix-20260704a'
import { bindEvents } from './events.js?v=chat-core-fix-20260704a'
import { connectRealtime, disconnectRealtime, getLastRealtimeEventAt, resumeRealtimeOnVisible, setPollingPauseGuard } from './realtime.js?v=chat-core-fix-20260704a'
import { prepareChatNotifications, updateNotificationToggle } from './notifications.js?v=chat-core-fix-20260704a'
import { renderAll } from './render.js?v=chat-core-fix-20260704a'
import { state } from './state.js?v=chat-core-fix-20260704a'
import { showToast } from './toast.js'

const REALTIME_FRESH_MS = 60000
const VISIBLE_REFRESH_MIN_GAP_MS = 5000
const CHAT_IDLE_TIMEOUT_MS = 5 * 60 * 1000

let pollTimer = null
let configuredPollMs = 15000
let pollingPausedByCaller = false
let lastUserActivityAt = Date.now()
let activityThrottleAt = 0
let userMarkedIdle = false
let conversationOpenedHandler = null
let visibilityChangeHandler = null
let userActivityHandler = null
let resizeHandler = null

function isChatIdle(now = Date.now()) {
  if ((now - lastUserActivityAt) >= CHAT_IDLE_TIMEOUT_MS) {
    userMarkedIdle = true
    return true
  }
  return userMarkedIdle
}

function handleUserActivity() {
  const now = Date.now()
  if ((now - activityThrottleAt) < 1000) return
  activityThrottleAt = now
  const wasIdle = userMarkedIdle || (now - lastUserActivityAt) >= CHAT_IDLE_TIMEOUT_MS
  lastUserActivityAt = now
  userMarkedIdle = false
  if (wasIdle && document.visibilityState === 'visible') {
    resumeRealtimeOnVisible()
    if ((now - getLastConversationsLoadedAt()) >= VISIBLE_REFRESH_MIN_GAP_MS) {
      loadConversations({ keepActive: true, notify: true }).catch(() => {})
    }
    startPolling()
  }
}

function runPollTick() {
  if (document.visibilityState !== 'visible' || isChatIdle()) return
  if (state.realtime?.status === 'online' && (Date.now() - getLastRealtimeEventAt()) < REALTIME_FRESH_MS) {
    return
  }
  loadConversations({ keepActive: true, notify: true }).catch(() => {})
}

function startPolling(pollMs = configuredPollMs) {
  configuredPollMs = pollMs
  if (pollingPausedByCaller) return
  if (document.visibilityState !== 'visible') return
  if (pollTimer) return
  pollTimer = setInterval(runPollTick, configuredPollMs)
}

function pausePolling() {
  if (pollTimer) clearInterval(pollTimer)
  pollTimer = null
}

function stopPolling() {
  pollingPausedByCaller = true
  pausePolling()
}

function cleanupLifecycle() {
  stopPolling()
  disconnectRealtime()
  if (conversationOpenedHandler) {
    window.removeEventListener('chat:conversation-opened', conversationOpenedHandler)
    conversationOpenedHandler = null
  }
  if (visibilityChangeHandler) {
    document.removeEventListener('visibilitychange', visibilityChangeHandler)
    visibilityChangeHandler = null
  }
  if (userActivityHandler) {
    document.removeEventListener('pointerdown', userActivityHandler)
    document.removeEventListener('keydown', userActivityHandler)
    document.removeEventListener('scroll', userActivityHandler, { capture: true })
    userActivityHandler = null
  }
  if (resizeHandler) {
    window.removeEventListener('resize', resizeHandler)
    resizeHandler = null
  }
}

async function init() {
  setPollingPauseGuard(() => isChatIdle())
  bindEvents()
  await prepareChatNotifications()
  await loadChatSettings().catch(error => console.warn('[chat_settings_load_failed]', error))
  renderAll()
  conversationOpenedHandler = event => {
    const shopId = event.detail?.conversation?.shop_id
    if (shopId) connectRealtime(shopId)
    loadConversationContext(event.detail?.conversation).catch(error => {
      console.warn('[chat_context_load_failed]', error)
    })
  }
  window.addEventListener('chat:conversation-opened', conversationOpenedHandler)
  await loadConversations({ keepActive: false, notify: false })
  const openedFromLink = await openInitialDeepLinkConversation()
  const first = state.conversations[0]
  if (!openedFromLink && first) {
    await openConversation(first.id, { silent: true })
    if (first.shop_id) connectRealtime(first.shop_id)
  }
  lastUserActivityAt = Date.now()
  userMarkedIdle = false
  userActivityHandler = () => handleUserActivity()
  document.addEventListener('pointerdown', userActivityHandler, { passive: true })
  document.addEventListener('keydown', userActivityHandler, { passive: true })
  document.addEventListener('scroll', userActivityHandler, { passive: true, capture: true })
  visibilityChangeHandler = () => {
    updateNotificationToggle()
    if (document.visibilityState === 'visible') {
      lastUserActivityAt = Date.now()
      userMarkedIdle = false
      resumeRealtimeOnVisible()
      if ((Date.now() - getLastConversationsLoadedAt()) >= VISIBLE_REFRESH_MIN_GAP_MS) {
        loadConversations().catch(() => {})
      }
      startPolling()
    } else {
      pausePolling()
    }
  }
  document.addEventListener('visibilitychange', visibilityChangeHandler)
  resizeHandler = () => renderAll()
  window.addEventListener('resize', resizeHandler)
  configuredPollMs = Math.min(Math.max(Number(state.aiSettings?.poll_interval_seconds || 15) || 15, 10), 120) * 1000
  startPolling(configuredPollMs)
}

window.ShopHuyVanChatOperational = {
  reload: loadConversations,
  openConversation,
  startPolling: () => {
    pollingPausedByCaller = false
    lastUserActivityAt = Date.now()
    userMarkedIdle = false
    startPolling()
  },
  stopPolling,
  cleanup: cleanupLifecycle,
  getPollingState: () => ({
    polling: Boolean(pollTimer),
    pausedByCaller: pollingPausedByCaller,
    idle: isChatIdle(),
    visibility: document.visibilityState,
    realtimeStatus: state.realtime?.status || 'idle',
    lastRealtimeEventAt: getLastRealtimeEventAt(),
    lastConversationsLoadedAt: getLastConversationsLoadedAt(),
    pollMs: configuredPollMs
  })
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => init().catch(handleInitError))
} else {
  init().catch(handleInitError)
}

function handleInitError(error) {
  console.error('[chat_init_error]', {
    error_code: 'chat_ui_init_failed',
    error_message: error?.message || String(error)
  })
  showToast(`Không mở được Chat/CSKH: ${error?.message || error}`, 'error')
}
