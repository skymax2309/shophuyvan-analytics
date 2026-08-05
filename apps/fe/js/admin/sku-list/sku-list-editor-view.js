(() => {
  function esc(value) {
    return String(value ?? '').replace(/[&<>'"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[char]))
  }

  function number(value) {
    return value === null || value === undefined || value === '' ? '' : String(value)
  }

  function money(value) {
    return value === null || value === undefined || value === '' ? 'Chưa có giá' : `${new Intl.NumberFormat('vi-VN').format(value)} đ`
  }

  function numberOrMissing(value) {
    const result = number(value)
    return result === '' ? 'Chưa có' : result
  }

  function image(url, name) {
    return url ? `<img src="${esc(url)}" alt="${esc(name)}">` : '<span aria-hidden="true">SP</span>'
  }

  function disabled(state, extra = false) {
    return state.saving || extra ? ' disabled' : ''
  }

  function productField(label, field, value, options = {}) {
    const type = options.type || 'text'
    const valueAttribute = type === 'textarea' ? '' : ` value="${esc(number(value))}"`
    const control = type === 'textarea'
      ? `<textarea data-editor-field="${field}"${disabled(options.state)}>${esc(value || '')}</textarea>`
      : `<input data-editor-field="${field}" type="${type}"${valueAttribute}${options.step ? ` step="${options.step}"` : ''}${options.state ? disabled(options.state) : ''}>`
    return `<label class="sku-editor-field"><span>${label}</span>${control}</label>`
  }

  function variantTable(editor, draft, state, compact = false) {
    const query = String(state.filter || '').toLocaleLowerCase('vi-VN')
    const rows = (editor.variants || []).map(variant => ({ variant, draft: draft.variants.find(item => item.original_sku === variant.sku) || variant }))
      .filter(({ variant }) => !query || [variant.product_name, variant.sku].join(' ').toLocaleLowerCase('vi-VN').includes(query))
    if (!rows.length) return '<p class="sku-editor-empty">Không có SKU phù hợp.</p>'
    const locked = !editor.permissions?.can_edit_internal_stock
    return `<div class="sku-editor-variant-wrap${compact ? ' is-compact' : ''}"><table class="sku-editor-variant-table"><thead><tr>
      <th>Sản phẩm</th><th>Tồn chính</th><th>Tồn phụ</th><th>Giá bán</th><th>Giá hóa đơn</th><th>Giá vốn thực</th><th>Cảnh báo tồn</th><th>SKU</th>
    </tr></thead><tbody>${rows.map(({ variant, draft: row }) => `<tr>
      <td data-label="Sản phẩm"><div class="sku-editor-variant-product"><div class="sku-editor-variant-image">${image(variant.image_url, variant.product_name)}</div><div><strong>${esc(variant.product_name || editor.product.product_name)}</strong><small>${esc(variant.sku)}</small></div></div></td>
      <td data-label="Tồn chính"><input type="number" min="0" step="1" data-editor-variant-sku="${esc(variant.sku)}" data-editor-variant-field="stock_main" value="${esc(number(row.stock_main))}"${disabled(state, locked)}></td>
      <td data-label="Tồn phụ"><input type="number" min="0" step="1" data-editor-variant-sku="${esc(variant.sku)}" data-editor-variant-field="stock_sub" value="${esc(number(row.stock_sub))}"${disabled(state, locked)}></td>
      <td data-label="Giá bán"><input class="is-price" type="number" min="0" step="1" data-editor-variant-sku="${esc(variant.sku)}" data-editor-variant-field="sale_price" value="${esc(number(row.sale_price))}"${disabled(state)}></td>
      <td data-label="Giá hóa đơn"><input class="is-cost" type="number" min="0" step="1" data-editor-variant-sku="${esc(variant.sku)}" data-editor-variant-field="cost_invoice" value="${esc(number(row.cost_invoice))}"${disabled(state)}></td>
      <td data-label="Giá vốn thực"><input class="is-cost" type="number" min="0" step="1" data-editor-variant-sku="${esc(variant.sku)}" data-editor-variant-field="cost_real" value="${esc(number(row.cost_real))}"${disabled(state)}></td>
      <td data-label="Cảnh báo tồn"><input type="number" min="0" step="1" data-editor-variant-sku="${esc(variant.sku)}" data-editor-variant-field="min_stock" value="${esc(number(row.min_stock))}"${disabled(state)}></td>
      <td data-label="SKU"><input class="sku-editor-sku-input" data-editor-variant-sku="${esc(variant.sku)}" data-editor-variant-field="sku" value="${esc(row.sku)}" autocomplete="off"${disabled(state)}><small class="sku-editor-sku-original">Mã gốc: ${esc(variant.sku)}</small></td>
    </tr>`).join('')}</tbody></table></div>`
  }

  function previewRows(preview) {
    const summary = preview?.summary || {}
    const labels = { product_name: 'Tên sản phẩm', description: 'Mô tả', tags: 'Nhãn', images: 'Ảnh sản phẩm', image_url: 'Ảnh đại diện', weight_g: 'Cân nặng', length_cm: 'Dài', width_cm: 'Rộng', height_cm: 'Cao', hidden_from_mapping: 'Trạng thái hiển thị' }
    const rows = [
      ...(summary.metadata_changes || []).map(item => `<li><strong>${esc(labels[item.field] || 'Thông tin sản phẩm')}</strong><span>Đã thay đổi</span></li>`),
      ...(summary.sku_rename_changes || []).map(item => `<li><strong>Đổi SKU</strong><span>${esc(item.before)} → ${esc(item.after)}</span></li>`),
      ...(summary.price_changes || []).map(item => `<li><strong>${esc(item.sku)}</strong><span>Giá bán: ${esc(money(item.before))} → ${esc(money(item.after))}</span></li>`),
      ...(summary.invoice_cost_changes || []).map(item => `<li><strong>${esc(item.sku)}</strong><span>Giá hóa đơn: ${esc(money(item.before))} → ${esc(money(item.after))}</span></li>`),
      ...(summary.real_cost_changes || []).map(item => `<li><strong>${esc(item.sku)}</strong><span>Giá vốn thực: ${esc(money(item.before))} → ${esc(money(item.after))}</span></li>`),
      ...(summary.threshold_changes || []).map(item => `<li><strong>${esc(item.sku)}</strong><span>Cảnh báo tồn: ${esc(numberOrMissing(item.before))} → ${esc(numberOrMissing(item.after))}</span></li>`),
      ...(summary.stock_changes || []).map(item => `<li><strong>${esc(item.sku)}</strong><span>Tồn: ${esc(number(item.stock_before))} → ${esc(number(item.stock_after))}</span></li>`)
    ]
    return rows.length ? `<ul class="sku-editor-preview-list">${rows.join('')}</ul>` : '<p class="sku-editor-empty">Chưa có thay đổi để xem trước.</p>'
  }

  function sectionNav(mode) {
    if (mode === 'inventory') return ''
    return `<nav class="sku-editor-section-nav" aria-label="Nội dung chỉnh sửa">
      <button type="button" data-editor-scroll="basic">Cơ bản</button><button type="button" data-editor-scroll="images">Ảnh</button><button type="button" data-editor-scroll="size">Kích thước</button><button type="button" data-editor-scroll="variants">SKU, giá, tồn</button>
    </nav>`
  }

  function editBody(editor, draft, state) {
    const groups = (editor.product.variant_groups || []).map(group => `<span>${esc(group.name)}: ${esc(group.options.join(', '))}</span>`).join('') || '<em>Chưa có phân loại</em>'
    const imageUrls = [...new Set([draft.image_url, ...(draft.images || [])].filter(Boolean))]
    const pendingImages = state.pendingImages || []
    return `<div class="sku-editor-body">
      <section id="skuEditorSection-basic" class="sku-editor-section"><div class="sku-editor-section-title"><h3>Thông tin cơ bản</h3><p>Chỉnh tên và mô tả đang dùng trong Kho.</p></div>
        ${productField('Tên sản phẩm', 'product_name', draft.product_name, { state })}
        ${productField('Mô tả', 'description', draft.description, { state, type: 'textarea' })}
        <label class="sku-editor-field"><span>Nhãn</span><input data-editor-field="tags" value="${esc((draft.tags || []).join(', '))}"${disabled(state)} placeholder="Ví dụ: Nhà bếp, Dễ lắp"></label>
      </section>
      <section id="skuEditorSection-images" class="sku-editor-section"><div class="sku-editor-section-title"><h3>Ảnh sản phẩm</h3><p>Chọn ảnh JPEG, PNG hoặc WebP từ máy tính. Tối đa 8 ảnh, mỗi ảnh 5MB.</p></div>
        <label class="sku-editor-upload" for="skuEditorImageUpload"><span>＋ Chọn ảnh từ máy tính</span><input id="skuEditorImageUpload" data-editor-image-upload type="file" accept="image/jpeg,image/png,image/webp" multiple${disabled(state)}></label>
        <div class="sku-editor-images">${imageUrls.map(url => `<div class="sku-editor-image-tile${draft.image_url === url ? ' is-primary' : ''}">${image(url, editor.product.product_name)}<div><button type="button" data-editor-image-primary="${esc(url)}">${draft.image_url === url ? 'Ảnh đại diện' : 'Đặt làm đại diện'}</button><button type="button" data-editor-image-remove="${esc(url)}">Xóa</button></div></div>`).join('')}${pendingImages.map(item => `<div class="sku-editor-image-tile is-pending">${image(item.preview, item.file.name)}<div><small>Chờ tải lên</small><button type="button" data-editor-image-remove="${esc(item.id)}">Xóa</button></div></div>`).join('') || '<p>Chưa có ảnh</p>'}</div>
      </section>
      <section id="skuEditorSection-size" class="sku-editor-section"><div class="sku-editor-section-title"><h3>Cân nặng & kích thước</h3><p>Đơn vị: gram và centimet.</p></div>
        <div class="sku-editor-dimension-grid">
          ${productField('Cân nặng (g)', 'weight_g', draft.weight_g, { state, type: 'number', step: '1' })}
          ${productField('Dài (cm)', 'length_cm', draft.length_cm, { state, type: 'number', step: '0.1' })}
          ${productField('Rộng (cm)', 'width_cm', draft.width_cm, { state, type: 'number', step: '0.1' })}
          ${productField('Cao (cm)', 'height_cm', draft.height_cm, { state, type: 'number', step: '0.1' })}
        </div>
      </section>
      <section class="sku-editor-section"><div class="sku-editor-section-title"><h3>Phân loại hàng</h3><p>Hiển thị phân loại hiện có để tránh thay đổi nhầm các SKU.</p></div><div class="sku-editor-group-chips">${groups}</div></section>
      <section id="skuEditorSection-variants" class="sku-editor-section"><div class="sku-editor-section-title"><h3>Bảng SKU, giá và tồn</h3><p>Giá bán, giá hóa đơn, giá vốn thực và cảnh báo tồn được lưu sau khi bạn xem trước thay đổi.</p></div>
        ${!editor.permissions?.can_edit_internal_stock ? '<p class="sku-editor-lock-note">Tồn kho nội bộ đang ở chế độ chỉ xem. Bạn vẫn có thể điều chỉnh giá bán, giá hóa đơn, giá vốn thực và cảnh báo tồn.</p>' : ''}
        ${variantTable(editor, draft, state)}
      </section>
      <section class="sku-editor-section sku-editor-visibility"><div><h3>Trạng thái sản phẩm</h3><p>Ẩn sẽ áp dụng cho toàn bộ SKU của sản phẩm này.</p></div><label class="sku-editor-switch"><input type="checkbox" data-editor-field="hidden_from_mapping"${draft.hidden_from_mapping ? ' checked' : ''}${disabled(state)}><span></span><b>${draft.hidden_from_mapping ? 'Đang ẩn' : 'Đang hiển thị'}</b></label></section>
    </div>`
  }

  function inventoryBody(editor, draft, state) {
    return `<div class="sku-editor-body sku-editor-inventory-body"><section class="sku-editor-section"><div class="sku-editor-section-title"><h3>Giá và tồn theo SKU</h3><p>Kiểm tra từng SKU rồi xem trước trước khi lưu.</p></div>
      <label class="sku-editor-search"><span>⌕</span><input type="search" data-editor-filter placeholder="Tìm tên hoặc SKU" value="${esc(state.filter)}"></label>
      ${!editor.permissions?.can_edit_internal_stock ? '<p class="sku-editor-lock-note">Tồn kho nội bộ đang ở chế độ chỉ xem. Giá bán, giá hóa đơn, giá vốn thực và cảnh báo tồn vẫn có thể lưu.</p>' : ''}
      ${variantTable(editor, draft, state, true)}
    </section></div>`
  }

  function footer(state, isChanged) {
    if (state.view === 'preview') return `<footer class="sku-editor-footer is-preview"><button type="button" data-editor-action="back">Quay lại sửa</button><button type="button" class="sku-editor-primary" data-editor-action="confirm"${disabled(state)}>✓ Xác nhận lưu</button></footer>`
    return `<footer class="sku-editor-footer"><button type="button" data-editor-action="close"${disabled(state)}>Hủy</button><button type="button" class="sku-editor-secondary" data-editor-action="preview"${disabled(state, !isChanged)}>Xem trước thay đổi</button><button type="button" class="sku-editor-primary" disabled>✓ Xác nhận lưu</button></footer>`
  }

  function panel(editor, draft, state, isChanged) {
    const inventory = state.mode === 'inventory'
    const title = state.view === 'preview' ? 'Xem trước thay đổi' : (inventory ? 'Giá và tồn kho' : 'Chỉnh sửa sản phẩm')
    const body = state.view === 'preview'
      ? `<div class="sku-editor-body"><section class="sku-editor-section sku-editor-preview"><div class="sku-editor-section-title"><h3>Thay đổi sắp lưu</h3><p>Chỉ sau khi xác nhận, thay đổi mới được ghi vào Kho nội bộ.</p></div>${previewRows(state.preview)}</section></div>`
      : (inventory ? inventoryBody(editor, draft, state) : editBody(editor, draft, state))
    return `<section class="sku-editor-panel${inventory ? ' is-inventory' : ' is-drawer'}" role="dialog" aria-modal="true" aria-labelledby="skuEditorTitle">
      <header class="sku-editor-header"><div><p>${inventory ? 'Sản phẩm' : 'Chi tiết sản phẩm'}</p><h2 id="skuEditorTitle">${esc(title)}</h2><small>${esc(editor.product.product_name)} · ${esc(editor.product.sku)}</small></div><button type="button" class="sku-editor-close" data-editor-action="close" aria-label="Đóng">×</button></header>
      ${sectionNav(state.mode)}
      ${state.error ? `<p class="sku-editor-error">${esc(state.error)}</p>` : ''}
      ${state.exitWarning ? '<aside class="sku-editor-exit-warning"><strong>Bạn có thay đổi chưa lưu.</strong><span>Hãy xem trước để lưu hoặc bỏ thay đổi trước khi đóng.</span><button type="button" data-editor-action="discard">Bỏ thay đổi</button><button type="button" data-editor-action="stay">Tiếp tục chỉnh</button></aside>' : ''}
      ${body}
      ${footer(state, isChanged)}
    </section>`
  }

  function loadingPanel(state) {
    const title = state.mode === 'inventory' ? 'Đang tải giá và tồn kho' : 'Đang tải chi tiết sản phẩm'
    return `<section class="sku-editor-panel is-loading" role="dialog" aria-modal="true"><div><i></i><h2>${title}</h2><p>Đang chuẩn bị dữ liệu sản phẩm.</p></div></section>`
  }

  function render(state, isChanged) {
    let host = document.getElementById('skuListEditorLayer')
    if (!host) {
      host = document.createElement('div')
      host.id = 'skuListEditorLayer'
      document.body.append(host)
    }
    document.body.classList.add('sku-list-editor-open')
    host.className = `sku-editor-layer${state.mode === 'inventory' ? ' is-inventory' : ''}`
    host.innerHTML = `<div class="sku-editor-backdrop" data-editor-action="backdrop"></div>${state.loading || !state.editor ? loadingPanel(state) : panel(state.editor, state.draft, state, isChanged)}`
  }

  function remove() {
    document.getElementById('skuListEditorLayer')?.remove()
  }

  document.addEventListener('click', event => {
    const target = event.target.closest('[data-editor-action], [data-editor-scroll], [data-editor-image-remove], [data-editor-image-primary]')
    if (!target) return
    if (target.dataset.editorImageRemove) return window.SkuListEditor?.removeImage(target.dataset.editorImageRemove)
    if (target.dataset.editorImagePrimary) return window.SkuListEditor?.makePrimaryImage(target.dataset.editorImagePrimary)
    if (target.dataset.editorScroll) return window.SkuListEditor?.scrollTo(target.dataset.editorScroll)
    const action = target.dataset.editorAction
    if (action === 'backdrop' && event.target !== target) return
    if (action === 'close' || action === 'backdrop') window.SkuListEditor?.close()
    if (action === 'discard') window.SkuListEditor?.discard()
    if (action === 'stay') window.SkuListEditor?.stay()
    if (action === 'preview') window.SkuListEditor?.preview()
    if (action === 'back') window.SkuListEditor?.goEdit()
    if (action === 'confirm') window.SkuListEditor?.confirm()
  })

  document.addEventListener('change', event => {
    const input = event.target
    if (input.matches('[data-editor-image-upload]')) {
      window.SkuListEditor?.addImages(input.files)
      input.value = ''
      return
    }
    if (input.matches('[data-editor-field]')) window.SkuListEditor?.setProductField(input.dataset.editorField, input.type === 'checkbox' ? input.checked : input.value)
    if (input.matches('[data-editor-filter]')) window.SkuListEditor?.setFilter(input.value)
  })

  document.addEventListener('input', event => {
    const input = event.target
    if (input.matches('[data-editor-variant-sku][data-editor-variant-field]')) {
      window.SkuListEditor?.setVariantField(input.dataset.editorVariantSku, input.dataset.editorVariantField, input.value, { render: false })
    }
  })

  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && window.SkuListEditor?.get().open) window.SkuListEditor.close()
  })

  window.SkuListEditorView = { render, remove }
})()
