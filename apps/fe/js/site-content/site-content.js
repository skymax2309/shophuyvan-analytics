import { API } from '../oms-dashboard/oms-api.js'

const state = {
  posts: [],
  vouchers: [],
  productOverrides: [],
  productSearchResults: [],
  productOverridesLoaded: false,
  activeTab: 'posts',
  loading: false
}

let productSearchAbort = null
let productSearchTimer = null

function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

function escapeHtml(value) {
  return cleanText(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function numberText(value) {
  return Number(value || 0).toLocaleString('vi-VN')
}

function metricValue(...values) {
  for (const value of values) {
    const number = Number(value)
    if (Number.isFinite(number)) return number
  }
  return 0
}

function field(id) {
  return document.getElementById(id)
}

function setNotice(message, tone = 'info') {
  const box = field('siteNotice')
  if (!box) return
  box.dataset.tone = tone
  box.innerHTML = `<strong>${escapeHtml(message)}</strong>`
}

function setBusy(button, busy, text) {
  if (!button) return
  button.disabled = Boolean(busy)
  if (text) button.textContent = text
}

async function readJson(path, options = {}) {
  const method = String(options.method || 'GET').toUpperCase()
  const requestUrl = new URL(path, API)
  if (method === 'GET') requestUrl.searchParams.set('_site_admin_read', String(Date.now()))
  const response = await fetch(requestUrl.toString(), {
    cache: 'no-store',
    ...options
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(data.error || data.message || `HTTP ${response.status}`)
  return data
}

function splitLines(value) {
  return cleanText(value)
    .split(/\n|,/)
    .map(item => cleanText(item))
    .filter(Boolean)
}

function toLocalDateInput(value) {
  const text = cleanText(value)
  if (!text) return ''
  const date = new Date(text)
  if (Number.isNaN(date.getTime())) return ''
  const pad = number => String(number).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function fromLocalDateInput(value) {
  const text = cleanText(value)
  if (!text) return ''
  const date = new Date(text)
  return Number.isNaN(date.getTime()) ? '' : date.toISOString()
}

function badge(status) {
  const labels = {
    published: 'Đã đăng',
    draft: 'Nháp',
    hidden: 'Đã ẩn',
    active: 'Đang chạy',
    override_active: 'Đang áp dụng',
    inactive: 'Tạm ngưng',
    paused: 'Tạm dừng',
    expired: 'Hết hạn'
  }
  return `<span class="site-badge" data-status="${escapeHtml(status)}">${escapeHtml(labels[status] || status || '-')}</span>`
}

function renderSummary(summary = {}) {
  const values = [
    ['Bài đã đăng', summary.posts_published],
    ['Bài nháp', summary.posts_draft],
    ['Voucher đang chạy', summary.vouchers_active],
    ['Lượt dùng voucher', summary.voucher_redemptions],
    ['Khách có điểm', summary.loyalty_customers],
    ['Điểm đang lưu', summary.loyalty_points_balance]
  ]
  const root = field('siteSummary')
  if (!root) return
  root.innerHTML = values.map(([label, value]) => `
    <div>
      <span>${escapeHtml(label)}</span>
      <b>${numberText(value)}</b>
    </div>
  `).join('')
}

function renderPosts() {
  const root = field('postList')
  if (!root) return
  if (!state.posts.length) {
    root.innerHTML = '<div class="site-empty">Chưa có bài viết website.</div>'
    return
  }
  root.innerHTML = state.posts.map(post => `
    <article class="site-item">
      <div class="site-thumb">${post.cover_image_url ? `<img src="${escapeHtml(post.cover_image_url)}" alt="">` : '<span>Ảnh</span>'}</div>
      <div class="site-item-main">
        <div class="site-item-title">
          <b>${escapeHtml(post.title)}</b>
          ${badge(post.status)}
        </div>
        <p>${escapeHtml(post.excerpt || 'Chưa có mô tả ngắn.')}</p>
        <small>${escapeHtml(post.slug)} · ${escapeHtml(post.updated_at || post.created_at || '')}</small>
      </div>
      <button type="button" class="site-ghost-btn" data-action="edit-post" data-id="${escapeHtml(post.id)}">Sửa</button>
    </article>
  `).join('')
}

function renderVoucherSelect() {
  const select = field('redeemVoucher')
  if (!select) return
  const options = state.vouchers
    .filter(item => item.status === 'active')
    .map(item => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.code)} - ${escapeHtml(item.title)}</option>`)
  select.innerHTML = options.length ? options.join('') : '<option value="">Chưa có voucher đang chạy</option>'
}

function voucherValueText(item) {
  if (item.voucher_type === 'percent') return `${numberText(item.discount_value)}%`
  if (item.voucher_type === 'free_ship') return 'Hỗ trợ phí ship'
  if (item.voucher_type === 'gift') return 'Tặng quà'
  if (item.voucher_type === 'manual') return 'Tư vấn thủ công'
  return `${numberText(item.discount_value)}đ`
}

function renderVouchers() {
  const root = field('voucherList')
  if (!root) return
  renderVoucherSelect()
  if (!state.vouchers.length) {
    root.innerHTML = '<div class="site-empty">Chưa có voucher website.</div>'
    return
  }
  root.innerHTML = state.vouchers.map(item => `
    <article class="site-item">
      <div class="site-code">${escapeHtml(item.code)}</div>
      <div class="site-item-main">
        <div class="site-item-title">
          <b>${escapeHtml(item.title)}</b>
          ${badge(item.status)}
        </div>
        <p>${escapeHtml(item.description || item.public_note || 'Chưa có mô tả.')}</p>
        <small>${voucherValueText(item)} · Đã dùng ${numberText(item.used_count)} lượt</small>
      </div>
      <button type="button" class="site-ghost-btn" data-action="edit-voucher" data-id="${escapeHtml(item.id)}">Sửa</button>
    </article>
  `).join('')
}

async function loadSummary() {
  const data = await readJson('/api/site-admin/summary')
  renderSummary(data.summary || {})
}

async function loadPosts() {
  const status = cleanText(field('postFilter')?.value)
  const query = new URLSearchParams({ limit: '100' })
  if (status) query.set('status', status)
  const data = await readJson(`/api/site-admin/posts?${query.toString()}`)
  state.posts = Array.isArray(data.posts) ? data.posts : []
  renderPosts()
}

async function loadVouchers() {
  const status = cleanText(field('voucherFilter')?.value)
  const query = new URLSearchParams({ limit: '100' })
  if (status) query.set('status', status)
  const data = await readJson(`/api/site-admin/vouchers?${query.toString()}`)
  state.vouchers = Array.isArray(data.vouchers) ? data.vouchers : []
  renderVouchers()
}

async function loadProductOverrides() {
  const status = cleanText(field('productOverrideFilter')?.value || 'all')
  const query = new URLSearchParams({ status: status || 'all', limit: '100' })
  const data = await readJson(`/api/site-admin/product-overrides?${query.toString()}`)
  state.productOverrides = Array.isArray(data.overrides) ? data.overrides : []
  state.productOverridesLoaded = true
  renderProductOverrides()
}

async function loadAll() {
  await Promise.all([loadSummary(), loadPosts(), loadVouchers()])
}

function resetPostForm() {
  field('postForm')?.reset()
  field('postId').value = ''
  field('btnSavePost').textContent = 'Lưu bài viết'
}

function resetVoucherForm() {
  field('voucherForm')?.reset()
  field('voucherId').value = ''
  field('voucherValue').value = '0'
  field('voucherMinOrder').value = '0'
  field('voucherMaxDiscount').value = '0'
  field('voucherPointCost').value = '0'
  field('btnSaveVoucher').textContent = 'Lưu voucher'
}

function resetProductOverrideForm() {
  field('productOverrideForm')?.reset()
  field('ovGroupKey').value = ''
  field('btnSaveOverride').disabled = true
  field('ovSelectedCard').innerHTML = '<div class="site-empty">Chưa chọn sản phẩm. Tìm và bấm chọn ở trên.</div>'
}

function fillPostForm(id) {
  const post = state.posts.find(item => item.id === id)
  if (!post) return
  field('postId').value = post.id
  field('postTitle').value = post.title || ''
  field('postSlug').value = post.slug || ''
  field('postStatus').value = post.status || 'draft'
  field('postExcerpt').value = post.excerpt || ''
  field('postCover').value = post.cover_image_url || ''
  field('postGallery').value = Array.isArray(post.gallery) ? post.gallery.join('\n') : ''
  field('postContent').value = post.content_html || ''
  field('btnSavePost').textContent = 'Cập nhật bài viết'
  field('postTitle')?.focus()
}

function fillVoucherForm(id) {
  const item = state.vouchers.find(voucher => voucher.id === id)
  if (!item) return
  field('voucherId').value = item.id
  field('voucherCode').value = item.code || ''
  field('voucherTitle').value = item.title || ''
  field('voucherType').value = item.voucher_type || 'fixed'
  field('voucherValue').value = item.discount_value || 0
  field('voucherMinOrder').value = item.min_order_value || 0
  field('voucherMaxDiscount').value = item.max_discount_value || 0
  field('voucherPointCost').value = item.point_cost || 0
  field('voucherUsageLimit').value = item.usage_limit ?? ''
  field('voucherUsagePerCustomer').value = item.usage_per_customer ?? ''
  field('voucherStartsAt').value = toLocalDateInput(item.starts_at)
  field('voucherEndsAt').value = toLocalDateInput(item.ends_at)
  field('voucherStatus').value = item.status || 'draft'
  field('voucherPublicNote').value = item.public_note || ''
  field('voucherInternalNote').value = item.internal_note || ''
  field('btnSaveVoucher').textContent = 'Cập nhật voucher'
  field('voucherCode')?.focus()
}

function productImage(product = {}) {
  if (product.image) return product.image
  if (Array.isArray(product.images) && product.images[0]) return product.images[0]
  return ''
}

function productMetrics(product = {}) {
  const variants = metricValue(product.variant_count, Array.isArray(product.variants) ? product.variants.length : 0)
  const sold = metricValue(product.sold, product.sold_count, product.total_sold)
  const reviews = metricValue(product.rating_count, product.review_count)
  const rating = metricValue(product.rating, product.rating_avg)
  return `${numberText(variants)} phân loại · Đã bán ${numberText(sold)} · ${rating ? `${numberText(rating)} sao · ` : ''}${numberText(reviews)} đánh giá`
}

function renderProductMiniCard(product = {}, existing = null, selectable = true) {
  const image = productImage(product)
  const title = cleanText(product.title || product.name || 'Sản phẩm chưa có tên')
  const groupKey = cleanText(product.product_group_key)
  return `
    <article class="site-item site-product-pick-card"${selectable ? ` data-action="pick-product" data-key="${escapeHtml(groupKey)}"` : ''}>
      <div class="site-thumb">${image ? `<img src="${escapeHtml(image)}" alt="">` : '<span>Ảnh</span>'}</div>
      <div class="site-item-main">
        <div class="site-item-title">
          <b>${escapeHtml(title)}</b>
          ${existing ? badge(existing.status === 'active' ? 'override_active' : existing.status) : ''}
        </div>
        <p>${escapeHtml(productMetrics(product))}</p>
        <small class="site-group-key">Mã nhóm: ${escapeHtml(groupKey || 'chưa có')}</small>
      </div>
      ${selectable ? '<button type="button" class="site-ghost-btn">Chọn</button>' : ''}
    </article>
  `
}

function renderProductSearchResults(products = []) {
  const root = field('productSearchResults')
  if (!root) return
  if (!products.length) {
    root.hidden = false
    root.innerHTML = '<div class="site-empty">Không tìm thấy sản phẩm phù hợp.</div>'
    return
  }
  root.hidden = false
  root.innerHTML = products.map(product => {
    const existing = state.productOverrides.find(item => item.group_key === product.product_group_key)
    return renderProductMiniCard(product, existing)
  }).join('')
}

async function searchProductGroups(query) {
  if (productSearchAbort) productSearchAbort.abort()
  productSearchAbort = new AbortController()
  const params = new URLSearchParams({ q: query, limit: '10', compact: '1' })
  const data = await readJson(`/api/core/products/public-catalog?${params.toString()}`, {
    signal: productSearchAbort.signal
  })
  return Array.isArray(data.products) ? data.products : []
}

async function runProductSearch(value) {
  const query = cleanText(value)
  const root = field('productSearchResults')
  if (query.length < 2) {
    if (root) root.hidden = true
    return
  }
  if (root) {
    root.hidden = false
    root.innerHTML = '<div class="site-empty">Đang tìm sản phẩm...</div>'
  }
  try {
    if (!state.productOverridesLoaded) await loadProductOverrides()
    const products = await searchProductGroups(query)
    state.productSearchResults = products
    renderProductSearchResults(products)
  } catch (error) {
    if (error.name !== 'AbortError') setNotice(error.message, 'error')
  }
}

function selectProductGroup(groupKey) {
  const product = state.productSearchResults.find(item => item.product_group_key === groupKey)
  if (!product) return
  const existing = state.productOverrides.find(item => item.group_key === groupKey)
  field('ovGroupKey').value = groupKey
  field('ovTitle').value = existing?.public_title || product.title || product.name || ''
  field('ovSlug').value = existing?.public_slug || ''
  field('ovStatus').value = existing?.status || 'active'
  field('ovNote').value = existing?.admin_note || ''
  field('ovSelectedCard').innerHTML = renderProductMiniCard(product, existing, false)
  field('btnSaveOverride').disabled = false
  field('productSearchResults').hidden = true
  field('ovTitle')?.focus()
}

function fillProductOverrideForm(groupKey) {
  const override = state.productOverrides.find(item => item.group_key === groupKey)
  if (!override) return
  field('ovGroupKey').value = override.group_key
  field('ovTitle').value = override.public_title || ''
  field('ovSlug').value = override.public_slug || ''
  field('ovStatus').value = override.status || 'active'
  field('ovNote').value = override.admin_note || ''
  field('ovSelectedCard').innerHTML = `
    <div class="site-selected-summary">
      <span>Đang sửa sản phẩm đã đổi tên</span>
      <b>${escapeHtml(override.public_title || 'Chưa đặt tiêu đề')}</b>
      <small class="site-group-key">Mã nhóm: ${escapeHtml(override.group_key)}</small>
    </div>
  `
  field('btnSaveOverride').disabled = false
  field('ovTitle')?.focus()
}

function renderProductOverrides() {
  const root = field('productOverrideList')
  if (!root) return
  if (!state.productOverrides.length) {
    root.innerHTML = '<div class="site-empty">Chưa có sản phẩm nào được đổi tên.</div>'
    return
  }
  root.innerHTML = state.productOverrides.map(item => `
    <article class="site-item">
      <div class="site-item-main">
        <div class="site-item-title">
          <b>${escapeHtml(item.public_title || 'Chưa đặt tiêu đề')}</b>
          ${badge(item.status === 'active' ? 'override_active' : item.status)}
        </div>
        <p>${escapeHtml(item.public_slug || 'Chưa đặt đường dẫn riêng.')}</p>
        <small class="site-group-key">Mã nhóm: ${escapeHtml(item.group_key)} · Cập nhật ${escapeHtml(item.updated_at || '')}</small>
      </div>
      <button type="button" class="site-ghost-btn" data-action="edit-override" data-key="${escapeHtml(item.group_key)}">Sửa</button>
    </article>
  `).join('')
}

async function savePost(event) {
  event.preventDefault()
  const button = field('btnSavePost')
  const id = cleanText(field('postId')?.value)
  const body = {
    title: field('postTitle').value,
    slug: field('postSlug').value,
    status: field('postStatus').value,
    excerpt: field('postExcerpt').value,
    cover_image_url: field('postCover').value,
    gallery: splitLines(field('postGallery').value),
    content_html: field('postContent').value
  }
  setBusy(button, true, 'Đang lưu...')
  try {
    await readJson(id ? `/api/site-admin/posts/${encodeURIComponent(id)}` : '/api/site-admin/posts', {
      method: id ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
    resetPostForm()
    await Promise.all([loadSummary(), loadPosts()])
    setNotice('Đã lưu bài viết website.', 'success')
  } catch (error) {
    setNotice(error.message, 'error')
  } finally {
    setBusy(button, false, cleanText(field('postId')?.value) ? 'Cập nhật bài viết' : 'Lưu bài viết')
  }
}

async function saveVoucher(event) {
  event.preventDefault()
  const button = field('btnSaveVoucher')
  const id = cleanText(field('voucherId')?.value)
  const body = {
    code: field('voucherCode').value,
    title: field('voucherTitle').value,
    voucher_type: field('voucherType').value,
    discount_value: field('voucherValue').value,
    min_order_value: field('voucherMinOrder').value,
    max_discount_value: field('voucherMaxDiscount').value,
    point_cost: field('voucherPointCost').value,
    usage_limit: field('voucherUsageLimit').value,
    usage_per_customer: field('voucherUsagePerCustomer').value,
    starts_at: fromLocalDateInput(field('voucherStartsAt').value),
    ends_at: fromLocalDateInput(field('voucherEndsAt').value),
    status: field('voucherStatus').value,
    public_note: field('voucherPublicNote').value,
    internal_note: field('voucherInternalNote').value
  }
  setBusy(button, true, 'Đang lưu...')
  try {
    await readJson(id ? `/api/site-admin/vouchers/${encodeURIComponent(id)}` : '/api/site-admin/vouchers', {
      method: id ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
    resetVoucherForm()
    await Promise.all([loadSummary(), loadVouchers()])
    setNotice('Đã lưu voucher website.', 'success')
  } catch (error) {
    setNotice(error.message, 'error')
  } finally {
    setBusy(button, false, cleanText(field('voucherId')?.value) ? 'Cập nhật voucher' : 'Lưu voucher')
  }
}

async function redeemVoucher(event) {
  event.preventDefault()
  const button = field('btnRedeemVoucher')
  const id = cleanText(field('redeemVoucher')?.value)
  if (!id) {
    setNotice('Chưa có voucher đang chạy để ghi nhận.', 'error')
    return
  }
  setBusy(button, true, 'Đang ghi nhận...')
  try {
    await readJson(`/api/site-admin/vouchers/${encodeURIComponent(id)}/redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        phone: field('redeemPhone').value,
        customer_name: field('redeemName').value,
        order_ref: field('redeemOrder').value,
        note: field('redeemOrder').value
      })
    })
    field('redeemForm')?.reset()
    await Promise.all([loadSummary(), loadVouchers()])
    setNotice('Đã ghi nhận lượt dùng voucher.', 'success')
  } catch (error) {
    setNotice(error.message, 'error')
  } finally {
    setBusy(button, false, 'Ghi nhận sử dụng')
  }
}

