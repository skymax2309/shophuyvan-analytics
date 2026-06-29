import { chatApi } from './api.js?v=chat-tiktok-helper-send-20260629a'
import { renderAll } from './render.js?v=chat-tiktok-helper-send-20260629a'
import { setState, state } from './state.js?v=chat-tiktok-helper-send-20260629a'
import { showToast } from './toast.js'

let countdownTimer = null

function clampSeconds(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) return 15
  return Math.min(Math.max(Math.round(number), 10), 60)
}

function latestCustomerSignature() {
  const latest = [...(state.messages || [])].reverse().find(item => item.sender_type === 'customer')
  return latest ? `${latest.id || ''}|${latest.platform_message_id || ''}|${latest.created_at || ''}` : ''
}

function autoSendMeta(data = {}, suggestion = {}) {
  const promptContext = suggestion.prompt_context || {}
  return {
    autoSend: data.auto_send === true || promptContext.auto_send === true,
    readiness: data.auto_send_readiness || promptContext.auto_send_readiness || {}
  }
}

function stopTimer() {
  if (countdownTimer) clearInterval(countdownTimer)
  countdownTimer = null
}

function recordAutoSendCancel(run = {}, reason = '') {
  if (!run?.suggestion_id) return
  void chatApi('/api/chat/ai/cancel-auto-send', {
    method: 'POST',
    allowBusinessError: true,
    body: JSON.stringify({
      source: 'ui_countdown',
      actor: 'operator',
      channel: run.channel,
      shop_id: run.shop_id,
      suggestion_id: run.suggestion_id,
      conversation_id: run.conversation_id,
      answer_preview: run.text,
      cancel_reason: reason,
      delay_seconds: run.total_seconds,
      auto_send_started_at: run.started_at
    })
  }).catch(() => null)
}

export function cancelAiAutoSend(reason = 'operator_cancel', options = {}) {
  const run = state.aiAutoSend
  if (!run) return false
  stopTimer()
  setState({ aiAutoSend: null })
  renderAll()
  if (!options.skipAudit) recordAutoSendCancel(run, reason)
  if (!options.silent) {
    const message = reason === 'new_customer_message'
      ? 'Đã hủy tự gửi vì khách vừa nhắn thêm.'
      : reason === 'operator_edit'
        ? 'Đã hủy tự gửi vì bản nháp đã được chỉnh sửa.'
        : 'Đã hủy tự gửi AI.'
    showToast(message, reason === 'operator_cancel' ? 'ok' : 'error')
  }
  return true
}

function shouldCancelForChange() {
  const run = state.aiAutoSend
  if (!run || run.status !== 'counting') return ''
  if (run.conversation_id !== state.activeId) return 'conversation_changed'
  if (latestCustomerSignature() !== run.customer_signature) return 'new_customer_message'
  const currentText = document.getElementById('chatInput')?.value?.trim() || ''
  if (currentText !== run.text) return 'operator_edit'
  return ''
}

export function scheduleAiAutoSend(data = {}, sendFn = async () => {}) {
  const suggestion = data.suggestion || data
  const { autoSend, readiness } = autoSendMeta(data, suggestion)
  if (!autoSend || readiness.eligible !== true || !suggestion?.id || !suggestion?.suggested_text) return false
  stopTimer()
  const seconds = clampSeconds(readiness.delay_seconds || suggestion.prompt_context?.agent_auto_send_delay_seconds)
  setState({
    aiAutoSend: {
      status: 'counting',
      suggestion_id: suggestion.id,
      conversation_id: state.activeId,
      channel: state.activeConversation?.channel || '',
      shop_id: state.activeConversation?.shop_id || '',
      text: String(suggestion.suggested_text || '').trim(),
      total_seconds: seconds,
      seconds_left: seconds,
      customer_signature: latestCustomerSignature(),
      reason: readiness.reason || 'Đủ điều kiện tự gửi có kiểm soát.',
      started_at: new Date().toISOString()
    }
  })
  renderAll()
  showToast(`AI sẽ tự gửi sau ${seconds} giây nếu không hủy.`, 'ok')
  countdownTimer = setInterval(async () => {
    const cancelReason = shouldCancelForChange()
    if (cancelReason) return cancelAiAutoSend(cancelReason, { silent: cancelReason === 'conversation_changed' })
    const run = state.aiAutoSend
    if (!run || run.status !== 'counting') return stopTimer()
    const nextSeconds = Number(run.seconds_left || 0) - 1
    if (nextSeconds > 0) {
      setState({ aiAutoSend: { ...run, seconds_left: nextSeconds } })
      renderAll()
      return
    }
    stopTimer()
    setState({ aiAutoSend: { ...run, status: 'sending', seconds_left: 0 } })
    renderAll()
    try {
      await sendFn({
        source: 'ai_auto_countdown',
        suggestion_id: run.suggestion_id,
        delay_seconds: run.total_seconds,
        auto_send_started_at: run.started_at
      })
    } finally {
      if (state.aiAutoSend?.suggestion_id === run.suggestion_id) setState({ aiAutoSend: null })
      renderAll()
    }
  }, 1000)
  return true
}

window.addEventListener('chat:conversation-opened', () => cancelAiAutoSend('conversation_changed', { silent: true }))
