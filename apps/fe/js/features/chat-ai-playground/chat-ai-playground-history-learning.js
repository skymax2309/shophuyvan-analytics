import {
  DEFAULT_CHANNELS,
  channelLabel,
  cleanText,
  escapeHtml,
  validChannel
} from './chat-ai-playground-utils.js'
import {
  productDisplayText,
  questionTypeLabel
} from './chat-ai-playground-product-picker.js'

function shortText(value = '', limit = 180) {
  const text = cleanText(value).replace(/\s+/g, ' ')
  return text.length > limit ? `${text.slice(0, limit - 1)}...` : text
}

function candidateQuestionType(candidate = {}) {
  const type = cleanText(candidate.question_type)
  if (type === 'product' && cleanText(candidate.product_name)) return 'product'
  return 'general_faq'
}

function skippedTotal(skipped = {}) {
  return Object.values(skipped || {}).reduce((total, value) => total + (Number(value) || 0), 0)
}

function candidateMeta(candidate = {}) {
  const parts = [
    channelLabel(candidate.channel),
    questionTypeLabel(candidateQuestionType(candidate))
  ]
  if (cleanText(candidate.shop_id)) parts.push(`Shop ${cleanText(candidate.shop_id)}`)
  if (cleanText(candidate.product_name)) parts.push(shortText(candidate.product_name, 70))
  return parts.filter(Boolean).join(' · ')
}

