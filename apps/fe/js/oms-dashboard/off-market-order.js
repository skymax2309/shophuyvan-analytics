const API = window.SHV_API || 'https://huyvan-worker-api.nghiemchihuy.workers.dev'
const overlay = document.getElementById('offMarketOrderOverlay')
const form = document.getElementById('offMarketOrderForm')
const itemList = document.getElementById('offMarketItems')
const summary = document.getElementById('offMarketSummary')
const status = document.getElementById('offMarketStatus')
const previewButton = document.getElementById('previewOffMarketOrder')
const confirmButton = document.getElementById('confirmOffMarketOrder')
let preview = null

function money(value) {
  return value === null || value === undefined ? 'Chưa có dữ liệu' : `${new Intl.NumberFormat('vi-VN').format(value)} đ`
}

function setStatus(message, kind = '') {
  status.textContent = message
  status.className = `off-market-status${kind ? ` is-${kind}` : ''}`
}

function setBusy(button, busy, label) {
  button.disabled = busy
  if (busy) button.dataset.label = button.textContent
  button.textContent = busy ? label : (button.dataset.label || button.textContent)
}

function emptyPreview() {
  preview = null
  confirmButton.disabled = true
  summary.innerHTML = '<div><span>Doanh thu bán hàng</span><b>Chưa xem trước</b></div><div><span>Thuế GTGT 1%</span><b>Chưa chọn</b></div><div><span>Thuế TNCN 0,5%</span><b>Chưa chọn</b></div><div><span>Giá vốn</span><b>Chưa có dữ liệu</b></div><div><span>Vận hành</span><b>Chưa có dữ liệu</b></div>'
}

function createInput(labelText, type, name) {
  const label = document.createElement('label')
  label.textContent = labelText
  const input = document.createElement('input')
  input.type = type
  input.name = name
  input.required = true
  if (type === 'number') { input.min = '1'; input.step = '1'; input.inputMode = 'numeric' }
  label.append(input)
  return { label, input }
}

function addItem(values = {}) {
  const row = document.createElement('div')
  row.className = 'off-market-item'
  const sku = createInput('SKU', 'text', 'sku')
  sku.input.maxLength = 100
  sku.input.value = values.sku || ''
  const quantity = createInput('SL', 'number', 'quantity')
  quantity.input.value = values.quantity || '1'
  const unitPrice = createInput('Đơn giá bán', 'number', 'unitPrice')
  unitPrice.input.value = values.unitPrice || ''
  const name = document.createElement('div')
  name.className = 'off-market-product-name'
  name.textContent = values.productName || 'Nhập SKU để kiểm tra tồn và lấy tên sản phẩm.'
  const remove = document.createElement('button')
  remove.type = 'button'; remove.className = 'off-market-remove'; remove.textContent = '×'; remove.setAttribute('aria-label', 'Xóa dòng hàng')
  remove.addEventListener('click', () => { row.remove(); if (!itemList.children.length) addItem(); emptyPreview() })
  sku.input.addEventListener('change', async () => {
    emptyPreview()
    const query = sku.input.value.trim()
    if (!query) return
    name.textContent = 'Đang kiểm tra SKU...'
    try {
      const response = await fetch(`${API}/api/orders/off-market/products?search=${encodeURIComponent(query)}`)
      const body = await response.json()
      const rows = Array.isArray(body.data) ? body.data : []
      const product = rows.find(rowItem => rowItem.sku.toLowerCase() === query.toLowerCase()) || rows[0]
      if (!product) throw new Error('Không tìm thấy SKU trong Product Master.')
      sku.input.value = product.sku
      if (!unitPrice.input.value && product.currentPrice > 0) unitPrice.input.value = String(product.currentPrice)
      name.textContent = `${product.productName || product.sku} · Tồn có thể bán: ${product.availableStock}`
    } catch (error) { name.textContent = error.message || 'Không kiểm tra được SKU.' }
  })
  row.append(sku.label, quantity.label, unitPrice.label, remove, name)
  row.querySelectorAll('input').forEach(input => input.addEventListener('input', emptyPreview))
  itemList.append(row)
}

