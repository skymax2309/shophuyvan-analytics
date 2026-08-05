(() => {
  const statusText = { all: 'Tất cả', active: 'Đang hoạt động', low_stock: 'Sắp hết hàng', out_of_stock: 'Hết hàng', hidden: 'Đã ẩn' }

  function esc(value) {
    return String(value ?? '').replace(/[&<>'"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[char]))
  }

  function money(value) {
    if (value === null || value === undefined) return 'Chưa có giá'
    return `${new Intl.NumberFormat('vi-VN').format(value)} đ`
  }

  function price(item) {
    if (item.price_min === null) return 'Chưa có giá'
    return item.price_min === item.price_max ? money(item.price_min) : `${money(item.price_min)} – ${money(item.price_max)}`
  }

  function stock(value) {
    return value === null || value === undefined ? 'Chưa có dữ liệu' : `Tồn: ${new Intl.NumberFormat('vi-VN').format(value)}`
  }

  function statusClass(status) {
    return `is-${status}`
  }

  function image(item) {
    if (item.image_url) return `<img src="${esc(item.image_url)}" alt="${esc(item.product_name)}" loading="lazy">`
    return '<span class="sku-list-image-fallback" aria-hidden="true">SP</span>'
  }

  function tagBox(item) {
    const labels = (item.tags || []).slice(0, 2).map(tag => `<span>${esc(tag)}</span>`).join('')
    const more = item.tags?.length > 2 ? `<small>+${item.tags.length - 2}</small>` : ''
    return `<button class="sku-list-label-box" type="button" data-action="edit" data-sku="${esc(item.sku)}" aria-label="Mở sản phẩm để cập nhật nhãn">
      <b>⌁</b>${labels || '<em>Nhãn: thêm khi sửa sản phẩm</em>'}${more}<i>⌄</i>
    </button>`
  }

  function card(item, selected) {
    const badge = item.is_combo ? '<span class="sku-list-combo-badge">Combo</span>' : ''
    const count = item.variant_count > 0 ? `<span class="sku-list-variant-count">${item.variant_count} phân loại</span>` : ''
    return `<article class="sku-list-card" data-sku-card="${esc(item.sku)}">
      <div class="sku-list-card-main">
        <label class="sku-list-check"><input type="checkbox" data-select-sku="${esc(item.sku)}"${selected ? ' checked' : ''}><span></span></label>
        <div class="sku-list-image">${image(item)}</div>
        <div class="sku-list-card-copy">
          <div class="sku-list-card-name-line">${badge}<h2 title="${esc(item.product_name)}">${esc(item.product_name)}</h2></div>
          <p class="sku-list-price${item.price_min === null ? ' is-missing' : ''}">${price(item)}</p>
          <p class="sku-list-stock ${statusClass(item.status)}">${stock(item.stock_total)}</p>
          ${count}
        </div>
      </div>
      ${tagBox(item)}
      <div class="sku-list-card-actions">
        <button type="button" data-action="edit" data-sku="${esc(item.sku)}">Sửa</button>
        <button type="button" data-action="inventory" data-sku="${esc(item.sku)}">Giá / Tồn</button>
        <button class="sku-list-more" type="button" data-action="more" data-sku="${esc(item.sku)}" aria-label="Thêm thao tác cho ${esc(item.product_name)}">•••</button>
      </div>
    </article>`
  }

  function tabs(result, current) {
    const counts = result?.counts || { total: 0, active: 0, low_stock: 0, out_of_stock: 0, hidden: 0 }
    const rows = [['all', counts.total], ['active', counts.active], ['low_stock', counts.low_stock], ['out_of_stock', counts.out_of_stock], ['hidden', counts.hidden]]
    return rows.map(([status, count]) => `<button type="button" class="sku-list-tab${status === current ? ' is-active' : ''}" data-status="${status}">${statusText[status]} <b>${count}</b></button>`).join('')
  }

  function pagination(result) {
    if (!result || result.total_pages <= 1) return ''
    const buttons = []
    for (let number = 1; number <= result.total_pages; number += 1) {
      if (number === 1 || number === result.total_pages || Math.abs(number - result.page) <= 1) {
        buttons.push(`<button type="button" data-page="${number}"${number === result.page ? ' class="is-current" aria-current="page"' : ''}>${number}</button>`)
      } else if (buttons.at(-1) !== '<span>…</span>') buttons.push('<span>…</span>')
    }
    return `<nav class="sku-list-pagination" aria-label="Phân trang"><span>${result.total_items} sản phẩm</span><div><button type="button" data-page="${result.page - 1}"${result.page === 1 ? ' disabled' : ''} aria-label="Trang trước">‹</button>${buttons.join('')}<button type="button" data-page="${result.page + 1}"${result.page === result.total_pages ? ' disabled' : ''} aria-label="Trang sau">›</button></div></nav>`
  }

  function render(state) {
    const app = document.getElementById('skuListApp')
    const tabsHost = document.getElementById('skuListTabs')
    const count = state.selected.size
    if (tabsHost) tabsHost.innerHTML = tabs(state.result, state.status)
    const selectedText = count ? `<span class="sku-list-selected-count">Đã chọn ${count}</span>` : ''
    document.getElementById('skuListSelection')?.replaceChildren()
    const selection = document.getElementById('skuListSelection')
    if (selection) selection.innerHTML = selectedText
    if (!app) return
    if (state.loading && !state.result) {
      app.innerHTML = '<div class="sku-list-grid sku-list-skeletons"><i></i><i></i><i></i><i></i></div>'
      return
    }
    if (state.error) {
      app.innerHTML = `<section class="sku-list-state is-error"><h2>Chưa tải được sản phẩm</h2><p>${esc(state.error)}</p><button type="button" data-action="retry">Tải lại</button></section>`
      return
    }
    const items = state.result?.items || []
    if (!items.length) {
      app.innerHTML = `<section class="sku-list-state"><h2>Không có sản phẩm phù hợp</h2><p>Hãy đổi từ khóa hoặc chọn một trạng thái khác.</p><button type="button" data-action="clear-filter">Xem tất cả sản phẩm</button></section>`
      return
    }
    app.innerHTML = `<div class="sku-list-grid">${items.map(item => card(item, state.selected.has(item.sku))).join('')}</div>${pagination(state.result)}`
  }

  window.SkuListRender = { render }
})()
