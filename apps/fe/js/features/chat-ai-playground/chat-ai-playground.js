import {
  groupProductResults,
  parseSourceTags,
  productChoiceDetailText,
  productChoiceName,
  productDisplayText,
  questionTypeFromEntry,
  questionTypeLabel,
  recentMetaLine
} from './chat-ai-playground-product-picker.js'
import { reasonSummaryText, reasonTexts } from './chat-ai-playground-reasons.js'

const CHAT_API = (window.SHOPHUYVAN_CHAT_API_BASE || 'https://shophuyvan-chat-api.zacha030596.workers.dev').replace(/\/+$/, '')
const CORE_API = (window.SHOPHUYVAN_CORE_API_BASE || 'https://huyvan-worker-api.nghiemchihuy.workers.dev').replace(/\/+$/, '')
const CHANNEL_OPTIONS = [
  { value: 'shopee', label: 'Shopee' },
  { value: 'lazada', label: 'Lazada' },
  { value: 'tiktok', label: 'TikTok' },
  { value: 'zalo', label: 'Zalo' },
  { value: 'facebook', label: 'Facebook' }
]
const DEFAULT_CHANNELS = ['shopee']

const state = {
  settings: null,
  lastResult: null,
  selectedProduct: null,
  selectedOrder: null,
  productResults: [],
  orderResults: [],
  recentKnowledge: [],
  productTimer: 0,
  orderTimer: 0,
  reasonDetailsOpen: false
}

const $ = (id) => document.getElementById(id)