async function saveProductOverride(event) {
  event.preventDefault()
  const button = field('btnSaveOverride')
  const groupKey = cleanText(field('ovGroupKey')?.value)
  if (!groupKey) {
    setNotice('Vui lòng chọn sản phẩm trước khi lưu.', 'error')
    return
  }
  setBusy(button, true, 'Đang lưu...')
  try {
    await readJson('/api/site-admin/product-overrides', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        group_key: groupKey,
        public_title: field('ovTitle').value,
        public_slug: field('ovSlug').value,
        status: field('ovStatus').value,
        admin_note: field('ovNote').value
      })
    })
    await loadProductOverrides()
    setNotice('Đã lưu tên sản phẩm trên website.', 'success')
  } catch (error) {
    setNotice(error.message, 'error')
  } finally {
    setBusy(button, false, 'Lưu tên sản phẩm')
  }
}

function renderLoyalty(account = {}) {
  const balance = account.balance || {}
  const ledger = Array.isArray(account.ledger) ? account.ledger : []
  field('loyaltyBalance').innerHTML = `
    <span>${escapeHtml(balance.customer_name || balance.phone || balance.customer_key || 'Khách đã chọn')}</span>
    <b>${numberText(balance.points_balance)} điểm</b>
    <small>Đã cộng ${numberText(balance.total_earned)} · Đã trừ ${numberText(balance.total_spent)}</small>
  `
  const root = field('loyaltyLedger')
  if (!ledger.length) {
    root.innerHTML = '<div class="site-empty">Khách này chưa có lịch sử điểm.</div>'
    return
  }
  root.innerHTML = ledger.map(row => `
    <article class="site-ledger-row">
      <div>
        <b>${row.points_delta > 0 ? '+' : ''}${numberText(row.points_delta)} điểm</b>
        <span>${escapeHtml(row.reason || row.note || 'Cập nhật thủ công')}</span>
      </div>
      <small>${escapeHtml(row.created_at || '')}</small>
    </article>
  `).join('')
}

