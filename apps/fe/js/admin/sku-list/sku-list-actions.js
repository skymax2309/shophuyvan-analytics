(() => {
  const api = window.SHV_AUTH?.API || window.SHV_API || 'https://huyvan-worker-api.nghiemchihuy.workers.dev'

  function esc(value) {
    return String(value ?? '').replace(/[&<>'"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[char]))
  }

  function toast(message, isError = false) {
    const host = document.getElementById('skuListToast')
    if (!host) return
    host.textContent = message
    host.className = `sku-list-toast is-visible${isError ? ' is-error' : ''}`
    window.setTimeout(() => { host.className = 'sku-list-toast' }, 3000)
  }

  function closeDialog() {
    document.getElementById('skuListActionDialog')?.remove()
  }

  function selectedSkus() {
    return [...window.SkuListState.get().selected]
  }

  async function request(path, options = {}) {
    const response = await fetch(`${api}${path}`, options)
    const payload = await response.json().catch(() => ({}))
    if (!response.ok || payload.status === 'error') throw new Error(payload.message || payload.error || 'Không thể thực hiện thao tác.')
    return payload
  }

  function openMenu(sku, trigger) {
    document.querySelectorAll('.sku-list-more-menu').forEach(menu => menu.remove())
    const menu = document.createElement('div')
    menu.className = 'sku-list-more-menu'
    menu.innerHTML = `<button type="button" data-menu-action="combo" data-sku="${esc(sku)}">Tạo / sửa combo</button><button type="button" data-menu-action="mapping" data-sku="${esc(sku)}">Liên kết SKU</button>`
    const rect = trigger.getBoundingClientRect()
    menu.style.top = `${Math.min(rect.bottom + 6, window.innerHeight - 150)}px`
    menu.style.left = `${Math.max(8, Math.min(rect.right - 184, window.innerWidth - 192))}px`
    document.body.append(menu)
  }

  function openBulkDialog() {
    const skus = selectedSkus()
    if (!skus.length) return
    closeDialog()
    const dialog = document.createElement('div')
    dialog.id = 'skuListActionDialog'
    dialog.className = 'sku-list-dialog-backdrop'
    dialog.innerHTML = `<section class="sku-list-dialog" role="dialog" aria-modal="true" aria-labelledby="skuListBulkTitle">
      <button class="sku-list-dialog-close" type="button" data-dialog-close aria-label="Đóng">×</button>
      <h2 id="skuListBulkTitle">Sửa hàng loạt</h2><p>Đã chọn ${skus.length} sản phẩm. Chọn đúng thao tác trước khi xác nhận.</p>
      <div class="sku-list-dialog-actions"><button type="button" data-bulk-action="group">Tạo nhóm sản phẩm</button><button type="button" data-bulk-action="ungroup">Tách khỏi nhóm</button><button class="is-danger" type="button" data-bulk-action="delete">Xóa sản phẩm đã chọn</button></div>
    </section>`
    document.body.append(dialog)
  }

  function openGroupDialog() {
    closeDialog()
    const dialog = document.createElement('div')
    dialog.id = 'skuListActionDialog'
    dialog.className = 'sku-list-dialog-backdrop'
    dialog.innerHTML = `<section class="sku-list-dialog" role="dialog" aria-modal="true" aria-labelledby="skuListGroupTitle">
      <button class="sku-list-dialog-close" type="button" data-dialog-close aria-label="Đóng">×</button>
      <h2 id="skuListGroupTitle">Tạo nhóm sản phẩm</h2><p>Các SKU đã chọn sẽ được đưa vào một sản phẩm gốc trong Kho nội bộ.</p>
      <label>Mã sản phẩm gốc<input id="skuListParentSku" autocomplete="off" placeholder="Ví dụ: KE-BEP-01"></label>
      <label>Tên nhóm sản phẩm<input id="skuListParentName" autocomplete="off" placeholder="Ví dụ: Kệ bếp 01"></label>
      <div class="sku-list-dialog-footer"><button type="button" data-dialog-close>Quay lại</button><button class="is-primary" type="button" data-dialog-save-group>Tạo nhóm</button></div>
    </section>`
    document.body.append(dialog)
  }

  async function groupSelected() {
    const parentSku = document.getElementById('skuListParentSku')?.value.trim()
    const parentName = document.getElementById('skuListParentName')?.value.trim()
    if (!parentSku || !parentName) return toast('Hãy nhập mã và tên nhóm sản phẩm.', true)
    const button = document.querySelector('[data-dialog-save-group]')
    if (button) button.disabled = true
    try {
      await request('/api/products/group-parent', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ parent_sku: parentSku, parent_name: parentName, child_skus: selectedSkus() }) })
      closeDialog(); window.SkuListState.clearSelected(); await window.SkuListState.load(); toast('Đã tạo nhóm sản phẩm.')
    } catch (error) {
      toast(error.message || 'Không tạo được nhóm sản phẩm.', true)
      if (button) button.disabled = false
    }
  }

  async function ungroupSelected() {
    if (!window.confirm(`Tách ${selectedSkus().length} sản phẩm đã chọn khỏi nhóm?`)) return
    try {
      await request('/api/products/ungroup-parent', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ child_skus: selectedSkus() }) })
      closeDialog(); window.SkuListState.clearSelected(); await window.SkuListState.load(); toast('Đã tách các sản phẩm khỏi nhóm.')
    } catch (error) { toast(error.message || 'Không tách được nhóm.', true) }
  }

  async function deleteSelected() {
    const skus = selectedSkus()
    if (!window.confirm(`Xóa vĩnh viễn ${skus.length} sản phẩm đã chọn? Thao tác này không thể hoàn tác.`)) return
    try {
      await request('/api/products/bulk', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ skus }) })
      closeDialog(); window.SkuListState.clearSelected(); await window.SkuListState.load(); toast(`Đã xóa ${skus.length} sản phẩm.`)
    } catch (error) { toast(error.message || 'Không xóa được sản phẩm.', true) }
  }

  function bind() {
    document.addEventListener('click', event => {
      const target = event.target.closest('[data-action], [data-status], [data-page], [data-menu-action], [data-bulk-action], [data-dialog-close], [data-dialog-save-group]')
      if (!target) return
      if (target.dataset.status) window.SkuListState.load({ status: target.dataset.status })
      if (target.dataset.page) window.SkuListState.load({ page: Number(target.dataset.page) || 1 })
      if (target.dataset.action === 'retry') window.SkuListState.load()
      if (target.dataset.action === 'clear-filter') window.SkuListState.load({ status: 'all', query: '' })
      if (target.dataset.action === 'edit') window.SkuListEditor?.open(target.dataset.sku, 'edit')
      if (target.dataset.action === 'inventory') window.SkuListEditor?.open(target.dataset.sku, 'inventory')
      if (target.dataset.action === 'more') openMenu(target.dataset.sku, target)
      if (target.dataset.action === 'bulk') openBulkDialog()
      if (target.dataset.menuAction === 'combo') location.href = `product-detail.html?sku=${encodeURIComponent(target.dataset.sku)}#combo`
      if (target.dataset.menuAction === 'mapping') location.href = `product-detail.html?sku=${encodeURIComponent(target.dataset.sku)}#mapping`
      if (target.dataset.bulkAction === 'group') openGroupDialog()
      if (target.dataset.bulkAction === 'ungroup') ungroupSelected()
      if (target.dataset.bulkAction === 'delete') deleteSelected()
      if (target.hasAttribute('data-dialog-close')) closeDialog()
      if (target.hasAttribute('data-dialog-save-group')) groupSelected()
    })
    document.addEventListener('change', event => {
      const checkbox = event.target.closest('[data-select-sku]')
      if (checkbox) window.SkuListState.setSelected(checkbox.dataset.selectSku, checkbox.checked)
    })
    document.addEventListener('click', event => {
      if (!event.target.closest('.sku-list-more-menu, [data-action="more"]')) document.querySelectorAll('.sku-list-more-menu').forEach(menu => menu.remove())
    })
  }

  window.SkuListActions = { bind, toast }
})()