function payload() {
  const data = new FormData(form)
  const items = [...itemList.querySelectorAll('.off-market-item')].map(row => ({
    sku: row.querySelector('[name="sku"]').value.trim(),
    quantity: Number(row.querySelector('[name="quantity"]').value),
    unitPrice: Number(row.querySelector('[name="unitPrice"]').value)
  }))
  return {
    businessDate: data.get('businessDate'), documentNumber: data.get('documentNumber'), description: data.get('description'),
    customerName: data.get('customerName'), customerPhone: data.get('customerPhone'), paymentMethod: data.get('paymentMethod'),
    shippingMethod: data.get('shippingMethod'), trackingNumber: data.get('trackingNumber'),
    taxPolicy: data.get('taxPolicy') ? 'revenue_1_5' : 'none', items
  }
}

function renderPreview(data) {
  const tax = data.tax || {}
  summary.innerHTML = `<div><span>Doanh thu bán hàng</span><b>${money(data.grossRevenue)}</b></div><div><span>Thuế GTGT 1%</span><b>${money(tax.vatAmount)}</b></div><div><span>Thuế TNCN 0,5%</span><b>${money(tax.pitAmount)}</b></div><div><span>Giá vốn</span><b>${money(data.cogsTotal)}</b></div><div><span>Vận hành</span><b>Chưa có dữ liệu</b></div>`
}

async function previewOrder() {
  if (!form.reportValidity()) return
  setBusy(previewButton, true, 'Đang xem trước...')
  emptyPreview()
  setStatus('Đang kiểm tra tồn và lập bản xem trước...')
  try {
    const response = await fetch(`${API}/api/orders/off-market/preview`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload()) })
    const body = await response.json()
    if (!response.ok || !body.ok) throw new Error(body.message || 'Không lập được bản xem trước.')
    preview = body.data
    renderPreview(preview)
    confirmButton.disabled = false
    setStatus(`Đã xem trước đơn ${preview.orderCode}. Chưa trừ tồn kho.`, 'success')
  } catch (error) { setStatus(error.message || 'Không lập được bản xem trước.', 'error') } finally { setBusy(previewButton, false) }
}

async function confirmOrder() {
  if (!preview?.previewId) return
  setBusy(confirmButton, true, 'Đang xác nhận...')
  setStatus('Đang xác nhận bán và trừ tồn kho một lần...')
  try {
    const response = await fetch(`${API}/api/orders/off-market/confirm`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ previewId: preview.previewId }) })
    const body = await response.json()
    if (!response.ok || !body.ok) throw new Error(body.message || 'Không xác nhận được đơn.')
    setStatus(`Đã xác nhận bán ${body.data.orderCode}. Tồn kho đã được cập nhật.`, 'success')
    preview = null
    setTimeout(closeWorkspace, 1200)
  } catch (error) { setStatus(error.message || 'Không xác nhận được đơn.', 'error'); confirmButton.disabled = false } finally { setBusy(confirmButton, false) }
}

function openWorkspace() {
  form.reset(); itemList.replaceChildren(); addItem(); emptyPreview();
  form.elements.businessDate.value = new Date().toISOString().slice(0, 10)
  setStatus('Thêm hàng, xem trước, rồi xác nhận bán.')
  overlay.hidden = false
}

function closeWorkspace() { overlay.hidden = true }

document.getElementById('openOffMarketOrder')?.addEventListener('click', openWorkspace)
document.getElementById('closeOffMarketOrder')?.addEventListener('click', closeWorkspace)
document.getElementById('addOffMarketItem')?.addEventListener('click', () => { addItem(); emptyPreview() })
previewButton?.addEventListener('click', previewOrder)
confirmButton?.addEventListener('click', confirmOrder)
overlay?.addEventListener('click', event => { if (event.target === overlay) closeWorkspace() })