export function createHistoryLearningController(deps = {}) {
  const {
    $,
    state,
    chatApi,
    selectedChannels,
    channelsLabel,
    setStatus,
    setBadge,
    setSelectedChannels,
    setQuestionType,
    setScopePanelVisible,
    clearProductSelection,
    clearOrderSelection,
    renderSelectedProduct,
    renderSelectedOrder,
    renderChannelSaveResults,
    renderQuestionTypeContext,
    renderReasons,
    toast
  } = deps
  const local = {
    candidates: [],
    scanId: 0
  }

  function setBusy(isBusy) {
    const button = $('playgroundHistoryLearnBtn')
    if (!button) return
    button.disabled = Boolean(isBusy)
    button.textContent = isBusy ? 'Đang quét...' : 'Quét hội thoại cũ'
  }

  function renderSummary(data = {}) {
    const node = $('playgroundHistorySummary')
    if (!node) return
    const skipped = skippedTotal(data.counts?.skipped)
    const parts = [
      `${local.candidates.length} gợi ý có thể nạp`,
      'Chưa tự lưu vào Train AI'
    ]
    if (skipped > 0) parts.push(`Đã bỏ qua ${skipped} tin không an toàn`)
    node.hidden = false
    node.innerHTML = parts.map(part => `<span>${escapeHtml(part)}</span>`).join('')
  }

  function renderCandidates() {
    const list = $('playgroundHistoryList')
    if (!list) return
    if (!local.candidates.length) {
      list.hidden = true
      list.innerHTML = ''
      return
    }
    list.hidden = false
    list.innerHTML = local.candidates.map((candidate, index) => `
      <button class="playground-history-item" type="button" data-history-index="${index}">
        <strong>${escapeHtml(cleanText(candidate.question) || 'Câu khách từng hỏi')}</strong>
        <small>${escapeHtml(candidateMeta(candidate))}</small>
        <span class="playground-history-answer">${escapeHtml(shortText(candidate.answer))}</span>
      </button>
    `).join('')
  }

  function reset(message = 'Bấm quét để lấy những câu khách đã hỏi và shop từng trả lời.') {
    local.candidates = []
    const list = $('playgroundHistoryList')
    const summary = $('playgroundHistorySummary')
    if (list) {
      list.hidden = true
      list.innerHTML = ''
    }
    if (summary) {
      summary.hidden = true
      summary.innerHTML = ''
    }
    setStatus('playgroundHistoryStatus', message, 'muted')
    setBusy(false)
  }

  async function scan() {
    const scanId = local.scanId + 1
    local.scanId = scanId
    const channels = selectedChannels()
    const shopId = cleanText($('playgroundShopId')?.value)
    setBusy(true)
    setStatus('playgroundHistoryStatus', `Đang quét hội thoại cũ trên ${channelsLabel(channels)}...`, 'muted')
    try {
      const data = await chatApi('/api/chat/ai/learn-from-history', {
        method: 'POST',
        body: JSON.stringify({
          channels,
          channel: channels[0] || DEFAULT_CHANNELS[0],
          shop_id: shopId,
          limit_conversations: 80,
          limit: 12
        })
      })
      if (scanId !== local.scanId) return
      local.candidates = Array.isArray(data.candidates) ? data.candidates.slice(0, 12) : []
      renderCandidates()
      renderSummary(data)
      setStatus(
        'playgroundHistoryStatus',
        local.candidates.length
          ? 'Bấm một gợi ý để nạp câu khách hỏi và câu shop từng trả lời vào form. Bạn vẫn cần sửa lại rồi bấm lưu.'
          : 'Chưa thấy cặp hỏi đáp đủ sạch để học. Các tin có thông tin riêng tư, đơn hàng, giá tiền hoặc câu chào ngắn đã bị bỏ qua.',
        local.candidates.length ? 'ok' : 'muted'
      )
    } catch (error) {
      if (scanId !== local.scanId) return
      local.candidates = []
      renderCandidates()
      const summary = $('playgroundHistorySummary')
      if (summary) summary.hidden = true
      setStatus('playgroundHistoryStatus', `Chưa quét được hội thoại cũ: ${error.message}`, 'warn')
    } finally {
      if (scanId === local.scanId) setBusy(false)
    }
  }

  function applyCandidate(candidate = {}) {
    const questionType = candidateQuestionType(candidate)
    $('playgroundQuestion').value = cleanText(candidate.question)
    $('playgroundAnswer').value = cleanText(candidate.answer)
    $('playgroundIntent').value = cleanText(candidate.intent) || 'hoc_tu_hoi_thoai_cu'
    const candidateChannel = validChannel(candidate.channel)
    setSelectedChannels(candidateChannel ? [candidateChannel] : selectedChannels())
    setQuestionType(questionType)
    if (cleanText(candidate.shop_id)) {
      setScopePanelVisible(true)
      $('playgroundShopId').value = cleanText(candidate.shop_id)
    } else {
      $('playgroundShopId').value = ''
      setScopePanelVisible(false)
    }
    if (questionType === 'product') {
      state.selectedProduct = {
        sku: '',
        name: cleanText(candidate.product_name),
        binding_mode: 'product_name'
      }
      $('playgroundProductSearch').value = productDisplayText(state.selectedProduct)
      renderSelectedProduct()
    } else {
      clearProductSelection()
    }
    clearOrderSelection()
    renderSelectedOrder()
    state.lastResult = null
    state.activeTrainingGroup = null
    setBadge('playgroundAnswerBadge', 'Đã nạp từ hội thoại cũ', 'muted')
    setBadge('playgroundAnswerSource', 'Bạn kiểm lại rồi lưu vào Train AI')
    setStatus('playgroundAskStatus', 'Đã nạp câu khách từng hỏi và câu shop từng trả lời. Bạn sửa lại cho gọn rồi lưu.', 'ok')
    setStatus('playgroundSaveStatus', 'Chưa tự lưu tri thức. Bấm Lưu vào Train AI sau khi bạn kiểm lại nội dung.', 'muted')
    renderChannelSaveResults()
    renderQuestionTypeContext()
    renderReasons(null)
    $('playgroundAnswer')?.focus()
    toast('Đã nạp một gợi ý từ hội thoại cũ.')
  }

  function bind() {
    $('playgroundHistoryLearnBtn')?.addEventListener('click', () => {
      scan().catch(() => null)
    })
    $('playgroundHistoryList')?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-history-index]')
      if (!button) return
      const candidate = local.candidates[Number(button.dataset.historyIndex)]
      if (candidate) applyCandidate(candidate)
    })
    reset()
  }

  return { bind, reset, scan }
}
