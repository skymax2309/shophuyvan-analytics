// Dashboard main
// Requires globals: API, fmt, getFilterParams, closeDRP, closeShopPicker, initDRP,
// applyPreset, setActiveDatePreset, loadDashboard, loadMonthly, loadIncome,
// loadOrderAnalytics, loadTop, populateSkuShopFilter, loadTopSkuFull, loadCancel.

let allProducts = []
let currentFilters = {}

function setProfitTabButtonState(activeName) {
  document.querySelectorAll(".profit-tab-btn").forEach((button) => {
    const isActive = button.dataset.profitTab === activeName
    button.classList.toggle("active", isActive)
    button.setAttribute("aria-selected", isActive ? "true" : "false")
  })
}

function setProfitActionsOpen(open) {
  const menu = document.querySelector("[data-profit-actions-menu]")
  const panel = document.querySelector("[data-profit-actions-panel]")
  const trigger = document.querySelector(".profit-actions-trigger")
  if (!menu || !panel || !trigger) return

  menu.classList.toggle("is-open", Boolean(open))
  trigger.setAttribute("aria-expanded", open ? "true" : "false")
}

window.toggleProfitActionsMenu = function(event) {
  event?.stopPropagation()
  const menu = document.querySelector("[data-profit-actions-menu]")
  setProfitActionsOpen(!menu?.classList.contains("is-open"))
}

function setProfitFilterPanelOpen(open) {
  const filterBar = document.querySelector(".profit-filter-bar")
  const trigger = document.querySelector(".profit-filter-toggle")
  if (!filterBar || !trigger) return

  filterBar.dataset.profitFilterOpen = open ? "true" : "false"
  filterBar.classList.toggle("is-filter-open", Boolean(open))
  trigger.setAttribute("aria-expanded", open ? "true" : "false")
  trigger.textContent = open ? "Đóng lọc ▴" : "Lọc ▾"
}

window.toggleProfitFilterPanel = function(event) {
  event?.stopPropagation()
  const filterBar = document.querySelector(".profit-filter-bar")
  setProfitFilterPanelOpen(!filterBar?.classList.contains("is-filter-open"))
}

function initProfitCompactControls() {
  const closeAdvancedFilter = () => setProfitFilterPanelOpen(false)

  document.addEventListener("click", (event) => {
    if (!event.target.closest("[data-profit-actions-menu]")) setProfitActionsOpen(false)
    if (!event.target.closest(".profit-filter-bar") && !event.target.closest("#shopPickerPanel")) closeAdvancedFilter()
  })

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return
    setProfitActionsOpen(false)
    closeAdvancedFilter()
  })

  document.querySelectorAll(".profit-actions-panel .profit-header-button").forEach((button) => {
    button.addEventListener("click", () => setProfitActionsOpen(false))
  })

  document.querySelectorAll(".profit-filter-advanced .btn-filter, .profit-filter-advanced .btn-reset").forEach((button) => {
    button.addEventListener("click", closeAdvancedFilter)
  })
}

window.showTab = function(name) {
  if (name === "ads") {
    window.location.href = "ads.html"
    return
  }
  if (name === "promotion") {
    window.location.href = "promotions.html"
    return
  }

  document.querySelectorAll(".tab-content").forEach((el) => el.classList.remove("active"))
  const targetTab = document.getElementById(`tab-${name}`)
  if (targetTab) targetTab.classList.add("active")

  document.body.dataset.activeTab = name
  setProfitTabButtonState(name)

  const filterBar = document.querySelector(".filter-bar")
  if (filterBar) filterBar.hidden = name === "chat" || name === "income"

  if (name === "daily") {
    if (typeof loadDaily === "function") loadDaily()
  } else if (name === "monthly") {
    if (typeof loadMonthly === "function") loadMonthly()
  } else if (name === "income") {
    if (typeof loadIncome === "function") loadIncome()
  } else if (name === "netprofit") {
    if (typeof loadOrderAnalytics === "function") loadOrderAnalytics()
  } else if (name === "top") {
    if (typeof loadTop === "function") loadTop()
    if (typeof populateSkuShopFilter === "function") populateSkuShopFilter()
    if (typeof loadTopSkuFull === "function") loadTopSkuFull()
  } else if (name === "cancel") {
    if (typeof loadCancel === "function") loadCancel()
  } else if (name === "chat") {
    if (typeof loadChat === "function") loadChat()
  }
}

