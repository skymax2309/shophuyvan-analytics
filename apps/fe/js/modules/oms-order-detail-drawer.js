import { fmt } from '../utils/helpers.js'
import {
  escapeHtml,
  renderCarrierName,
  renderCustomerRiskBadge,
  renderLabelStateMeta,
  renderOrderLogisticsActions,
  renderShippingStatus
} from './oms-render.js'

const drawerId = 'omsOrderDetailDrawer'
const drawerBodyId = 'omsOrderDetailBody'
const drawerTitleId = 'omsOrderDetailTitle'
const overlayId = 'omsOrderDetailOverlay'

let activeOpener = null
let initialized = false

const hasMoney = value => value !== null && value !== undefined && value !== ''
const formatMoney = value => hasMoney(value) ? fmt(value) : 'Chưa có dữ liệu'

const profitLabelFor = order => String(
  order.profit_label
    || order.fee_breakdown?.totals?.profit_label
    || (order.actual_income_available === false ? 'Lãi tạm tính' : 'Lãi thực')
).trim()

const renderItems = items => {
  if (!items.length) return '<p class="oms-drawer-empty">Chưa có mặt hàng trong đơn.</p>'

  return `<ul class="oms-drawer-items">
    ${items.map(item => {
      const name = item.product_name || item.name || '—'
      const image = item.image_url || item.image || ''
      const sku = item.sku || item.platform_sku || ''
      const variation = item.variation_name || ''
      return `<li class="oms-drawer-item">
        ${image
          ? `<img src="${escapeHtml(image)}" alt="" class="oms-drawer-item-image" loading="lazy">`
          : '<span class="oms-drawer-item-placeholder" aria-hidden="true">Ảnh</span>'}
        <div class="oms-drawer-item-copy">
          <b>${escapeHtml(name)}</b>
          ${variation ? `<span>Phân loại: ${escapeHtml(variation)}</span>` : ''}
          ${sku ? `<span>SKU: ${escapeHtml(sku)}</span>` : ''}
          <span>Số lượng: ${escapeHtml(item.qty || 1)}</span>
        </div>
      </li>`
    }).join('')}
  </ul>`
}

export const renderOmsOrderDetail = order => {
  const items = Array.isArray(order.items) ? order.items : []
  const orderId = String(order.order_id || '')
  const shippingUpper = String(order.fulfillment_status_core || '').toUpperCase()
  const profit = order.profit_real
  const revenue = order.revenue
  const fee = order.fee_display_total ?? order.fee
  const source = String(
    order.fee_breakdown?.badge_text
      || (Number(order.fee_is_real || 0) === 1 ? 'Dữ liệu phí đã đối soát' : 'Ước tính theo cấu hình')
  ).trim()

  return `
    <section class="oms-drawer-section" aria-labelledby="omsDrawerOrderCustomer">
      <h3 id="omsDrawerOrderCustomer">Đơn & khách</h3>
      <dl class="oms-drawer-data-list">
        <div><dt>Mã đơn</dt><dd>${escapeHtml(orderId || '—')}</dd></div>
        <div><dt>Shop</dt><dd>${escapeHtml(order.shop || '—')}</dd></div>
        <div><dt>Khách hàng</dt><dd>${escapeHtml(order.customer_name || 'Chưa có dữ liệu')}</dd></div>
        <div><dt>Mã vận đơn</dt><dd>${escapeHtml(order.tracking_number || 'Chưa có dữ liệu')}</dd></div>
      </dl>
      <div class="oms-drawer-inline-actions">
        <button type="button" class="oms-chat-open-btn" data-open-customer-chat="${escapeHtml(orderId)}">Nhắn khách</button>
        ${renderCustomerRiskBadge(order)}
      </div>
    </section>

    <section class="oms-drawer-section" aria-labelledby="omsDrawerShipping">
      <h3 id="omsDrawerShipping">Vận chuyển</h3>
      <div class="oms-drawer-shipping-name">${escapeHtml(renderCarrierName(order))}</div>
      <div class="oms-drawer-shipping-status">
        ${renderShippingStatus(order)}
        ${renderLabelStateMeta(order)}
      </div>
      ${renderOrderLogisticsActions(order, shippingUpper)}
    </section>

    <section class="oms-drawer-section" aria-labelledby="omsDrawerFinance">
      <h3 id="omsDrawerFinance">Tài chính</h3>
      <dl class="oms-drawer-data-list oms-drawer-finance-list">
        <div><dt>Doanh thu</dt><dd class="s-blue">${formatMoney(revenue)}</dd></div>
        <div><dt>${escapeHtml(profitLabelFor(order))}</dt><dd class="${Number(profit ?? 0) >= 0 ? 's-green' : 's-red'}">${formatMoney(profit)}</dd></div>
        <div><dt>Giá vốn thực</dt><dd>${formatMoney(order.cost_real)}</dd></div>
        <div><dt>Khoản khấu trừ</dt><dd>${formatMoney(fee)}</dd></div>
        <div><dt>Nguồn phí</dt><dd>${escapeHtml(source || 'Chưa có dữ liệu')}</dd></div>
      </dl>
      <p class="oms-drawer-note">Xem chi tiết khoản khấu trừ bằng nút phí trong cột Tổng quan tiền của bảng.</p>
    </section>

    <section class="oms-drawer-section" aria-labelledby="omsDrawerItems">
      <h3 id="omsDrawerItems">Mặt hàng</h3>
      ${renderItems(items)}
    </section>`
}