async function lookupLoyalty(phone) {
  const key = cleanText(phone || field('loyaltyLookupPhone')?.value || field('loyaltyPhone')?.value)
  if (!key) {
    setNotice('Vui lòng nhập số điện thoại để xem điểm.', 'error')
    return
  }
  const query = new URLSearchParams({ phone: key })
  const data = await readJson(`/api/site-admin/loyalty?${query.toString()}`)
  renderLoyalty(data)
}

async function lookupLoyaltySubmit(event) {
  event.preventDefault()
  try {
    await lookupLoyalty()
    setNotice('Đã tải lịch sử điểm.', 'success')
  } catch (error) {
    setNotice(error.message, 'error')
  }
}

async function saveLoyalty(event) {
  event.preventDefault()
  const button = field('btnSaveLoyalty')
  setBusy(button, true, 'Đang cập nhật...')
  try {
    const data = await readJson('/api/site-admin/loyalty/ledger', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        phone: field('loyaltyPhone').value,
        customer_name: field('loyaltyName').value,
        points_delta: field('loyaltyDelta').value,
        reason: field('loyaltyReason').value,
        note: field('loyaltyNote').value
      })
    })
    renderLoyalty(data)
    await loadSummary()
    setNotice('Đã cập nhật điểm thành viên.', 'success')
  } catch (error) {
    setNotice(error.message, 'error')
  } finally {
    setBusy(button, false, 'Cập nhật điểm')
  }
}

