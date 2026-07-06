import {
  DEFAULT_CHANNELS,
  cleanText,
  escapeHtml,
  nowSortValue,
  orderDisplayText,
  parseTrainingGroupTags
} from './chat-ai-playground-utils.js'
import {
  parseSourceTags,
  productDisplayText,
  questionTypeFromEntry,
  recentMetaLine
} from './chat-ai-playground-product-picker.js'

export function createRecentKnowledgeController(deps = {}) {
  const {
    $,
    state,
    chatApi,
    selectedChannels,
    channelsLabel,
    setStatus,
    setSelectedChannels,
    setQuestionType,
    setScopePanelVisible,
    clearProductSelection,
    clearOrderSelection,
    renderSelectedProduct,
    renderSelectedOrder,
    setBadge,
    setGroupNotice,
    renderChannelSaveResults,
    renderQuestionTypeContext,
    renderReasons
  } = deps

  function render() {
    const listNode = $('playgroundRecentList')
    if (!listNode) return
    if (!state.recentKnowledge.length) {
      listNode.innerHTML = '<div class="playground-search-empty">Chưa có câu đã dạy nào trong bộ lọc hiện tại.</div>'
      return
    }
    listNode.innerHTML = state.recentKnowledge.map((entry, index) => `
      <button class="playground-recent-item" type="button" data-recent-index="${index}">
        <strong>${escapeHtml(cleanText(entry.question) || 'Câu hỏi chưa có nội dung')}</strong>
        <small>${escapeHtml(recentMetaLine(entry))}</small>
      </button>
    `).join('')
  }

  async function load() {
    const channels = selectedChannels()
    setStatus('playgroundRecentStatus', 'Đang đọc các câu đã dạy gần đây...', 'muted')
    try {
      const results = await Promise.allSettled(channels.map(channel => {
        const params = new URLSearchParams({
          channel,
          limit: '120'
        })
        return chatApi(`/api/chat/ai/knowledge?${params.toString()}`)
      }))
      const entries = []
      for (const result of results) {
        if (result.status === 'fulfilled' && Array.isArray(result.value.entries)) {
          entries.push(...result.value.entries)
        }
      }
      if (!entries.length && results.every(result => result.status === 'rejected')) {
        throw results[0].reason
      }
      state.recentKnowledge = entries
        .slice()
        .sort((a, b) => nowSortValue(b.updated_at) - nowSortValue(a.updated_at))
        .slice(0, 8)
      render()
      setStatus(
        'playgroundRecentStatus',
        state.recentKnowledge.length
          ? 'Bấm vào một dòng để nạp lại câu cũ rồi sửa nhanh nếu cần.'
          : `Chưa có câu đã dạy nào trong ${channelsLabel(channels)}.`,
        state.recentKnowledge.length ? 'ok' : 'muted'
      )
    } catch (error) {
      state.recentKnowledge = []
      render()
      setStatus('playgroundRecentStatus', `Không tải được câu đã dạy gần đây: ${error.message}`, 'warn')
    }
  }

  function apply(entry = {}) {
    $('playgroundQuestion').value = cleanText(entry.question)
    $('playgroundAnswer').value = cleanText(entry.answer)
    $('playgroundIntent').value = cleanText(entry.intent)
    const trainingGroup = parseTrainingGroupTags(entry.source_tags)
    state.activeTrainingGroup = trainingGroup
    setSelectedChannels(trainingGroup?.channels?.length ? trainingGroup.channels : [cleanText(entry.channel) || DEFAULT_CHANNELS[0]])
    setQuestionType(questionTypeFromEntry(entry))
    if (cleanText(entry.shop_id)) {
      setScopePanelVisible(true)
      $('playgroundShopId').value = cleanText(entry.shop_id)
    } else {
      $('playgroundShopId').value = ''
      setScopePanelVisible(false)
    }
    const sourceTags = parseSourceTags(entry)
    if (sourceTags.product?.sku || sourceTags.product?.name) {
      state.selectedProduct = sourceTags.product
      $('playgroundProductSearch').value = productDisplayText(sourceTags.product)
    } else {
      clearProductSelection()
    }
    if (sourceTags.order?.order_id) {
      state.selectedOrder = sourceTags.order
      $('playgroundOrderSearch').value = orderDisplayText(sourceTags.order)
    } else {
      clearOrderSelection()
    }
    renderSelectedProduct()
    renderSelectedOrder()
    state.lastResult = null
    setBadge('playgroundAnswerBadge', 'Đã nạp lại một câu cũ', 'muted')
    setBadge('playgroundAnswerSource', 'Bạn có thể sửa rồi lưu lại ngay')
    setStatus('playgroundAskStatus', 'Đã nạp một câu đã dạy gần đây. Bạn có thể hỏi lại hoặc sửa luôn.', 'ok')
    setStatus('playgroundSaveStatus', 'Bạn có thể sửa câu trả lời rồi bấm lưu để cập nhật bộ nhớ AI.', 'muted')
    setGroupNotice(trainingGroup)
    renderChannelSaveResults()
    renderQuestionTypeContext()
    renderReasons(null)
  }

  function bind() {
    $('playgroundRecentList')?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-recent-index]')
      if (!button) return
      const entry = state.recentKnowledge[Number(button.dataset.recentIndex)]
      if (entry) apply(entry)
    })
  }

  return { bind, load, render, apply }
}
