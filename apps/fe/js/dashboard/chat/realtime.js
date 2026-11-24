import { chatApiBase } from './api.js'
import { loadConversations, mergeRealtimeMessage } from './data.js?v=chat-core-fix-20260704a'
import { setState, state } from './state.js?v=chat-core-fix-20260704a'
import { renderAll } from './render.js?v=chat-core-fix-20260704a'

let socket = null
let reconnectTimer = null
let fallbackPollTimer = null
let activeShop = ''
let socketGeneration = 0
let reconnectScheduledForGeneration = 0
let lastRealtimeEventAt = 0
let pollingPauseGuard = () => false

export function setPollingPauseGuard(guardFn) {
  pollingPauseGuard = typeof guardFn === 'function' ? guardFn : () => false
}

export function disconnectRealtime() {
  socketGeneration += 1
  activeShop = ''
  reconnectScheduledForGeneration = 0
  if (reconnectTimer) {
    clearTimeout(reconnectTimer)
    reconnectTimer = null
  }
  stopFallbackPolling()
  if (socket) {
    try {
      socket.close()
    } catch {}
    socket = null
  }
}

function wsUrl(shopId) {
  const base = chatApiBase().replace(/^http/, 'ws')
  return `${base}/api/chat/realtime/connect?shop_id=${encodeURIComponent(shopId)}`
}

export function getLastRealtimeEventAt() {
  return lastRealtimeEventAt
}

export function resumeRealtimeOnVisible() {
  if (!activeShop) return false
  if (socket && [WebSocket.CONNECTING, WebSocket.OPEN].includes(socket.readyState)) return false
  if (reconnectTimer) {
    clearTimeout(reconnectTimer)
    reconnectTimer = null
  }
  connectRealtime(activeShop)
  return true
}

export function connectRealtime(shopId) {
  if (!shopId) return
  if (shopId === activeShop && socket && [WebSocket.CONNECTING, WebSocket.OPEN].includes(socket.readyState)) return
  activeShop = shopId
  const generation = ++socketGeneration
  if (socket) socket.close()
  if (reconnectTimer) {
    clearTimeout(reconnectTimer)
    reconnectTimer = null
  }
  setState({ realtime: { status: 'connecting', retry: state.realtime.retry || 0 } })
  renderAll()

  socket = new WebSocket(wsUrl(shopId))
  socket.addEventListener('open', () => {
    lastRealtimeEventAt = Date.now()
    stopFallbackPolling()
    setState({ realtime: { status: 'online', retry: 0 } })
    renderAll()
  })
  socket.addEventListener('message', event => {
    let payload = {}
    try {
      payload = JSON.parse(event.data || '{}')
    } catch {
      payload = {}
    }
    if (payload.type === 'message' || payload.type === 'message_replay') {
      lastRealtimeEventAt = Date.now()
      mergeRealtimeMessage(payload.message)
    } else if (payload.type === 'ping') {
      lastRealtimeEventAt = Date.now()
    }
  })
  socket.addEventListener('close', () => scheduleReconnect(generation))
  socket.addEventListener('error', () => scheduleReconnect(generation))
}

function scheduleReconnect(generation) {
  if (generation !== socketGeneration || reconnectScheduledForGeneration === generation) return
  if (!activeShop) return
  reconnectScheduledForGeneration = generation
  const retry = Math.min((state.realtime.retry || 0) + 1, 6)
  const delay = Math.min(2000 * (2 ** (retry - 1)), 30000)
  setState({ realtime: { status: 'offline', retry } })
  renderAll()
  if (retry >= 3) startFallbackPolling()
  if (reconnectTimer) clearTimeout(reconnectTimer)
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null
    connectRealtime(activeShop)
  }, delay)
}

function startFallbackPolling() {
  if (fallbackPollTimer) return
  // Step 3: fallback polling only while the tab is visible and user is active,
  // and at 60s instead of 15s, so a hidden or idle tab stops burning D1 reads
  // while the websocket is down. The next visible/active tick refreshes the list.
  fallbackPollTimer = setInterval(() => {
    if (document.visibilityState !== 'visible' || pollingPauseGuard()) return
    loadConversations({ keepActive: true, notify: true }).catch(() => {})
  }, 60000)
}

function stopFallbackPolling() {
  if (fallbackPollTimer) clearInterval(fallbackPollTimer)
  fallbackPollTimer = null
}