const closeDrawer = () => {
  const drawer = document.getElementById(drawerId)
  const overlay = document.getElementById(overlayId)
  const body = document.getElementById(drawerBodyId)
  if (!drawer || !overlay) return

  drawer.setAttribute('aria-hidden', 'true')
  overlay.setAttribute('aria-hidden', 'true')
  overlay.classList.remove('is-visible')
  document.body.classList.remove('oms-order-detail-open')
  if (body) body.innerHTML = ''
  activeOpener?.focus?.()
  activeOpener = null
}

const openDrawer = (order, opener) => {
  const drawer = document.getElementById(drawerId)
  const overlay = document.getElementById(overlayId)
  const title = document.getElementById(drawerTitleId)
  const body = document.getElementById(drawerBodyId)
  const closeButton = document.getElementById('omsOrderDetailClose')
  if (!drawer || !overlay || !title || !body || !closeButton) return

  activeOpener = opener
  title.textContent = order.order_id || 'Chi tiết đơn hàng'
  body.innerHTML = renderOmsOrderDetail(order)
  drawer.setAttribute('aria-hidden', 'false')
  overlay.setAttribute('aria-hidden', 'false')
  overlay.classList.add('is-visible')
  document.body.classList.add('oms-order-detail-open')
  closeButton.focus()
}

const trapFocus = event => {
  if (event.key !== 'Tab') return
  const drawer = document.getElementById(drawerId)
  if (!drawer || drawer.getAttribute('aria-hidden') === 'true') return
  const focusable = [...drawer.querySelectorAll('a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])')]
  if (!focusable.length) return
  const first = focusable[0]
  const last = focusable[focusable.length - 1]
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault()
    first.focus()
  }
}

export const initOmsOrderDetailDrawer = () => {
  if (initialized) return
  initialized = true

  document.addEventListener('click', event => {
    const detailButton = event.target.closest('[data-oms-order-detail]')
    if (detailButton) {
      const orderId = String(detailButton.dataset.omsOrderDetail || '')
      const order = window.__omsOrdersById?.[orderId]
      if (order) openDrawer(order, detailButton)
      return
    }
    if (event.target.closest('#omsOrderDetailClose') || event.target.id === overlayId) closeDrawer()
  })

  document.addEventListener('keydown', event => {
    const drawer = document.getElementById(drawerId)
    if (!drawer || drawer.getAttribute('aria-hidden') === 'true') return
    if (event.key === 'Escape') closeDrawer()
    else trapFocus(event)
  })
}
