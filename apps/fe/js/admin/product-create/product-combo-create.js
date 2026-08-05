(() => {
  function esc(value) {
    return String(value ?? '').replace(/[&<>'"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[char]))
  }

  function number(value) {
    return value === null || value === undefined || value === '' ? 'Chưa có' : new Intl.NumberFormat('vi-VN').format(value)
  }

  function mount({ app, api }) {
    const state = {
      basic: { product_name: '', sku: '', sale_price: '', description: '' },
      tags: [], components: [], images: [], pendingImages: [], transientMedia: new Map(),
      search: '', results: [], pending: null, preview: null, busy: false
    }

    function message(text, isError = false) {
      const toast = document.getElementById('productCreateToast')
      toast.textContent = text
      toast.className = `product-create-toast is-visible${isError ? ' is-error' : ''}`
      window.setTimeout(() => { toast.className = 'product-create-toast' }, 3600)
    }

    function tags() {
      return state.tags.map((tag, index) => `<span class="product-create-tag">${esc(tag)}<button type="button" data-remove-tag="${index}" aria-label="Xóa ${esc(tag)}">×</button></span>`).join('')
    }

    function imageTiles() {
      const stored = state.images.map(url => `<div class="product-create-image-tile"><img src="${esc(url)}" alt="Ảnh Combo"><button type="button" data-remove-image="${esc(url)}">Xóa</button></div>`)
      const pending = state.pendingImages.map(item => `<div class="product-create-image-tile is-pending"><img src="${esc(item.preview)}" alt="${esc(item.file.name)}"><small>Chờ tải lên</small><button type="button" data-remove-image="${esc(item.id)}">Xóa</button></div>`)
      return [...stored, ...pending].join('') || '<p class="product-create-combo-empty">Chưa có ảnh. Chọn ảnh từ máy tính nếu cần.</p>'
    }

    function componentRows() {
      if (!state.components.length) return '<p class="product-create-combo-empty">Chưa có SKU thành phần. Hãy tìm và thêm sản phẩm từ Kho nội bộ.</p>'
      return state.components.map((item, index) => `<div class="product-create-combo-component"><div><strong>${esc(item.product_name)}</strong><small>${esc(item.sku)}</small></div><label>Số lượng<input data-component-qty="${index}" type="number" min="1" step="1" value="${item.qty}"></label><button type="button" data-remove-component="${index}">Xóa</button></div>`).join('')
    }

    function searchRows() {
      if (!state.search) return ''
      if (!state.results.length) return '<p class="product-create-combo-empty">Không tìm thấy SKU phù hợp.</p>'
      return state.results.map(item => `<button type="button" class="product-create-combo-search-row" data-add-component="${esc(item.sku)}"><span><strong>${esc(item.product_name)}</strong><small>${esc(item.sku)}</small></span><b>＋</b></button>`).join('')
    }

    function previewComponents() {
      const components = state.preview?.components || []
      if (!components.length) return ''
      return `<div class="product-create-combo-preview-table"><div class="is-head"><span>SKU thành phần</span><span>SL</span><span>Giá bán</span><span>Giá vốn</span><span>Tồn khả dụng</span></div>${components.map(item => `<div><span><b>${esc(item.product_name)}</b><small>${esc(item.sku)}</small></span><span>${number(item.qty)}</span><span>${number(item.sale_price)} đ</span><span>${number(item.cost_real)} đ</span><span>${number(item.stock_total)}</span></div>`).join('')}</div>`
    }

    function previewModal() {
      if (!state.preview) return ''
      const summary = state.preview.summary || {}
      return `<div class="product-create-modal-backdrop" role="presentation"><section class="product-create-modal product-create-combo-preview-modal" role="dialog" aria-modal="true" aria-labelledby="comboCreateDialogTitle"><h2 id="comboCreateDialogTitle">Xác nhận lưu Combo</h2><p>Chỉ ghi vào Kho nội bộ sau khi xác nhận. Không đăng, đẩy giá hoặc đẩy tồn lên sàn.</p><div class="product-create-modal-summary"><div><span>Tên Combo</span><strong>${esc(summary.product_name)}</strong></div><div><span>SKU Combo</span><strong>${esc(summary.sku)}</strong></div><div><span>Giá bán</span><strong>${number(summary.sale_price)} đ</strong></div><div><span>Giá vốn thực</span><strong>${number(summary.cost_real)} đ</strong></div><div><span>Tồn Combo</span><strong>${number(summary.stock_total)}</strong></div><div><span>SKU thành phần</span><strong>${number(summary.component_count)}</strong></div></div>${previewComponents()}<div class="product-create-modal-actions"><button type="button" class="product-create-btn" data-action="close-preview">Quay lại</button><button type="button" class="product-create-btn is-primary" data-action="confirm"${state.busy ? ' disabled' : ''}>${state.busy ? 'Đang lưu…' : 'Xác nhận lưu'}</button></div></section></div>`
    }

    function render() {
      const basic = state.basic
      app.innerHTML = `<div class="product-create-grid product-create-combo-grid"><div class="product-create-form"><section class="product-create-card" id="basic"><div class="product-create-card-heading"><div><p class="product-create-eyebrow">Tạo sản phẩm Combo</p><h2>Thông tin Combo</h2><p>Chọn SKU thành phần đã có trong Kho nội bộ. Giá, vốn và tồn được tính tại Product/Warehouse Core.</p></div></div><div class="product-create-field-grid"><label class="product-create-field is-full">Tên sản phẩm Combo<input data-basic="product_name" value="${esc(basic.product_name)}" placeholder="Ví dụ: Combo kệ bếp 3 món" autocomplete="off"></label><label class="product-create-field">SKU Combo<input data-basic="sku" value="${esc(basic.sku)}" placeholder="Ví dụ: COMBO-KE-01" autocomplete="off"></label><label class="product-create-field">Giá bán ghi đè<input data-basic="sale_price" type="number" min="0" value="${esc(basic.sale_price)}" placeholder="Để trống để tính từ thành phần"></label><label class="product-create-field is-full">Mô tả<textarea data-basic="description" placeholder="Mô tả ngắn về Combo">${esc(basic.description)}</textarea></label></div><div class="product-create-combo-images"><label class="product-create-field is-full">Ảnh Combo<input data-combo-image-upload type="file" accept="image/jpeg,image/png,image/webp" multiple></label><div class="product-create-image-grid">${imageTiles()}</div></div></section><section class="product-create-card" id="components"><div class="product-create-card-heading"><div><h2>SKU thành phần</h2><p>Chỉ chọn SKU hàng đơn trong Kho nội bộ; không tạo Combo lồng nhau.</p></div></div><label class="product-create-field">Tìm SKU hoặc tên sản phẩm<input data-component-search value="${esc(state.search)}" placeholder="Nhập để tìm trong Kho nội bộ" autocomplete="off"></label><div class="product-create-combo-search-results">${searchRows()}</div><div class="product-create-combo-components">${componentRows()}</div></section><section class="product-create-card" id="labels"><div class="product-create-card-heading"><div><h2>Nhãn</h2><p>Nhập nhãn rồi nhấn Enter.</p></div></div><label class="product-create-field">Nhãn<input data-enter-tag placeholder="Ví dụ: nhà bếp, combo, hàng mới"></label><div class="product-create-tags">${tags()}</div></section></div><aside class="product-create-side"><section class="product-create-card product-create-side-card"><div><h2>Lưu Combo vào kho</h2><p>Xem kỹ giá, vốn, tồn và từng SKU trước khi ghi.</p></div><nav class="product-create-nav"><a href="#basic">Thông tin Combo</a><a href="#components">SKU thành phần</a><a href="#labels">Nhãn</a></nav><div class="product-create-summary"><div><span>SKU thành phần</span><strong>${state.components.length}</strong></div><div><span>Ảnh từ máy</span><strong>${state.images.length + state.pendingImages.length}</strong></div><div><span>Đích lưu</span><strong>Kho nội bộ</strong></div></div><button type="button" class="product-create-btn is-primary product-create-action" data-action="preview"${state.busy ? ' disabled' : ''}>${state.busy ? 'Đang xử lý…' : 'Xem trước để lưu'}</button></section></aside></div>${previewModal()}`
    }

    function payload() {
      return { ...state.basic, images: state.images, tags: state.tags, components: state.components.map(item => ({ sku: item.sku, qty: Number(item.qty) || 1 })) }
    }

    async function request(path, body) {
      const response = await fetch(`${api}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const data = await response.json().catch(() => ({}))
      if (!response.ok || data.status === 'error') throw new Error(data.message || 'Không thể xử lý yêu cầu.')
      return data
    }

    function clearPendingImages() {
      state.pendingImages.forEach(item => URL.revokeObjectURL(item.preview))
      state.pendingImages = []
    }

    async function uploadPendingImages() {
      if (!state.pendingImages.length) return
      const uploaded = await window.SHVProductMedia.upload({ sku: state.basic.sku, files: state.pendingImages.map(item => item.file), api })
      uploaded.forEach(item => state.transientMedia.set(item.url, item.key))
      state.images.push(...uploaded.map(item => item.url))
      clearPendingImages()
    }

    async function findComponents() {
      const query = state.search.trim()
      if (!query) { state.results = []; render(); return }
      try {
        const response = await fetch(`${api}/api/products/list?q=${encodeURIComponent(query)}&per_page=10`)
        const data = await response.json().catch(() => ({}))
        state.results = (data.items || []).filter(item => !item.is_combo && !state.components.some(component => component.sku === item.sku))
      } catch { state.results = [] }
      render()
    }

    async function preview() {
      state.busy = true; render()
      try {
        await uploadPendingImages()
        state.pending = payload()
        state.preview = await request('/api/products/manual-combo/preview', state.pending)
      } catch (error) {
        state.preview = null
        message(error.message || 'Không xem trước được Combo.', true)
      } finally { state.busy = false; render() }
    }

    async function confirm() {
      if (!state.pending) return
      state.busy = true; render()
      try {
        await request('/api/products/manual-combo/confirm', { ...state.pending, confirmed: true })
        state.transientMedia.clear()
        message('Đã lưu Combo vào Kho nội bộ.')
        window.setTimeout(() => { location.href = 'sku.html' }, 800)
      } catch (error) {
        state.busy = false
        message(error.message || 'Không thể lưu Combo.', true)
        render()
      }
    }

    let searchTimer = null
    app.addEventListener('input', event => {
      const target = event.target
      if (target.dataset.basic) state.basic[target.dataset.basic] = target.value
      if (target.dataset.componentQty !== undefined) state.components[Number(target.dataset.componentQty)].qty = target.value
      if (target.hasAttribute('data-component-search')) {
        state.search = target.value
        window.clearTimeout(searchTimer)
        searchTimer = window.setTimeout(findComponents, 260)
      }
    })
    app.addEventListener('change', event => {
      const target = event.target
      if (!target.matches('[data-combo-image-upload]')) return
      try {
        const files = window.SHVProductMedia.validate(target.files)
        const remaining = 8 - state.images.length - state.pendingImages.length
        if (files.length > remaining) throw new Error(`Chỉ còn ${remaining} vị trí ảnh.`)
        state.pendingImages.push(...files.map(file => ({ id: crypto.randomUUID(), file, preview: URL.createObjectURL(file) })))
        target.value = ''
        render()
      } catch (error) { message(error.message || 'Không thể nhận ảnh từ máy tính.', true) }
    })
    app.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || !event.target.hasAttribute('data-enter-tag')) return
      event.preventDefault()
      const tag = event.target.value.trim()
      if (tag && !state.tags.some(value => value.toLocaleLowerCase('vi-VN') === tag.toLocaleLowerCase('vi-VN'))) state.tags.push(tag)
      render()
    })
    app.addEventListener('click', event => {
      const target = event.target.closest('button')
      if (!target) return
      if (target.dataset.addComponent) { const item = state.results.find(result => result.sku === target.dataset.addComponent); if (item) state.components.push({ sku: item.sku, product_name: item.product_name, qty: 1 }); state.search = ''; state.results = []; render() }
      if (target.dataset.removeComponent !== undefined) { state.components.splice(Number(target.dataset.removeComponent), 1); render() }
      if (target.dataset.removeTag !== undefined) { state.tags.splice(Number(target.dataset.removeTag), 1); render() }
      if (target.dataset.removeImage) {
        const pending = state.pendingImages.find(item => item.id === target.dataset.removeImage)
        if (pending) { URL.revokeObjectURL(pending.preview); state.pendingImages = state.pendingImages.filter(item => item.id !== pending.id) }
        else { state.images = state.images.filter(url => url !== target.dataset.removeImage); const key = state.transientMedia.get(target.dataset.removeImage); if (key) { state.transientMedia.delete(target.dataset.removeImage); window.SHVProductMedia.discard({ key, api }).catch(() => {}) } }
        state.preview = null; render()
      }
      if (target.dataset.action === 'preview') preview()
      if (target.dataset.action === 'close-preview') { state.preview = null; render() }
      if (target.dataset.action === 'confirm') confirm()
    })
    const heading = document.querySelector('.product-create-header h1')
    const subtitle = document.querySelector('.product-create-header p')
    if (heading) heading.textContent = 'Tạo sản phẩm Combo'
    if (subtitle) subtitle.textContent = 'Chọn SKU thành phần trong Kho nội bộ. Giá, vốn và tồn được tính từ Product/Warehouse Core.'
    render()
  }

  window.ProductComboCreate = { mount }
})()