async function fetchJson(base, path, opt = {}) {
  const response = await fetch(base + path, {
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    ...opt
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok || data.ok === false) {
    throw new Error(data.error_message || data.message || data.error || 'API lỗi')
  }
  return data
}

function chatApi(path, opt = {}) {
  return fetchJson(CHAT_API, path, opt)
}

function coreApi(path, opt = {}) {
  return fetchJson(CORE_API, path, opt)
}

function toast(message) {
  const box = $('playgroundToast')
  if (!box) return
  box.textContent = message
  box.hidden = false
  window.clearTimeout(box.__timer)
  box.__timer = window.setTimeout(() => { box.hidden = true }, 2800)
}

function setStatus(id, message, tone = 'muted') {
  const node = $(id)
  if (!node) return
  node.textContent = message
  node.dataset.tone = tone
}

function setBadge(id, message, tone = '') {
  const node = $(id)
  if (!node) return
  node.textContent = message
  node.className = `playground-badge${tone ? ` ${tone}` : ''}`
}

function escapeHtml(text = '') {
  return String(text || '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[char])
}

function cleanText(value = '') {
  return String(value || '').replace(/\u00a0/g, ' ').trim()
}

function validChannel(value = '') {
  const channel = cleanText(value).toLowerCase()
  return CHANNEL_OPTIONS.some(item => item.value === channel) ? channel : ''
}

function selectedChannels() {
  const values = [...document.querySelectorAll('input[name="playgroundChannels"]:checked')]
    .map(input => validChannel(input.value))
    .filter(Boolean)
  return values.length ? [...new Set(values)] : DEFAULT_CHANNELS.slice()
}

function setSelectedChannels(channels = DEFAULT_CHANNELS) {
  const selected = new Set((channels || []).map(validChannel).filter(Boolean))
  if (!selected.size) selected.add(DEFAULT_CHANNELS[0])
  document.querySelectorAll('input[name="playgroundChannels"]').forEach(input => {
    input.checked = selected.has(validChannel(input.value))
  })
}

function ensureChannelSelection() {
  if (document.querySelector('input[name="playgroundChannels"]:checked')) return
  setSelectedChannels(DEFAULT_CHANNELS)
}

function channelLabel(channel = '') {
  return CHANNEL_OPTIONS.find(item => item.value === cleanText(channel).toLowerCase())?.label || cleanText(channel)
}

function channelsLabel(channels = selectedChannels()) {
  const labels = [...new Set((channels || []).map(channelLabel).filter(Boolean))]
  if (!labels.length) return channelLabel(DEFAULT_CHANNELS[0])
  return labels.join(', ')
}

function nowSortValue(value = '') {
  const stamp = Date.parse(value || '')
  return Number.isFinite(stamp) ? stamp : 0
}

function manualOrderHint() {
  const query = cleanText($('playgroundOrderSearch')?.value)
  if (state.selectedOrder?.order_id) return cleanText(state.selectedOrder.order_id)
  if (!query || /\s{2,}/.test(query)) return ''
  return /\s/.test(query) ? '' : query
}

function currentQuestionType() {
  return document.querySelector('input[name="playgroundQuestionType"]:checked')?.value || 'general_faq'
}

function currentPayload() {
  const shopId = cleanText($('playgroundShopId')?.value)
  const questionType = currentQuestionType()
  const productSku = cleanText(state.selectedProduct?.sku)
  const productName = cleanText(state.selectedProduct?.name || $('playgroundProductSearch')?.value)
  const orderCode = manualOrderHint()
  const channels = selectedChannels()
  return {
    channel: channels[0] || DEFAULT_CHANNELS[0],
    channels,
    question_type: questionType,
    scope_mode: shopId ? 'shop' : 'global',
    shop_id: shopId,
    question: cleanText($('playgroundQuestion')?.value),
    answer: cleanText($('playgroundAnswer')?.value),
    intent: cleanText($('playgroundIntent')?.value),
    product_sku: questionType === 'product' ? productSku : '',
    product_name: questionType === 'product' ? productName : '',
    order_code: questionType === 'order_tracking' ? orderCode : ''
  }
}

function scopeLabel(payload = currentPayload()) {
  if (payload.scope_mode === 'shop' && payload.shop_id) return `Chỉ riêng shop ${payload.shop_id}`
  return 'Dùng chung toàn hệ thống'
}

function orderDisplayText(order = null) {
  if (!order) return ''
  return [
    cleanText(order.order_id),
    cleanText(order.customer_name),
    cleanText(order.shop)
  ].filter(Boolean).join(' · ')
}

function orderDateDetailText(value = '') {
  return cleanText(value).replace('T', ' ').slice(0, 16)
}

function productSummary(result = null, payload = currentPayload()) {
  const match = result?.product_context?.match || {}
  const name = cleanText(
    payload.product_sku
      ? (match.variation_name || match.name || payload.product_name)
      : (payload.product_name || match.name || match.variation_name)
  )
  const sku = cleanText(match.sku || payload.product_sku)
  if (name && sku) return `${name} · SKU ${sku}`
  if (sku) return `SKU ${sku}`
  if (name) return name
  return ''
}

function orderSummary(result = null, payload = currentPayload()) {
  const code = cleanText(result?.core_context?.order_codes?.[0] || payload.order_code)
  if (!code) return ''
  const count = Number(result?.core_context?.order_count || 0)
  return count > 0 ? `${code} · AI đã đọc ${count} đơn liên quan` : code
}

function renderScopeSummary(payload = currentPayload()) {
  const scope = $('playgroundScopeSummary')
  if (!scope) return
  const target = payload.scope_mode === 'shop' && payload.shop_id ? `shop ${payload.shop_id}` : 'toàn hệ thống'
  const channelText = channelsLabel(payload.channels)
  if (payload.question_type === 'product') {
    scope.textContent = `${questionTypeLabel(payload.question_type)}: cần chọn sản phẩm, áp dụng cho ${channelText} · ${target}`
    return
  }
  if (payload.question_type === 'order_tracking') {
    scope.textContent = `${questionTypeLabel(payload.question_type)}: cần chọn đơn/mã vận đơn, áp dụng cho ${channelText} · ${target}`
    return
  }
  scope.textContent = `${questionTypeLabel(payload.question_type)}: áp dụng cho ${channelText}, không cần sản phẩm hay đơn hàng`
}

function setQuestionType(type = 'general_faq') {
  const safeType = ['general_faq', 'product', 'order_tracking'].includes(type) ? type : 'general_faq'
  const input = document.querySelector(`input[name="playgroundQuestionType"][value="${safeType}"]`)
  if (input) input.checked = true
}

function renderQuestionTypeContext() {
  const type = currentQuestionType()
  const card = $('playgroundContextCard')
  const productField = $('playgroundProductContextField')
  const orderField = $('playgroundOrderContextField')
  const hint = $('playgroundContextHint')
  if (card) card.hidden = type === 'general_faq'
  if (productField) productField.hidden = type !== 'product'
  if (orderField) orderField.hidden = type !== 'order_tracking'
  if (hint) {
    hint.textContent = type === 'product'
      ? 'Chọn đúng SKU hoặc mẫu sản phẩm trước khi hỏi AI hoặc lưu câu trả lời.'
      : 'Chọn đơn gần đúng hoặc nhập mã đơn/mã vận đơn để AI biết phải xem trạng thái giao hàng nào.'
  }
  renderScopeSummary()
}

function handleQuestionTypeChange() {
  const type = currentQuestionType()
  if (type !== 'product') clearProductSelection()
  if (type !== 'order_tracking') clearOrderSelection()
  renderQuestionTypeContext()
  markResultStale()
}

function renderReasonSummary(result = null, payload = currentPayload()) {
  const node = $('playgroundReasonSummary')
  if (!node) return
  node.textContent = reasonSummaryText(result, payload)
}

function setReasonDetailsOpen(open) {
  const details = $('playgroundReasonDetails')
  const toggle = $('playgroundReasonToggle')
  if (!details || !toggle) return
  state.reasonDetailsOpen = Boolean(open)
  details.hidden = !state.reasonDetailsOpen
  toggle.textContent = state.reasonDetailsOpen ? 'Ẩn chi tiết' : 'Xem chi tiết'
  toggle.setAttribute('aria-expanded', String(state.reasonDetailsOpen))
}

function setReason(id, message) {
  const node = $(id)
  if (!node) return
  node.textContent = message
}

function renderReasons(result = null, payload = currentPayload()) {
  const reasons = reasonTexts(result, payload)
  setReason('playgroundReasonKnowledge', reasons.knowledge)
  setReason('playgroundReasonPolicy', reasons.policy)
  setReason('playgroundReasonChannel', reasons.channel)
  renderReasonSummary(result, payload)
}

function resetAnswerArea() {
  $('playgroundAnswer').value = ''
  state.lastResult = null
  setBadge('playgroundAnswerBadge', 'Chưa có câu trả lời', 'muted')
  setBadge('playgroundAnswerSource', 'Nguồn trả lời sẽ hiện ở đây')
  renderScopeSummary()
  renderReasons(null)
}

function markResultStale() {
  renderScopeSummary()
  if (!state.lastResult) {
    renderReasons(null)
    return
  }
  state.lastResult = null
  setBadge('playgroundAnswerBadge', 'Ngữ cảnh đã đổi, cần hỏi AI lại', 'warn')
  setBadge('playgroundAnswerSource', 'Hỏi lại để AI đọc đúng ngữ cảnh mới')
  renderReasons(null)
}

function clearSearchResults(kind) {
  const id = kind === 'product' ? 'playgroundProductResults' : 'playgroundOrderResults'
  const node = $(id)
  if (!node) return
  node.hidden = true
  node.innerHTML = ''
}

function renderSelectedProduct() {
  const node = $('playgroundProductSelected')
  if (!node) return
  const label = productDisplayText(state.selectedProduct)
  if (!label) {
    node.hidden = true
    node.innerHTML = ''
    return
  }
  node.hidden = false
  node.innerHTML = `
    <span>${escapeHtml(label)}</span>
    <button type="button" data-clear-product>Xóa</button>
  `
}

function renderSelectedOrder() {
  const node = $('playgroundOrderSelected')
  if (!node) return
  const label = orderDisplayText(state.selectedOrder)
  if (!label) {
    node.hidden = true
    node.innerHTML = ''
    return
  }
  node.hidden = false
  node.innerHTML = `
    <span>${escapeHtml(label)}</span>
    <button type="button" data-clear-order>Xóa</button>
  `
}

function clearProductSelection(keepInput = false) {
  state.selectedProduct = null
  if (!keepInput) $('playgroundProductSearch').value = ''
  renderSelectedProduct()
  clearSearchResults('product')
}

function clearOrderSelection(keepInput = false) {
  state.selectedOrder = null
  if (!keepInput) $('playgroundOrderSearch').value = ''
  renderSelectedOrder()
  clearSearchResults('order')
}

function setScopePanelVisible(visible, options = {}) {
  const panel = $('playgroundScopePanel')
  const toggle = $('playgroundScopeToggle')
  if (!panel || !toggle) return
  panel.hidden = !visible
  toggle.textContent = visible ? 'Bỏ áp dụng riêng cho 1 shop' : 'Chỉ áp dụng riêng cho 1 shop'
  if (!visible && options.clearShop === true) $('playgroundShopId').value = ''
  renderScopeSummary()
}

function clearForm() {
  $('playgroundQuestion').value = ''
  $('playgroundAnswer').value = ''
  $('playgroundIntent').value = ''
  $('playgroundShopId').value = ''
  setSelectedChannels(DEFAULT_CHANNELS)
  setQuestionType('general_faq')
  clearProductSelection()
  clearOrderSelection()
  setScopePanelVisible(false)
  setStatus('playgroundAskStatus', 'Chưa hỏi AI trong lượt này.', 'muted')
  setStatus('playgroundSaveStatus', 'Khi bạn bấm lưu, câu này sẽ vào bộ nhớ AI ngay.', 'muted')
  setReasonDetailsOpen(false)
  renderQuestionTypeContext()
  resetAnswerArea()
}

function buildKnowledgeTags(payload = currentPayload(), result = null) {
  const tags = [
    'Train trực tiếp',
    'Chat nội bộ',
    scopeLabel(payload),
    `Kênh đã chọn: ${channelsLabel(payload.channels || [payload.channel])}`,
    `Loại: ${questionTypeLabel(payload.question_type)}`
  ]
  const match = result?.product_context?.match || {}
  const bindingMode = cleanText(state.selectedProduct?.binding_mode) || (payload.product_sku ? 'sku' : 'product_name')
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
  return [...new Set(tags.filter(Boolean))]
}

function validateCommonPayload(payload = currentPayload()) {
  if (!payload.channels?.length) {
    setStatus('playgroundAskStatus', 'Bạn cần chọn ít nhất một kênh chat.', 'warn')
    return false
  }
  if (payload.question_type === 'product' && !payload.product_sku && !payload.product_name) {
    setStatus('playgroundAskStatus', 'Câu theo sản phẩm cần chọn sản phẩm hoặc mẫu trước.', 'warn')
    $('playgroundProductSearch')?.focus()
    return false
  }
  if (payload.question_type === 'order_tracking' && !payload.order_code) {
    setStatus('playgroundAskStatus', 'Câu theo đơn/vận chuyển cần chọn đơn mẫu hoặc nhập mã đơn/mã vận đơn.', 'warn')
    $('playgroundOrderSearch')?.focus()
    return false
  }
  if ($('playgroundScopePanel') && !$('playgroundScopePanel').hidden && !payload.shop_id) {
    setStatus('playgroundAskStatus', 'Nếu đã mở khóa riêng theo shop thì cần nhập đúng shop áp dụng.', 'warn')
    $('playgroundShopId')?.focus()
    return false
  }
  return true
}

function resultItemsHtml(kind, items = [], emptyMessage = 'Chưa có gợi ý') {
  if (!items.length) {
    return `<div class="playground-search-empty">${escapeHtml(emptyMessage)}</div>`
  }
  return items.map((item, index) => {
    const title = kind === 'product'
      ? escapeHtml(productChoiceName(item))
      : escapeHtml(cleanText(item.order_id || item.label))
    const detail = kind === 'product'
      ? escapeHtml(productChoiceDetailText(item))
      : escapeHtml([
        cleanText(item.customer_name),
        orderDateDetailText(item.order_date),
        cleanText(item.shop),
        cleanText(item.tracking_number)
      ].filter(Boolean).join(' · '))
    return `
      <button class="playground-search-item" type="button" data-${kind}-index="${index}">
        <strong>${title}</strong>
        <small>${detail || 'Nhấn để dùng ngữ cảnh này'}</small>
      </button>
    `
  }).join('')
}

function renderSearchResults(kind, items = [], emptyMessage = 'Chưa có gợi ý') {
  const node = $(kind === 'product' ? 'playgroundProductResults' : 'playgroundOrderResults')
  if (!node) return
  node.hidden = false
  node.innerHTML = resultItemsHtml(kind, items, emptyMessage)
}

function setSelectedProduct(item) {
  const bindingMode = cleanText(item.binding_mode) || (cleanText(item.sku || item.platform_sku) ? 'sku' : 'product_name')
  state.selectedProduct = {
    sku: bindingMode === 'product_name' ? '' : cleanText(item.sku || item.platform_sku),
    name: productChoiceName(item),
    binding_mode: bindingMode
  }
  $('playgroundProductSearch').value = productDisplayText(state.selectedProduct)
  renderSelectedProduct()
  clearSearchResults('product')
  markResultStale()
}

function setSelectedOrder(item) {
  state.selectedOrder = {
    order_id: cleanText(item.order_id || item.label),
    customer_name: cleanText(item.customer_name),
    shop: cleanText(item.shop),
    tracking_number: cleanText(item.tracking_number)
  }
  $('playgroundOrderSearch').value = orderDisplayText(state.selectedOrder)
  renderSelectedOrder()
  clearSearchResults('order')
  markResultStale()
}

async function searchProducts(query) {
  const payload = currentPayload()
  const params = new URLSearchParams({
    q: query,
    platform: payload.channel,
    limit: '8'
  })
  if (payload.shop_id) params.set('shop_id', payload.shop_id)
  renderSearchResults('product', [], 'Đang tìm sản phẩm...')
  try {
    const data = await coreApi(`/api/core/products/search?${params.toString()}`)
    state.productResults = groupProductResults(Array.isArray(data.products) ? data.products : [])
    renderSearchResults('product', state.productResults, 'Không thấy sản phẩm gần đúng.')
  } catch (error) {
    renderSearchResults('product', [], `Không tìm được sản phẩm: ${error.message}`)
  }
}

async function searchOrdersLegacy(query) {
  return searchOrdersRecentAware(query)
}

async function searchOrdersRecentAware(query) {
  const payload = currentPayload()
  const normalizedQuery = cleanText(query)
  const mode = normalizedQuery.length < 2 ? 'recent' : ''
  const params = new URLSearchParams({
    search: mode ? '' : normalizedQuery,
    platform: payload.channel,
    limit: '8'
  })
  if (mode) params.set('mode', mode)
  if (payload.shop_id) params.set('shop_id', payload.shop_id)
  renderSearchResults('order', [], mode ? 'Dang lay don gan day...' : 'Dang tim don...')
  try {
    const data = await coreApi(`/api/core/orders/search?${params.toString()}`)
    state.orderResults = Array.isArray(data.orders) ? data.orders.slice(0, 8) : []
    const emptyMessage = cleanText(data.note) || (mode
      ? 'Chua co don gan day.'
      : 'Khong thay don.')
    renderSearchResults('order', state.orderResults, emptyMessage)
  } catch (error) {
    renderSearchResults('order', [], `Loi tai don: ${error.message}`)
  }
}

function scheduleProductSearch() {
  const query = cleanText($('playgroundProductSearch')?.value)
  window.clearTimeout(state.productTimer)
  if (query.length < 2) {
    clearSearchResults('product')
    return
  }
  state.productTimer = window.setTimeout(() => searchProducts(query), 260)
}

function scheduleOrderSearch() {
  const query = cleanText($('playgroundOrderSearch')?.value)
  window.clearTimeout(state.orderTimer)
  state.orderTimer = window.setTimeout(() => searchOrdersRecentAware(query), 260)
}

function renderRecentKnowledge() {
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

async function loadRecentKnowledge() {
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
    renderRecentKnowledge()
    setStatus(
      'playgroundRecentStatus',
      state.recentKnowledge.length
        ? 'Bấm vào một dòng để nạp lại câu cũ rồi sửa nhanh nếu cần.'
        : `Chưa có câu đã dạy nào trong ${channelsLabel(channels)}.`,
      state.recentKnowledge.length ? 'ok' : 'muted'
    )
  } catch (error) {
    state.recentKnowledge = []
    renderRecentKnowledge()
    setStatus('playgroundRecentStatus', `Không tải được câu đã dạy gần đây: ${error.message}`, 'warn')
  }
}

function applyRecentEntry(entry = {}) {
  $('playgroundQuestion').value = cleanText(entry.question)
  $('playgroundAnswer').value = cleanText(entry.answer)
  $('playgroundIntent').value = cleanText(entry.intent)
  setSelectedChannels([cleanText(entry.channel) || DEFAULT_CHANNELS[0]])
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
  renderQuestionTypeContext()
  renderReasons(null)
}

async function loadSettingsSummary() {
  const data = await chatApi('/api/chat/settings').catch(() => ({}))
  state.settings = data.settings || {}
}

async function askAi() {
  const payload = currentPayload()
  if (!validateCommonPayload(payload)) return
  if (!payload.question) {
    setStatus('playgroundAskStatus', 'Bạn cần nhập câu hỏi trước khi hỏi AI.', 'warn')
    $('playgroundQuestion')?.focus()
    return
  }
  setStatus(
    'playgroundAskStatus',
    payload.channels.length > 1
      ? `AI đang test trên ${channelLabel(payload.channel)} trước. Khi lưu sẽ lưu cho ${channelsLabel(payload.channels)}.`
      : 'AI đang đọc ngữ cảnh và soạn câu trả lời...',
    'muted'
  )
  try {
    const result = await chatApi('/api/chat/ai/suggest', {
      method: 'POST',
      body: JSON.stringify({
        question: payload.question,
        question_type: payload.question_type,
        text: payload.question,
        channel: payload.channel,
        shop_id: payload.shop_id,
        sku: payload.product_sku,
        product_sku: payload.product_sku,
        product_name: payload.product_name,
        order_id: payload.order_code,
        order_code: payload.order_code,
        source_origin: 'internal_playground',
        ai_mode: 'suggest_only'
      })
    })
    state.lastResult = result
    $('playgroundAnswer').value = result.suggestion?.suggested_text || ''
    setStatus(
      'playgroundAskStatus',
      result.knowledge_match?.matched
        ? 'AI đã bám được câu đã dạy đủ gần. Bạn rà nhanh rồi lưu nếu muốn dùng luôn.'
        : 'AI đã soạn nháp theo ngữ cảnh hiện tại. Nếu chưa đúng ý, sửa lại rồi lưu.',
      result.knowledge_match?.matched ? 'ok' : 'warn'
    )
    setBadge(
      'playgroundAnswerBadge',
      result.knowledge_match?.matched ? 'Đã khớp câu đã dạy' : 'Đang là nháp AI',
      result.knowledge_match?.matched ? 'ok' : 'warn'
    )
    setBadge('playgroundAnswerSource', result.answer_source_label || 'AI đang soạn nháp')
    renderScopeSummary(payload)
    renderReasons(result, payload)
    toast(`AI đã trả lời. ${productSummary(result, payload) ? 'Đã đọc được ngữ cảnh sản phẩm.' : 'Bạn có thể sửa lại rồi lưu ngay.'}`)
  } catch (error) {
    setStatus('playgroundAskStatus', `Không hỏi AI được: ${error.message}`, 'warn')
    setBadge('playgroundAnswerBadge', 'Chưa lấy được câu trả lời', 'warn')
    setBadge('playgroundAnswerSource', 'Cần kiểm tra lại cấu hình AI')
    renderScopeSummary(payload)
    renderReasons(null, payload)
  }
}

async function saveKnowledge() {
  const payload = currentPayload()
  if (!validateCommonPayload(payload)) return
  if (!payload.question || !payload.answer) {
    setStatus('playgroundSaveStatus', 'Cần có cả câu hỏi và câu trả lời trước khi lưu dạy AI.', 'warn')
    return
  }
  const button = $('saveKnowledgeBtn')
  const originalText = button?.textContent || 'Lưu vào Train AI'
  if (button) {
    button.disabled = true
    button.textContent = 'Đang lưu...'
  }
  setStatus('playgroundSaveStatus', `Đang lưu vào bộ nhớ AI cho ${channelsLabel(payload.channels)}...`, 'muted')
  try {
    const results = []
    for (const channel of payload.channels) {
      const channelPayload = { ...payload, channel }
      const result = await chatApi('/api/chat/ai/knowledge', {
        method: 'POST',
        body: JSON.stringify({
          question: channelPayload.question,
          answer: channelPayload.answer,
          question_type: channelPayload.question_type,
          channel,
          shop_id: channelPayload.shop_id,
          product_sku: channelPayload.product_sku,
          product_name: channelPayload.product_name,
          order_code: channelPayload.order_code,
          source: 'manual',
          approved_by: 'operator',
          intent: channelPayload.intent,
          source_tags: buildKnowledgeTags(channelPayload, state.lastResult)
        })
      })
      results.push({ channel, result })
    }
    setStatus('playgroundSaveStatus', `Đã lưu xong cho ${channelsLabel(payload.channels)} theo phạm vi: ${scopeLabel(payload)}.`, 'ok')
    setBadge('playgroundAnswerBadge', 'Đã dạy xong', 'ok')
    renderScopeSummary(payload)
    renderReasons(state.lastResult, payload)
    toast(`Đã dạy AI cho ${results.length} kênh.`)
    await loadSettingsSummary()
    await loadRecentKnowledge()
  } catch (error) {
    setStatus('playgroundSaveStatus', `Không lưu được: ${error.message}`, 'warn')
  } finally {
    if (button) {
      button.disabled = false
      button.textContent = originalText
    }
  }
}

async function handleChannelChange() {
  ensureChannelSelection()
  clearProductSelection()
  clearOrderSelection()
  $('playgroundShopId').value = ''
  setScopePanelVisible(false)
  markResultStale()
  await loadRecentKnowledge()
}

function bindEvents() {
  $('askAiBtn')?.addEventListener('click', askAi)
  $('retestAiBtn')?.addEventListener('click', askAi)
  $('saveKnowledgeBtn')?.addEventListener('click', saveKnowledge)
  $('clearFormBtn')?.addEventListener('click', clearForm)
  document.querySelectorAll('input[name="playgroundQuestionType"]').forEach(input => {
    input.addEventListener('change', handleQuestionTypeChange)
  })
  $('playgroundReloadBtn')?.addEventListener('click', async () => {
    await loadSettingsSummary().catch(() => {})
    await loadRecentKnowledge().catch(() => {})
    toast('Đã đọc lại dữ liệu của màn train AI.')
  })
  $('playgroundReasonToggle')?.addEventListener('click', () => {
    setReasonDetailsOpen(!state.reasonDetailsOpen)
  })
  $('playgroundScopeToggle')?.addEventListener('click', () => {
    const nextVisible = $('playgroundScopePanel')?.hidden !== false
    setScopePanelVisible(nextVisible, { clearShop: !nextVisible })
    markResultStale()
  })

  document.querySelectorAll('input[name="playgroundChannels"]').forEach(input => {
    input.addEventListener('change', () => {
      handleChannelChange().catch(() => null)
    })
  })
  $('playgroundShopId')?.addEventListener('input', markResultStale)
  $('playgroundQuestion')?.addEventListener('input', markResultStale)
  $('playgroundIntent')?.addEventListener('input', () => {})

  $('playgroundProductSearch')?.addEventListener('input', () => {
    state.selectedProduct = null
    renderSelectedProduct()
    scheduleProductSearch()
    markResultStale()
  })
  $('playgroundOrderSearch')?.addEventListener('input', () => {
    state.selectedOrder = null
    renderSelectedOrder()
    scheduleOrderSearch()
    markResultStale()
  })
  $('playgroundOrderSearch')?.addEventListener('focus', () => {
    const query = cleanText($('playgroundOrderSearch')?.value)
    if (state.selectedOrder?.order_id || query) return
    searchOrdersRecentAware('').catch(() => null)
  })

  $('playgroundProductResults')?.addEventListener('click', (event) => {
    const button = event.target.closest('[data-product-index]')
    if (!button) return
    const item = state.productResults[Number(button.dataset.productIndex)]
    if (item) setSelectedProduct(item)
  })
  $('playgroundOrderResults')?.addEventListener('click', (event) => {
    const button = event.target.closest('[data-order-index]')
    if (!button) return
    const item = state.orderResults[Number(button.dataset.orderIndex)]
    if (item) setSelectedOrder(item)
  })
  $('playgroundProductSelected')?.addEventListener('click', (event) => {
    if (!event.target.closest('[data-clear-product]')) return
    clearProductSelection()
    markResultStale()
  })
  $('playgroundOrderSelected')?.addEventListener('click', (event) => {
    if (!event.target.closest('[data-clear-order]')) return
    clearOrderSelection()
    markResultStale()
  })
  $('playgroundRecentList')?.addEventListener('click', (event) => {
    const button = event.target.closest('[data-recent-index]')
    if (!button) return
    const entry = state.recentKnowledge[Number(button.dataset.recentIndex)]
    if (entry) applyRecentEntry(entry)
  })
}

async function init() {
  bindEvents()
  clearForm()
  await loadSettingsSummary()
  await loadRecentKnowledge()
  renderScopeSummary()
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => init().catch((error) => {
    setStatus('playgroundAskStatus', `Không mở được màn train AI: ${error.message}`, 'warn')
  }))
} else {
  init().catch((error) => {
    setStatus('playgroundAskStatus', `Không mở được màn train AI: ${error.message}`, 'warn')
  })
}