function switchTab(tab) {
  state.activeTab = tab
  document.querySelectorAll('[data-site-tab]').forEach(button => {
    button.classList.toggle('is-active', button.dataset.siteTab === tab)
  })
  document.querySelectorAll('[data-site-panel]').forEach(panel => {
    panel.classList.toggle('is-active', panel.dataset.sitePanel === tab)
  })
  if (tab === 'products' && !state.productOverridesLoaded) {
    loadProductOverrides().catch(error => setNotice(error.message, 'error'))
  }
}

document.querySelectorAll('[data-site-tab]').forEach(button => {
  button.addEventListener('click', () => switchTab(button.dataset.siteTab))
})

document.addEventListener('click', event => {
  const action = event.target?.closest?.('[data-action]')
  if (!action) return
  const id = action.dataset.id
  if (action.dataset.action === 'edit-post') fillPostForm(id)
  if (action.dataset.action === 'edit-voucher') fillVoucherForm(id)
  if (action.dataset.action === 'pick-product') selectProductGroup(action.dataset.key)
  if (action.dataset.action === 'edit-override') fillProductOverrideForm(action.dataset.key)
})

field('postForm')?.addEventListener('submit', savePost)
field('productOverrideForm')?.addEventListener('submit', saveProductOverride)
field('productSearchForm')?.addEventListener('submit', event => {
  event.preventDefault()
  runProductSearch(field('productSearchInput')?.value)
})
field('voucherForm')?.addEventListener('submit', saveVoucher)
field('redeemForm')?.addEventListener('submit', redeemVoucher)
field('loyaltyForm')?.addEventListener('submit', saveLoyalty)
field('loyaltyLookupForm')?.addEventListener('submit', lookupLoyaltySubmit)
field('btnResetPost')?.addEventListener('click', resetPostForm)
field('btnResetOverride')?.addEventListener('click', resetProductOverrideForm)
field('btnResetVoucher')?.addEventListener('click', resetVoucherForm)
field('btnReloadPosts')?.addEventListener('click', loadPosts)
field('btnReloadProductOverrides')?.addEventListener('click', loadProductOverrides)
field('btnReloadVouchers')?.addEventListener('click', loadVouchers)
field('postFilter')?.addEventListener('change', loadPosts)
field('productOverrideFilter')?.addEventListener('change', loadProductOverrides)
field('voucherFilter')?.addEventListener('change', loadVouchers)
field('productSearchInput')?.addEventListener('input', event => {
  clearTimeout(productSearchTimer)
  productSearchTimer = setTimeout(() => runProductSearch(event.target.value), 300)
})

loadAll().catch(error => {
  setNotice(`Không tải được dữ liệu website: ${error.message}`, 'error')
})
