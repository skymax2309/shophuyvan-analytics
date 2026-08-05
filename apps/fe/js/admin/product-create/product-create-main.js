(() => {
  const app = document.getElementById('productCreateApp')
  const api = window.SHV_AUTH?.API || window.SHV_API || 'https://huyvan-worker-api.nghiemchihuy.workers.dev'
  if (new URLSearchParams(location.search).get('mode') === 'combo') {
    window.ProductComboCreate?.mount({ app, api })
    return
  }
  const state = {
    basic: { product_name: '', parent_sku: '', description: '', video_url: '', weight_g: '', length_cm: '', width_cm: '', height_cm: '' },
    tags: [],
    images: [],
    groups: [{ name: 'Phân loại', options: [] }],
    rows: [],
    pending: null,
    preview: null,
    busy: false
  }

  function esc(value) {
    return String(value ?? '').replace(/[&<>'"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[char]))
  }

  function message(text, isError = false) {
    const toast = document.getElementById('productCreateToast')
    toast.textContent = text
    toast.className = `product-create-toast is-visible${isError ? ' is-error' : ''}`
    window.setTimeout(() => { toast.className = 'product-create-toast' }, 3600)
  }

  function uniqueText(values) {
    const seen = new Set()
    return values.map(value => String(value || '').trim()).filter(value => {
      const key = value.toLocaleLowerCase('vi-VN')
      if (!value || seen.has(key)) return false
      seen.add(key)
      return true
    })
  }

  function nullableNumber(value) {
    const raw = String(value ?? '').trim()
    if (!raw) return null
    const parsed = Number(raw)
    return Number.isFinite(parsed) ? parsed : raw
  }

  function activeGroups() {
    return state.groups.filter(group => group.options.length)
  }

  function matrixLabels() {
    const groups = activeGroups()
    if (!groups.length) return [{ key: 'single', label: 'Sản phẩm đơn' }]
    if (groups.length === 1) return groups[0].options.map(option => ({ key: `one:${option}`, label: option }))
    const labels = []
    groups[0].options.forEach(first => groups[1].options.forEach(second => labels.push({ key: `two:${first}|${second}`, label: `${first} · ${second}` })))
    return labels
  }

  function ensureRows() {
    const oldRows = new Map(state.rows.map(row => [row.key, row]))
    const hasVariants = activeGroups().length > 0
    state.rows = matrixLabels().map(item => {
      const old = oldRows.get(item.key) || {}
      return {
        key: item.key,
        variant_name: item.label,
        sku: hasVariants ? (old.sku || '') : state.basic.parent_sku,
        image_url: old.image_url || '',
        sale_price: old.sale_price ?? '',
        cost_invoice: old.cost_invoice ?? '',
        cost_real: old.cost_real ?? '',
        stock_main: old.stock_main ?? '',
        stock_sub: old.stock_sub ?? '',
        min_stock: old.min_stock ?? ''
      }
    })
  }

  function tagPills(items, kind, groupIndex = -1) {
    return items.map((item, index) => `<span class="product-create-tag">${esc(item)}<button type="button" data-remove="${kind}" data-index="${index}"${groupIndex >= 0 ? ` data-group-index="${groupIndex}"` : ''} aria-label="Xóa ${esc(item)}">×</button></span>`).join('')
  }

  function basicCard() {
    const b = state.basic
    const media = state.images.map((image, index) => `<div class="product-create-media"><img src="${esc(image)}" alt="Ảnh sản phẩm ${index + 1}"><button type="button" data-remove-image="${index}" aria-label="Xóa ảnh ${index + 1}">×</button></div>`).join('')
    return `<section class="product-create-card" id="basic">
      <div class="product-create-card-heading"><div><h2>Thông tin cơ bản</h2><p>Thông tin này được lưu vào Product Master nội bộ.</p></div></div>
      <div class="product-create-field-grid">
        <label class="product-create-field is-full">Tên sản phẩm <input data-basic="product_name" value="${esc(b.product_name)}" placeholder="Ví dụ: Kệ để đồ nhà bếp" autocomplete="off"><span class="product-create-field-hint">Bắt buộc. Không dùng tên mặc định hoặc thử nghiệm.</span></label>
        <label class="product-create-field">SKU sản phẩm <input data-basic="parent_sku" value="${esc(b.parent_sku)}" placeholder="Ví dụ: KE-BEP-01" autocomplete="off"><span class="product-create-field-hint">SKU gốc của sản phẩm trong kho.</span></label>
        <label class="product-create-field">Video (nếu có) <input data-basic="video_url" value="${esc(b.video_url)}" placeholder="Dán liên kết video"></label>
        <label class="product-create-field is-full">Mô tả <textarea data-basic="description" placeholder="Mô tả ngắn để nhận diện và hỗ trợ bán hàng…">${esc(b.description)}</textarea></label>
        <div class="product-create-field is-full"><span>Ảnh sản phẩm</span><div class="product-create-media-list">${media}<label class="product-create-media-add">＋<br>Thêm ảnh<input type="file" data-upload="images" accept="image/*" multiple></label></div><span class="product-create-field-hint">Ảnh đầu tiên là ảnh đại diện. Tối đa 8 ảnh.</span></div>
      </div>
    </section>`
  }

  function tagsAndPackageCard() {
    const b = state.basic
    return `<section class="product-create-card" id="packaging">
      <div class="product-create-card-heading"><div><h2>Nhãn và đóng gói</h2><p>Giúp tìm nhanh sản phẩm và chuẩn bị thông tin vận chuyển khi cần.</p></div></div>
      <div class="product-create-field-grid">
        <label class="product-create-field is-full">Nhãn <input data-enter="tag" placeholder="Nhập nhãn rồi nhấn Enter"><span class="product-create-field-hint">Ví dụ: nhà bếp, hàng mới, dễ vỡ</span></label>
        <div class="product-create-tags is-full">${tagPills(state.tags, 'tag')}</div>
        <div class="product-create-field is-full"><span>Cân nặng và kích thước</span><div class="product-create-dimensions">
          <label class="product-create-field">Cân nặng (g)<input data-basic="weight_g" type="number" min="0" value="${esc(b.weight_g)}" placeholder="Để trống nếu chưa có"></label>
          <label class="product-create-field">Dài (cm)<input data-basic="length_cm" type="number" min="0" value="${esc(b.length_cm)}" placeholder="Để trống nếu chưa có"></label>
          <label class="product-create-field">Rộng (cm)<input data-basic="width_cm" type="number" min="0" value="${esc(b.width_cm)}" placeholder="Để trống nếu chưa có"></label>
          <label class="product-create-field">Cao (cm)<input data-basic="height_cm" type="number" min="0" value="${esc(b.height_cm)}" placeholder="Để trống nếu chưa có"></label>
        </div></div>
      </div>
    </section>`
  }

  function groupCard() {
    const groups = state.groups.map((group, index) => `<div class="product-create-group">
      <div class="product-create-group-head"><input data-group-name="${index}" value="${esc(group.name)}" placeholder="Tên nhóm, ví dụ: Màu sắc"><button type="button" class="product-create-btn${index === 0 ? ' is-danger' : ''}" data-group-action="${index === 0 ? 'clear' : 'remove'}" data-group-index="${index}">${index === 0 ? 'Xóa lựa chọn' : 'Bỏ nhóm 2'}</button></div>
      <div class="product-create-option-list">${tagPills(group.options, 'option', index)}</div>
      <input data-enter="option" data-group-index="${index}" placeholder="Nhập lựa chọn rồi nhấn Enter, ví dụ: Đỏ">
    </div>`).join('')
    return `<section class="product-create-card" id="variants">
      <div class="product-create-card-heading"><div><h2>Phân loại và dữ liệu SKU</h2><p>Tạo tối đa hai nhóm. Mỗi SKU giữ riêng giá, vốn, tồn và ngưỡng cảnh báo.</p></div></div>
      ${groups}
      ${state.groups.length < 2 ? '<button type="button" class="product-create-btn product-create-group-add" data-group-action="add">＋ Thêm nhóm phân loại 2</button>' : ''}
      <div class="product-create-bulk" aria-label="Thiết lập hàng loạt">
        <input id="bulkSalePrice" type="number" min="0" placeholder="Giá bán">
        <input id="bulkInvoiceCost" type="number" min="0" placeholder="Vốn HĐ">
        <input id="bulkRealCost" type="number" min="0" placeholder="Vốn thực">
        <input id="bulkMainStock" type="number" min="0" placeholder="Kho chính">
        <input id="bulkSubStock" type="number" min="0" placeholder="Kho phụ">
        <input id="bulkMinStock" type="number" min="0" placeholder="Cảnh báo tồn">
        <button type="button" class="product-create-btn" data-action="apply-bulk">Áp dụng</button>
      </div>
      ${skuTable()}
    </section>`
  }

  function skuTable() {
    const hasVariants = activeGroups().length > 0
    const rows = state.rows.map((row, index) => `<tr class="product-create-row" data-row-key="${esc(row.key)}">
      <td><label class="product-create-variant-image">${row.image_url ? `<img src="${esc(row.image_url)}" alt="Ảnh SKU ${index + 1}">` : 'Ảnh'}<input type="file" data-row-image="${esc(row.key)}" accept="image/*"></label></td>
      <td><input class="product-create-variant-name" data-row-field="variant_name" value="${esc(hasVariants ? row.variant_name : state.basic.product_name)}"${hasVariants ? ' readonly' : ' readonly'}></td>
      <td><input data-row-field="sale_price" type="number" min="0" value="${esc(row.sale_price)}" placeholder="—"></td>
      <td><input data-row-field="cost_invoice" type="number" min="0" value="${esc(row.cost_invoice)}" placeholder="—"></td>
      <td><input data-row-field="cost_real" type="number" min="0" value="${esc(row.cost_real)}" placeholder="—"></td>
      <td><input data-row-field="stock_main" type="number" min="0" step="1" value="${esc(row.stock_main)}" placeholder="—"></td>
      <td><input data-row-field="stock_sub" type="number" min="0" step="1" value="${esc(row.stock_sub)}" placeholder="—"></td>
      <td><input data-row-field="min_stock" type="number" min="0" step="1" value="${esc(row.min_stock)}" placeholder="—"></td>
      <td><input class="product-create-sku" data-row-field="sku" value="${esc(row.sku)}" placeholder="Nhập SKU"${hasVariants ? '' : ' readonly'} autocomplete="off"></td>
    </tr>`).join('')
    return `<div class="product-create-table-wrap"><table class="product-create-table"><thead><tr><th>Ảnh</th><th>Phân loại</th><th>Giá bán</th><th>Vốn HĐ</th><th>Vốn thực</th><th>Kho chính</th><th>Kho phụ</th><th>Cảnh báo tồn</th><th>Mã SKU</th></tr></thead><tbody>${rows}</tbody></table></div>
      <p class="product-create-note">Để trống một ô khi chưa có dữ liệu. Hệ thống giữ giá trị thiếu là “chưa có”, không tự đổi thành 0.</p>`
  }

  function sideCard() {
    const count = state.rows.length
    return `<aside class="product-create-side"><section class="product-create-card product-create-side-card"><div><h2>Lưu vào kho</h2><p>Xem lại toàn bộ SKU trước khi ghi.</p></div>
      <nav class="product-create-nav" aria-label="Đi tới phần"><a href="#basic">Thông tin cơ bản</a><a href="#packaging">Nhãn & đóng gói</a><a href="#variants">Phân loại & SKU</a></nav>
      <div class="product-create-summary"><div><span>Số SKU</span><strong>${count}</strong></div><div><span>Nhãn</span><strong>${state.tags.length}</strong></div><div><span>Đích lưu</span><strong>Kho nội bộ</strong></div></div>
      <button type="button" class="product-create-btn is-primary product-create-action" data-action="preview"${state.busy ? ' disabled' : ''}>${state.busy ? 'Đang xử lý…' : 'Xem trước để lưu'}</button>
    </section></aside>`
  }

  function previewModal() {
    if (!state.preview) return ''
    const summary = state.preview.summary || {}
    return `<div class="product-create-modal-backdrop" role="presentation"><section class="product-create-modal" role="dialog" aria-modal="true" aria-labelledby="productCreateDialogTitle">
      <h2 id="productCreateDialogTitle">Xác nhận lưu vào kho</h2><p>Hệ thống sẽ tạo sản phẩm và ${Number(summary.sku_count || 0)} SKU trong Kho nội bộ. Không có thao tác đăng, đẩy giá hoặc đẩy tồn lên sàn.</p>
      <div class="product-create-modal-summary"><div><span>Sản phẩm</span><strong>${esc(summary.product_name)}</strong></div><div><span>SKU gốc</span><strong>${esc(summary.parent_sku)}</strong></div><div><span>Số SKU</span><strong>${esc(summary.sku_count)}</strong></div><div><span>Nhãn</span><strong>${esc(summary.tags_count)}</strong></div></div>
      <div class="product-create-modal-actions"><button type="button" class="product-create-btn" data-action="close-preview">Quay lại</button><button type="button" class="product-create-btn is-primary" data-action="confirm"${state.busy ? ' disabled' : ''}>${state.busy ? 'Đang lưu…' : 'Xác nhận lưu'}</button></div>
    </section></div>`
  }

  function render() {
    ensureRows()
    app.innerHTML = `<div class="product-create-grid"><div class="product-create-form">${basicCard()}${tagsAndPackageCard()}${groupCard()}</div>${sideCard()}</div>${previewModal()}`
  }

  function buildPayload() {
    ensureRows()
    return {
      product_name: state.basic.product_name.trim(),
      parent_sku: state.basic.parent_sku.trim(),
      description: state.basic.description,
      video_url: state.basic.video_url.trim(),
      image_url: state.images[0] || '',
      images: state.images,
      tags: uniqueText(state.tags),
      weight_g: nullableNumber(state.basic.weight_g),
      length_cm: nullableNumber(state.basic.length_cm),
      width_cm: nullableNumber(state.basic.width_cm),
      height_cm: nullableNumber(state.basic.height_cm),
      variant_groups: activeGroups().map(group => ({ name: group.name.trim(), options: uniqueText(group.options) })),
      variants: state.rows.map(row => ({
        sku: row.sku.trim(), variant_name: row.variant_name.trim(), image_url: row.image_url,
        sale_price: nullableNumber(row.sale_price), cost_invoice: nullableNumber(row.cost_invoice), cost_real: nullableNumber(row.cost_real),
        stock_main: nullableNumber(row.stock_main), stock_sub: nullableNumber(row.stock_sub), min_stock: nullableNumber(row.min_stock)
      }))
    }
  }

  async function request(path, body) {
    const response = await fetch(`${api}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const payload = await response.json().catch(() => ({}))
    if (!response.ok || payload.status === 'error') throw new Error(payload.message || 'Không thể xử lý yêu cầu.')
    return payload
  }

  async function preview() {
    state.busy = true
    render()
    try {
      state.pending = buildPayload()
      state.preview = await request('/api/products/manual-create/preview', state.pending)
      render()
    } catch (error) {
      state.preview = null
      message(error.message || 'Không thể xem trước sản phẩm.', true)
      render()
    } finally {
      state.busy = false
      render()
    }
  }

  async function confirm() {
    if (!state.pending) return
    state.busy = true
    render()
    try {
      await request('/api/products/manual-create/confirm', { ...state.pending, confirmed: true })
      message('Đã lưu sản phẩm vào Kho nội bộ.')
      window.setTimeout(() => { location.href = 'sku.html' }, 800)
    } catch (error) {
      state.busy = false
      message(error.message || 'Không thể lưu sản phẩm.', true)
      render()
    }
  }

  function updateRow(target) {
    const tr = target.closest('[data-row-key]')
    const row = state.rows.find(item => item.key === tr?.dataset.rowKey)
    if (row) row[target.dataset.rowField] = target.value
  }

  function readFile(file, done) {
    const reader = new FileReader()
    reader.onload = () => done(String(reader.result || ''))
    reader.onerror = () => message('Không thể đọc ảnh đã chọn.', true)
    reader.readAsDataURL(file)
  }

  app.addEventListener('input', event => {
    const target = event.target
    if (target.dataset.basic) {
      state.basic[target.dataset.basic] = target.value
      if (target.dataset.basic === 'parent_sku' && !activeGroups().length) state.rows.forEach(row => { row.sku = target.value })
      return
    }
    if (target.dataset.groupName !== undefined) state.groups[Number(target.dataset.groupName)].name = target.value
    if (target.dataset.rowField) updateRow(target)
  })

  app.addEventListener('keydown', event => {
    const target = event.target
    if (event.key !== 'Enter' || !target.dataset.enter) return
    event.preventDefault()
    const value = target.value.trim()
    if (!value) return
    if (target.dataset.enter === 'tag') state.tags = uniqueText([...state.tags, value])
    if (target.dataset.enter === 'option') {
      const group = state.groups[Number(target.dataset.groupIndex)]
      group.options = uniqueText([...group.options, value])
    }
    render()
  })

  app.addEventListener('change', event => {
    const target = event.target
    if (target.dataset.upload === 'images') {
      Array.from(target.files || []).slice(0, Math.max(0, 8 - state.images.length)).forEach(file => readFile(file, image => { state.images.push(image); render() }))
    }
    if (target.dataset.rowImage) {
      const row = state.rows.find(item => item.key === target.dataset.rowImage)
      if (row && target.files?.[0]) readFile(target.files[0], image => { row.image_url = image; render() })
    }
  })

  app.addEventListener('click', event => {
    const target = event.target.closest('button, [data-remove-image]')
    if (!target) return
    if (target.dataset.removeImage !== undefined) { state.images.splice(Number(target.dataset.removeImage), 1); render(); return }
    if (target.dataset.remove === 'tag') { state.tags.splice(Number(target.dataset.index), 1); render(); return }
    if (target.dataset.remove === 'option') { state.groups[Number(target.dataset.groupIndex)].options.splice(Number(target.dataset.index), 1); render(); return }
    if (target.dataset.groupAction === 'add') { state.groups.push({ name: 'Nhóm phân loại 2', options: [] }); render(); return }
    if (target.dataset.groupAction === 'remove') { state.groups.splice(Number(target.dataset.groupIndex), 1); render(); return }
    if (target.dataset.groupAction === 'clear') { state.groups[0].options = []; render(); return }
    if (target.dataset.action === 'apply-bulk') {
      const values = { sale_price: app.querySelector('#bulkSalePrice').value, cost_invoice: app.querySelector('#bulkInvoiceCost').value, cost_real: app.querySelector('#bulkRealCost').value, stock_main: app.querySelector('#bulkMainStock').value, stock_sub: app.querySelector('#bulkSubStock').value, min_stock: app.querySelector('#bulkMinStock').value }
      state.rows.forEach(row => Object.entries(values).forEach(([field, value]) => { if (value !== '') row[field] = value }))
      render(); return
    }
    if (target.dataset.action === 'preview') preview()
    if (target.dataset.action === 'close-preview') { state.preview = null; render() }
    if (target.dataset.action === 'confirm') confirm()
  })

  render()
})()
