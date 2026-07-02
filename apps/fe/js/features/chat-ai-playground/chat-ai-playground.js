const CHAT_API = (window.SHOPHUYVAN_CHAT_API_BASE || 'https://shophuyvan-chat-api.zacha030596.workers.dev').replace(/\/+$/, '')
const CORE_API = (window.SHOPHUYVAN_CORE_API_BASE || 'https://huyvan-worker-api.nghiemchihuy.workers.dev').replace(/\/+$/, '')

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

function currentPayload() {
  const shopId = cleanText($('playgroundShopId')?.value)
  return {
    channel: $('playgroundChannel')?.value || 'shopee',
    scope_mode: shopId ? 'shop' : 'global',
    shop_id: shopId,
    question: cleanText($('playgroundQuestion')?.value),
    answer: cleanText($('playgroundAnswer')?.value),
    intent: cleanText($('playgroundIntent')?.value),
    product_sku: cleanText(state.selectedProduct?.sku),
    product_name: cleanText(state.selectedProduct?.name || $('playgroundProductSearch')?.value),
    order_code: manualOrderHint()
  }
}

function scopeLabel(payload = currentPayload()) {
  if (payload.scope_mode === 'shop' && payload.shop_id) return `Chỉ riêng shop ${payload.shop_id}`
  return 'Dùng chung toàn hệ thống'
}

