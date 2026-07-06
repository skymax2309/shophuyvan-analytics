import {
  channelLabel,
  channelsLabelFor,
  cleanText,
  escapeHtml,
  scopeLabel,
  trainingGroupTags
} from './chat-ai-playground-utils.js'
import { questionTypeLabel } from './chat-ai-playground-product-picker.js'

export function setTrainingGroupNotice(node, meta = null) {
  if (!node) return
  if (!meta?.channels?.length || meta.channels.length < 2) {
    node.hidden = true
    node.textContent = ''
    return
  }
  node.hidden = false
  node.dataset.tone = 'muted'
  node.textContent = `Câu này từng dạy chung cho: ${channelsLabelFor(meta.channels)}. Bỏ tích kênh nếu chỉ muốn lưu riêng.`
}

export function renderChannelSaveResults(node, results = []) {
  if (!node) return
  if (!results.length) {
    node.hidden = true
    node.innerHTML = ''
    return
  }
  node.hidden = false
  node.innerHTML = results.map(item => `
    <span data-ok="${item.ok ? 'true' : 'false'}">
      <b>${escapeHtml(channelLabel(item.channel))}</b>
      ${escapeHtml(item.ok ? 'đã lưu' : 'chưa lưu được')}
    </span>
  `).join('')
}

export function trainingSaveStatusText(saved = [], failed = [], payload = {}) {
  if (!saved.length) return `Chưa lưu được kênh nào: ${failed[0]?.error?.message || 'chưa rõ lỗi'}`
  const savedLabel = channelsLabelFor(saved.map(item => item.channel))
  if (failed.length) {
    const failedLabel = channelsLabelFor(failed.map(item => item.channel))
    return `Đã lưu ${savedLabel}. ${failedLabel} chưa lưu được, thử lại sau.`
  }
  return `Đã lưu xong: ${savedLabel}. Phạm vi: ${scopeLabel(payload)}.`
}

export function buildKnowledgeTags(payload = {}, result = null, trainingGroup = null, selectedProduct = null) {
  const tags = [
    'Train trực tiếp',
    'Chat nội bộ',
    scopeLabel(payload),
    `Kênh đã chọn: ${channelsLabelFor(payload.channels || [payload.channel])}`,
    `Loại: ${questionTypeLabel(payload.question_type)}`
  ]
  const match = result?.product_context?.match || {}
  const bindingMode = cleanText(selectedProduct?.binding_mode) || (payload.product_sku ? 'sku' : 'product_name')
  const resolvedSku = cleanText(match.sku || payload.product_sku)
  const resolvedName = cleanText(
    bindingMode === 'product_name'
      ? (payload.product_name || match.name || match.variation_name)
      : (match.variation_name || match.name || payload.product_name)
  )
  if (payload.question_type === 'product') {
    if (bindingMode !== 'product_name' && resolvedSku) tags.push(`SKU: ${resolvedSku}`)
    if (resolvedName) tags.push(`Mẫu: ${resolvedName}`)
  }
  if (payload.question_type === 'order_tracking') {
    tags.push('Ngữ cảnh đơn hàng')
    if (payload.order_code) tags.push(`Đơn: ${payload.order_code}`)
  }
  tags.push(...trainingGroupTags(trainingGroup))
  return [...new Set(tags.filter(Boolean))]
}