async function exportData() {
  const qs = getFilterParams()
  const result = await fetch(API + "/api/export-orders" + qs).then((r) => r.json())
  const orders = Array.isArray(result) ? result : (Array.isArray(result.data) ? result.data : [])
  const csvCell = (value) => `"${String(value ?? "").replace(/"/g, "\"\"")}"`
  const rows = [
    [
      "Ngày", "Sàn", "Shop", "Mã đơn", "SKU", "Tên SP", "SL",
      "Giá niêm yết", "Giảm giá của shop", "Tổng doanh thu báo cáo", "Tiền sản phẩm sau KM shop",
      "Phí vận chuyển người mua trả", "Người mua thanh toán", "Sàn tài trợ / Voucher sàn",
      "Phí sàn", "Thuế / Khấu trừ", "Phí ngoài sàn / Ads", "Tổng khấu trừ",
      "Giá vốn", "Thực nhận ví / Settlement", "Profit basis", "Lãi tạm tính / Lãi thực",
      "Trạng thái lãi", "Basis %", "Loại đơn", "Nguồn Finance", "Độ tin cậy", "Cập nhật nguồn"
    ],
    ...orders.map((o) => [
      o.order_date,
      o.platform,
      o.shop,
      o.order_id,
      o.sku,
      o.product_name,
      o.qty,
      o.original_price ?? o.raw_revenue ?? o.revenue,
      o.shop_discount ?? 0,
      o.gross_revenue ?? o.revenue,
      o.product_revenue_after_shop_discount ?? 0,
      o.buyer_shipping_paid ?? 0,
      o.buyer_paid ?? o.revenue,
      o.platform_voucher ?? 0,
      o.marketplace_fee_total ?? o.fee_platform ?? 0,
      o.tax_deduction ?? 0,
      o.ops_ads_fee ?? o.fee_ads ?? 0,
      o.deduction_total ?? o.fee,
      o.cost_real,
      o.actual_income_available === false || o.actual_income_available === 0 ? "" : (o.actual_income_settlement || o.actual_income),
      o.profit_basis || o.actual_income,
      o.profit_real,
      o.profit_status || (o.finance_confidence === "estimated" ? "estimated" : "actual_income_confirmed"),
      o.percent_basis_label || "Người mua thanh toán",
      o.order_type,
      o.finance_source,
      o.finance_confidence,
      o.source_updated_at || ""
    ])
  ]
  const csv = rows.map((row) => row.map(csvCell).join(",")).join("\n")
  const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" })
  const anchor = document.createElement("a")
  anchor.href = URL.createObjectURL(blob)
  anchor.download = "shophuyvan_export.csv"
  anchor.click()
}

function toggleFeeDetail() {
  const detail = document.getElementById("feeDetail")
  if (detail) detail.style.display = detail.style.display === "none" ? "block" : "none"
}

document.addEventListener("click", (event) => {
  if (_justClickedInside) {
    _justClickedInside = false
    return
  }
  const drpPanel = document.getElementById("drpPanel")
  const drpInput = document.getElementById("drpInput")
  const shopInput = document.getElementById("shopPickerInput")
  const shopPanel = document.getElementById("shopPickerPanel")
  const drpOpen = drpPanel && drpPanel.classList.contains("open")

  if (drpOpen && !drpPanel.contains(event.target) && !drpInput.contains(event.target)) closeDRP()
  if (shopPanel && shopPanel.classList.contains("open") && !shopPanel.contains(event.target) && !shopInput?.contains(event.target)) closeShopPicker()
})

async function loadProducts() {
  const data = await fetch(API + "/api/products").then((r) => r.json())
  allProducts = data
  const select = document.getElementById("calcSku")
  data.forEach((product) => {
    const option = document.createElement("option")
    option.value = product.sku
    option.textContent = product.sku
    select.appendChild(option)
  })
}

function onSkuChange() {
  const sku = document.getElementById("calcSku").value
  const product = allProducts.find((item) => item.sku === sku)
  const info = document.getElementById("calcInfo")

  if (!info) return
  if (!product) {
    info.innerHTML = ""
    return
  }

  info.innerHTML = `<b>${product.product_name || sku}</b> &nbsp;|&nbsp; Vốn thực: <b>${fmt(product.cost_real)}</b> &nbsp;|&nbsp; Vốn HĐ: <b>${fmt(product.cost_invoice)}</b>`
}

window.init = async function() {
  if (typeof applyPreset === "function") applyPreset("today")
  if (typeof setActiveDatePreset === "function") setActiveDatePreset("today")

  const monthSelector = document.getElementById("monthSelector")
  if (monthSelector) monthSelector.value = ""

  const initialTab = (window.location.hash || "").replace("#", "").trim()
  if (initialTab === "chat") {
    window.location.href = "chat-cskh.html"
    return
  }
  if (initialTab === "ads") {
    window.location.href = "ads.html"
    return
  }
  if (initialTab === "promotion") {
    window.location.href = "promotions.html"
    return
  }
  if (initialTab && document.getElementById(`tab-${initialTab}`)) {
    showTab(initialTab)
    return
  }

  if (typeof loadProducts === "function") {
    await loadProducts().catch((error) => console.warn("[MAIN] Không tải được sản phẩm cho máy tính:", error?.message || error))
  }

  if (typeof loadDaily === "function") {
    await loadDaily()
  } else if (typeof loadDashboard === "function") {
    await loadDashboard()
  }
}

window.loadDaily = async function() {
  if (typeof loadDashboard === "function") await loadDashboard()
}

window.switchDashTab = (n) => {
  const t1 = document.getElementById("dashTab1")
  const t2 = document.getElementById("dashTab2")
  const b1 = document.getElementById("tabBtn1")
  const b2 = document.getElementById("tabBtn2")
  if (!t1 || !t2) return

  const showFirst = n === 1
  t1.classList.toggle("is-active", showFirst)
  t2.classList.toggle("is-active", !showFirst)
  b1?.classList.toggle("active", showFirst)
  b2?.classList.toggle("active", !showFirst)
}

document.querySelectorAll(".profit-tab-btn").forEach((button) => {
  button.addEventListener("click", () => showTab(button.dataset.profitTab))
})

initProfitCompactControls()
initDRP()
init()