function productDisplayText(product = null) {
  if (!product) return ''
  const name = cleanText(product.name || product.product_name || product.title || product.variation_name)
  const sku = cleanText(product.sku || product.platform_sku)
  if (cleanText(product.binding_mode) === 'product_name') return name
  if (name && sku) return `${name} · SKU ${sku}`
  if (sku) return `SKU ${sku}`
  return name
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

function productChoiceName(item = {}) {
  return cleanText(item.product_name || item.name || item.title || item.variation_name || item.sku || item.platform_sku)
}

function productChoiceDetailText(item = {}) {
  const parts = []
  const shops = Array.isArray(item.shops) ? item.shops.filter(Boolean) : []
  const matchCount = Number(item.match_count || 0)
  if (shops.length === 1) parts.push(shops[0])
  else if (shops.length > 1) parts.push(`${shops.length} shop`)
  if (matchCount > 1) parts.push(`${matchCount} biến thể gần đúng`)
  return parts.join(' · ')
}

function groupProductResults(items = []) {
  const grouped = new Map()
  for (const rawItem of items || []) {
    const name = productChoiceName(rawItem)
    if (!name) continue
    const key = name.toLowerCase()
    const shop = cleanText(rawItem.shop)
    const current = grouped.get(key)
    if (!current) {
      grouped.set(key, {
        ...rawItem,
        name,
        sku: '',
        binding_mode: 'product_name',
        shops: shop ? [shop] : [],
        match_count: 1
      })
      continue
    }
    current.match_count += 1
    if (shop && !current.shops.includes(shop)) current.shops.push(shop)
  }
  return [...grouped.values()].slice(0, 8)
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
  scope.textContent = payload.scope_mode === 'shop' && payload.shop_id
    ? `Đang khóa riêng: shop ${payload.shop_id}`
    : 'Mặc định: dùng chung toàn hệ thống'
}

function reasonSummaryText(result = null, payload = currentPayload()) {
  if (!result) {
    return payload.product_name || payload.order_code
      ? 'Đã có ngữ cảnh. Bấm Hỏi AI ngay để xem AI bám vào đâu rồi mới quyết định có cần dạy thêm hay không.'
      : 'Chưa test nên chưa có gì để giải thích. Bấm xem chi tiết nếu bạn cần kiểm tra kỹ hơn.'
  }
  const knowledge = result.knowledge_match || {}
  const productContext = result.product_context || {}
  const policy = result.policy || {}
  const capability = result.capability || {}
  if (policy.policy_status === 'blocked') {
    return 'AI chưa thể tự trả lời vì đang vướng chính sách hoặc từ khóa cần người xem lại.'
  }
  if (knowledge.matched) {
    return knowledge.level === 'exact'
      ? 'AI đã bám đúng câu bạn từng dạy cho ngữ cảnh này.'
      : 'AI đã bám được một câu gần đúng và đang dựa vào đó để trả lời.'
  }
  if (productContext.answer_mode === 'approved_verbatim') {
    return 'AI đang bám câu chuẩn đã duyệt của sản phẩm này.'
  }
  if (cleanText(capability.send_capability) === 'manual_only') {
    return 'AI đã soạn nháp, nhưng kênh này vẫn phải gửi tay.'
  }
  return 'AI đang trả lời an toàn vì kho tri thức hiện có chưa đủ sát cho ngữ cảnh này.'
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
  if (!result) {
    setReason(
      'playgroundReasonKnowledge',
      payload.product_name || payload.order_code
        ? 'Đã có ngữ cảnh chờ test. Bấm Hỏi AI ngay để xem kho tri thức hiện tại đã đủ gần chưa.'
        : 'Chưa test nên chưa biết AI đã có câu đủ gần hay chưa.'
    )
    setReason('playgroundReasonPolicy', 'Chưa test nên chưa biết lượt này có qua được lớp an toàn hay không.')
    setReason('playgroundReasonChannel', 'Chưa test nên chưa xác định được kênh này tự động được hay phải gửi tay.')
    renderReasonSummary(null, payload)
    return
  }
  const knowledge = result.knowledge_match || {}
  const productContext = result.product_context || {}
  const policy = result.policy || {}
  const capability = result.capability || {}
  if (knowledge.matched) {
    setReason(
      'playgroundReasonKnowledge',
      knowledge.level === 'exact'
        ? 'Đủ, AI đã bám được đúng câu bạn từng dạy.'
        : 'Khá đủ, AI đã tìm thấy một câu đã dạy gần đúng để bám theo.'
    )
  } else if (productContext.answer_mode === 'approved_verbatim') {
    setReason('playgroundReasonKnowledge', 'Đủ, AI đang bám câu chuẩn đã duyệt của sản phẩm.')
  } else if ((productContext.approved_knowledge || []).length) {
    setReason('playgroundReasonKnowledge', 'Có ngữ cảnh sản phẩm nhưng chưa có câu dạy sát, nên AI vẫn đang soạn nháp.')
  } else {
    setReason('playgroundReasonKnowledge', 'Chưa đủ, AI đang tự soạn nháp theo ngữ cảnh hiện có.')
  }

  if (policy.policy_status === 'blocked') {
    setReason('playgroundReasonPolicy', 'Cần người xem lại vì vướng từ khóa cấm hoặc chính sách sàn.')
  } else if (policy.allowed_to_send === true) {
    setReason('playgroundReasonPolicy', 'Được phép tự trả lời ở lượt này.')
  } else {
    setReason('playgroundReasonPolicy', cleanText(policy.auto_reply_reason) || 'Cần người xem lại trước khi tự trả lời.')
  }

  if (['official_api', 'bridge'].includes(cleanText(capability.send_capability))) {
    setReason(
      'playgroundReasonChannel',
      policy.allowed_to_send === true
        ? 'Kênh này có thể gửi tự động.'
        : 'Kênh này gửi tự động được, nhưng lượt vừa test chưa đủ điều kiện.'
    )
  } else if (cleanText(capability.send_capability) === 'manual_only') {
    setReason('playgroundReasonChannel', 'Kênh này vẫn phải gửi tay.')
  } else {
    setReason('playgroundReasonChannel', 'Kênh này chưa có quyền gửi tự động thật.')
  }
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
  clearProductSelection()
  clearOrderSelection()
  setScopePanelVisible(false)
  setStatus('playgroundAskStatus', 'Chưa hỏi AI trong lượt này.', 'muted')
  setStatus('playgroundSaveStatus', 'Khi bạn bấm lưu, câu này sẽ vào bộ nhớ AI ngay.', 'muted')
  setReasonDetailsOpen(false)
  resetAnswerArea()
}

function buildKnowledgeTags(payload = currentPayload(), result = null) {
  const tags = ['Train trực tiếp', 'Chat nội bộ', scopeLabel(payload)]
  const match = result?.product_context?.match || {}
  const bindingMode = cleanText(state.selectedProduct?.binding_mode) || (payload.product_sku ? 'sku' : 'product_name')
  const resolvedSku = cleanText(match.sku || payload.product_sku)
  const resolvedName = cleanText(
    bindingMode === 'product_name'
      ? (payload.product_name || match.name || match.variation_name)
      : (match.variation_name || match.name || payload.product_name)
  )
  if (bindingMode !== 'product_name' && resolvedSku) tags.push(`SKU: ${resolvedSku}`)
  if (resolvedName) tags.push(`Mẫu: ${resolvedName}`)
  if (payload.order_code) tags.push('Ngữ cảnh đơn hàng')
  return [...new Set(tags.filter(Boolean))]
}

function validateCommonPayload(payload = currentPayload()) {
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

function parseSourceTags(entry = {}) {
  const tags = Array.isArray(entry.source_tags) ? entry.source_tags : []
  const skuTag = tags.find(tag => /^SKU:/i.test(tag))
  const modelTag = tags.find(tag => /^(Mẫu|Tên SP|Ten SP):/i.test(tag))
  return {
    product: skuTag || modelTag
      ? {
        sku: cleanText(String(skuTag || '').replace(/^SKU:/i, '')),
        name: cleanText(String(modelTag || '').replace(/^(Mẫu|Tên SP|Ten SP):/i, '')),
        binding_mode: skuTag ? 'sku' : 'product_name'
      }
      : null
  }
}

function recentMetaLine(entry = {}) {
  const parts = []
  if (entry.shop_id) parts.push(`Shop ${cleanText(entry.shop_id)}`)
  const tags = Array.isArray(entry.source_tags) ? entry.source_tags : []
  const skuTag = tags.find(tag => /^SKU:/i.test(tag))
  const modelTag = tags.find(tag => /^(Mẫu|Tên SP|Ten SP):/i.test(tag))
  if (skuTag) parts.push(cleanText(skuTag))
  else if (modelTag) parts.push(cleanText(modelTag))
  return parts.join(' · ') || 'Dùng chung toàn hệ thống'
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
  const channel = $('playgroundChannel')?.value || 'shopee'
  setStatus('playgroundRecentStatus', 'Đang đọc các câu đã dạy gần đây...', 'muted')
  try {
    const params = new URLSearchParams({
      channel,
      limit: '120'
    })
    const data = await chatApi(`/api/chat/ai/knowledge?${params.toString()}`)
    state.recentKnowledge = (Array.isArray(data.entries) ? data.entries : [])
      .slice()
      .sort((a, b) => nowSortValue(b.updated_at) - nowSortValue(a.updated_at))
      .slice(0, 8)
    renderRecentKnowledge()
    setStatus(
      'playgroundRecentStatus',
      state.recentKnowledge.length
        ? 'Bấm vào một dòng để nạp lại câu cũ rồi sửa nhanh nếu cần.'
        : 'Chưa có câu đã dạy nào trong kênh này.',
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
  $('playgroundChannel').value = cleanText(entry.channel) || $('playgroundChannel').value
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
  clearOrderSelection()
  renderSelectedProduct()
  renderSelectedOrder()
  state.lastResult = null
  setBadge('playgroundAnswerBadge', 'Đã nạp lại một câu cũ', 'muted')
  setBadge('playgroundAnswerSource', 'Bạn có thể sửa rồi lưu lại ngay')
  setStatus('playgroundAskStatus', 'Đã nạp một câu đã dạy gần đây. Bạn có thể hỏi lại hoặc sửa luôn.', 'ok')
  setStatus('playgroundSaveStatus', 'Bạn có thể sửa câu trả lời rồi bấm lưu để cập nhật bộ nhớ AI.', 'muted')
  renderScopeSummary()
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
  setStatus('playgroundAskStatus', 'AI đang đọc ngữ cảnh và soạn câu trả lời...', 'muted')
  try {
    const result = await chatApi('/api/chat/ai/suggest', {
      method: 'POST',
      body: JSON.stringify({
        question: payload.question,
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
  setStatus('playgroundSaveStatus', 'Đang lưu vào bộ nhớ AI...', 'muted')
  try {
    await chatApi('/api/chat/ai/knowledge', {
      method: 'POST',
      body: JSON.stringify({
        question: payload.question,
        answer: payload.answer,
        channel: payload.channel,
        shop_id: payload.shop_id,
        source: 'manual',
        approved_by: 'operator',
        intent: payload.intent,
        source_tags: buildKnowledgeTags(payload, state.lastResult)
      })
    })
    setStatus('playgroundSaveStatus', `Đã lưu xong theo phạm vi: ${scopeLabel(payload)}.`, 'ok')
    setBadge('playgroundAnswerBadge', 'Đã dạy xong', 'ok')
    renderScopeSummary(payload)
    renderReasons(state.lastResult, payload)
    toast('Đã dạy AI dùng luôn cho lần sau.')
    await loadSettingsSummary()
    await loadRecentKnowledge()
  } catch (error) {
    setStatus('playgroundSaveStatus', `Không lưu được: ${error.message}`, 'warn')
  }
}

async function handleChannelChange() {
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

  $('playgroundChannel')?.addEventListener('change', () => {
    handleChannelChange().catch(() => null)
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
