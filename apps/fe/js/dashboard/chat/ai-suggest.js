import { chatApi } from './api.js'
import { insertTextToComposer } from './context.js?v=chat-tiktok-helper-send-20260629a'
import { renderAll } from './render.js?v=chat-tiktok-helper-send-20260629a'
import { setState, state } from './state.js?v=chat-tiktok-helper-send-20260629a'
import { scheduleAiAutoSend } from './auto-send.js?v=chat-tiktok-helper-send-20260629a'
import { showToast } from './toast.js'

const POLL_INTERVAL_MS = 2500
const POLL_ATTEMPTS = 32
let activePollJobId = ''

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function pendingSuggestion(job = {}) {
  return {
    id: `pending-${job.id || Date.now()}`,
    conversation_id: job.conversation_id || state.activeConversation?.id || '',
    message_id: job.message_id || '',
    suggested_text: '',
    policy_status: 'pending',
    final_state: 'pending',
    prompt_context: {
      pending: true,
      source: 'pool_scheduler',
      job_id: job.id || '',
      delivery_mode: 'pool_scheduler',
      agent_handoff_required: true,
      agent_handoff_reason: 'AI đang tạo gợi ý, vui lòng chờ.'
    }
  }
}

function isPendingResponse(data = {}) {
  if (data.pending === false || data.status === 'done' || data.job?.status === 'done') return false
  return data.pending === true || data.status === 'pending' || Boolean(data.job_id || data.job?.id)
}

function applyCompletedSuggestion(data = {}, sendMessage) {
  const suggestion = data.suggestion || data.job?.suggestion || data
  if (!suggestion?.id || !suggestion?.suggested_text) {
    showToast('AI chưa trả về nội dung để chèn.', 'error')
    return false
  }
  setState({ aiSuggestion: suggestion })
  if (suggestion.policy_status === 'blocked') {
    renderAll()
    showToast('AI đã chặn gợi ý này, cần nhân viên tự xử lý.', 'error')
    return true
  }
  insertTextToComposer(suggestion.suggested_text)
  renderAll()
  const scheduled = scheduleAiAutoSend(data, sendMessage)
  if (!scheduled) {
    showToast(suggestion.prompt_context?.agent_handoff_required
      ? 'Đã chèn gợi ý AI. Cần đọc căn cứ trước khi gửi.'
      : 'Đã chèn gợi ý AI vào khung chat.', 'ok')
  }
  return true
}

async function pollAiSuggestionJob(jobId, conversationId, sendMessage) {
  if (!jobId) return
  activePollJobId = jobId
  for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt += 1) {
    await wait(POLL_INTERVAL_MS)
    if (activePollJobId !== jobId) return
    if (state.activeConversation?.id && state.activeConversation.id !== conversationId) return
    const data = await chatApi(`/api/chat/ai-jobs/${encodeURIComponent(jobId)}`, {
      allowBusinessError: true,
      timeoutMs: 10000
    }).catch(error => ({ ok: false, error_message: error.message }))
    const job = data.job || data
    if (!job?.id) continue
    if (job.status === 'done') {
      activePollJobId = ''
      if (job.suggestion?.suggested_text) {
        applyCompletedSuggestion({
          ...data,
          suggestion: job.suggestion,
          provider: job.result?.provider || data.provider || 'pool_scheduler'
        }, sendMessage)
      } else {
        showToast('AI đã chạy xong nhưng chưa lưu được gợi ý. Bấm thử lại.', 'error')
      }
      return
    }
    if (job.status === 'failed') {
      activePollJobId = ''
      setState({ aiSuggestion: null })
      renderAll()
      showToast(job.error_message || 'AI chưa tạo được gợi ý. Bấm thử lại.', 'error')
      return
    }
    setState({ aiSuggestion: pendingSuggestion(job) })
    renderAll()
  }
  if (activePollJobId === jobId) {
    activePollJobId = ''
    showToast('AI vẫn đang tạo gợi ý. Mở lại hội thoại này sau vài giây để kiểm tra.', 'error')
  }
}

export async function suggestAi(sendMessage) {
  if (!state.activeConversation) return
  if (state.aiSuggesting) return
  setState({ aiSuggesting: true })
  renderAll()
  try {
    const data = await chatApi('/api/chat/ai/suggest', {
      method: 'POST',
      allowBusinessError: true,
      timeoutMs: 30000,
      body: JSON.stringify({ conversation_id: state.activeConversation.id, messages: state.messages.slice(-12) })
    })
    if (isPendingResponse(data)) {
      const job = data.job || { id: data.job_id, conversation_id: state.activeConversation.id }
      setState({ aiSuggestion: pendingSuggestion(job) })
      renderAll()
      showToast('AI đang tạo gợi ý qua Pool Scheduler.', 'ok')
      pollAiSuggestionJob(job.id || data.job_id, state.activeConversation.id, sendMessage)
      return
    }
    applyCompletedSuggestion(data, sendMessage)
  } catch (error) {
    showToast(`AI chưa gợi ý được: ${error.message}`, 'error')
  } finally {
    setState({ aiSuggesting: false })
    renderAll()
  }
}

export function useAiSuggestion() {
  const input = document.getElementById('chatInput')
  const suggestion = state.aiSuggestion?.suggested_text || ''
  if (input && suggestion) {
    input.value = suggestion
    input.focus()
  }
}
